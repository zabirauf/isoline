//! The scope map: one folder at a time, its parts in reading order (see `docs/DESIGN.md`).
//!
//! - `classify`: code, test or something else, by path;
//! - `data`: the index in memory;
//! - `parts`: a folder cut into at most 16 boxes and a list of what got none, and the ids of
//!   groups;
//! - `rank`: what makes a part matter beside its size: flows, links to its neighbours, a
//!   program start;
//! - `manifests`: which packages of the repo depend on which;
//! - `docs`: the sentence that says what a part is for;
//! - `store`: those tables in a file, for the next start;
//! - `entries`: where a reader can start, and which files each start runs through.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::ops::Range;

use anyhow::{Result, bail};
use iso_core::Language;
use iso_core::ipc::{
    LinkEvidence, ScopeBox, ScopeCrumb, ScopeKind, ScopeLink, ScopeLinkKind, ScopeOutside,
    ScopeRest, ScopeSymbol, ScopeView,
};
use iso_graph::order::{Arc, arrange};
use iso_index::rusqlite::Connection;

use crate::Engine;

mod classify;
mod data;
mod docs;
mod entries;
mod manifests;
mod parts;
mod rank;
mod store;

use classify::Class;
use data::{Data, symbol_id};
use manifests::Dependency;
use parts::{Part, Place};

pub(crate) use data::Cache;

const MAX_OUTSIDE: usize = 8;
const MAX_KEY_SYMBOLS: usize = 5;
const MAX_MEMBERS: usize = 400;
const MAX_EVIDENCE: usize = 60;
/// Parts without a box that a view names. With the boxes this stays under the 60 things that a
/// view may draw.
const MAX_REST: usize = 40;
const MAX_REST_LINKS: usize = 400;
/// Names of a folder's main parts, for a box that has no sentence of its own.
const MAX_PART_NAMES: usize = 6;
/// A call from one language into another crosses a process or a binding: it is shown as a link
/// of this kind, not as a plain call.
const CROSS_LANGUAGE: &str = "cross-language";
/// Imports read to find what a box is used for, when calls do not say.
const MAX_PAIRS: usize = 200;
/// No part: the file is not shown.
const NONE: u16 = u16::MAX;

/// Which part each file of a folder is in.
struct Labels {
    all: Range<usize>,
    of: Vec<u16>,
}

impl Labels {
    fn new(d: &Data, folder: &Range<usize>, parts: &[Part], level: Class) -> Labels {
        let mut of = vec![NONE; folder.len()];
        for (i, p) in parts.iter().enumerate() {
            for f in p.members().iter().flat_map(|m| m.files.clone()) {
                if d.classes[f] <= level {
                    of[f - folder.start] = i as u16;
                }
            }
        }
        Labels {
            all: folder.clone(),
            of,
        }
    }

    fn get(&self, file: usize) -> Option<usize> {
        if !self.all.contains(&file) {
            return None;
        }
        match self.of[file - self.all.start] {
            NONE => None,
            i => Some(i as usize),
        }
    }

    fn files(&self) -> impl Iterator<Item = (usize, usize)> {
        (self.all.clone())
            .zip(&self.of)
            .filter(|(_, l)| **l != NONE)
            .map(|(f, l)| (f, *l as usize))
    }
}

#[derive(Clone, Default)]
struct Link {
    /// Pairs of files where one imports the other, or calls it without an import.
    pairs: u32,
    imports: u32,
    calls: u32,
    /// Links of other kinds: (kind, how many).
    other: Vec<(String, u32)>,
}

impl Link {
    fn add(&mut self, kind: &str) {
        match self.other.iter_mut().find(|k| k.0 == kind) {
            Some(k) => k.1 += 1,
            None => self.other.push((kind.to_string(), 1)),
        }
    }
}

/// Languages that call each other directly.
fn family(l: Language) -> u8 {
    use Language::*;
    match l {
        TypeScript | Tsx | JavaScript | Jsx | Html => 0,
        C | Cpp => 1,
        Java | Kotlin => 2,
        other => 3 + other as u8,
    }
}

/// A call between these two files is not a plain call.
fn crosses(d: &Data, from: usize, to: usize) -> bool {
    family(d.langs[from]) != family(d.langs[to])
}

/// Links between parts and to the outside, counted once per pair of files.
#[derive(Default)]
struct Traffic {
    links: HashMap<(usize, usize), Link>,
    fan_in: Vec<u32>,
    fan_out: Vec<u32>,
    /// Outside files that import a part, and that a part imports, with the number of pairs.
    used_by: HashMap<u32, u32>,
    uses: HashMap<u32, u32>,
}

fn traffic(d: &Data, labels: &Labels, parts: usize, level: Class) -> Traffic {
    let mut t = Traffic {
        fan_in: vec![0; parts],
        fan_out: vec![0; parts],
        ..Default::default()
    };
    for (f, a) in labels.files() {
        for &to in d.links.out.row(f) {
            if d.classes[to as usize] > level {
                continue;
            }
            match labels.get(to as usize) {
                Some(b) if b == a => continue,
                Some(b) => {
                    let l = t.links.entry((a, b)).or_default();
                    l.pairs += 1;
                    let imported = d.imports.out.row(f).binary_search(&to).is_ok();
                    l.imports += imported as u32;
                    t.fan_in[b] += 1;
                }
                None => *t.uses.entry(to).or_default() += 1,
            }
            t.fan_out[a] += 1;
        }
        for &from in d.links.into.row(f) {
            if d.classes[from as usize] <= level && labels.get(from as usize).is_none() {
                *t.used_by.entry(from).or_default() += 1;
                t.fan_in[a] += 1;
            }
        }
        for s in d.symbols_of(f) {
            for &to in d.calls.out.row(s) {
                let to = d.symbols[to as usize].file as usize;
                if let Some(b) = labels.get(to)
                    && b != a
                {
                    let l = t.links.entry((a, b)).or_default();
                    match crosses(d, f, to) {
                        true => l.add(CROSS_LANGUAGE),
                        false => l.calls += 1,
                    }
                }
            }
        }
    }
    for &(from, to, kind) in &d.across {
        if let (Some(a), Some(b)) = (labels.get(from as usize), labels.get(to as usize))
            && a != b
            && d.classes[from as usize] <= level
            && d.classes[to as usize] <= level
        {
            let l = t.links.entry((a, b)).or_default();
            l.add(&d.kinds[kind as usize]);
        }
    }
    t
}

/// Dependencies between packages in different parts: (from, to, dependency).
fn package_links<'a>(d: &'a Data, parts: &[Part]) -> Vec<(usize, usize, &'a Dependency)> {
    let part_of = |inside: &dyn Fn(&parts::Child) -> bool| {
        parts.iter().position(|p| p.members().iter().any(inside))
    };
    d.packages
        .dependencies
        .iter()
        .filter_map(|p| {
            let a = part_of(&|c| c.dir && c.files.contains(&(p.manifest as usize)))?;
            let b = part_of(&|c| {
                c.dir && (p.folder == c.path || p.folder.starts_with(&format!("{}/", c.path)))
            })?;
            (a != b).then_some((a, b, p))
        })
        .collect()
}

impl Engine {
    /// What an id stands for, or an empty folder when the index has not come to it yet.
    fn place(&self, d: &Data, path: &str) -> Result<Place> {
        if let Some(p) = parts::resolve(d, path) {
            return Ok(p);
        }
        let path = path.trim_matches('/');
        if path.contains('*') || !self.root.join(path).exists() {
            bail!("no such folder: {path}");
        }
        Ok(parts::empty(path))
    }

    /// The parts of one folder and the links between them.
    pub fn scope(self: &std::sync::Arc<Self>, path: &str) -> Result<ScopeView> {
        self.scope_showing(path, &[])
    }

    /// [`Engine::scope`], with boxes for the parts in `show` that would have got none.
    pub fn scope_showing(
        self: &std::sync::Arc<Self>,
        path: &str,
        show: &[String],
    ) -> Result<ScopeView> {
        let d = self.scope_data()?;
        let path = path.trim_matches('/');
        let mut show: Vec<String> = show.iter().map(|p| p.trim_matches('/').into()).collect();
        show.sort_unstable();
        show.dedup();
        let key = format!("{path}\n{}", show.join("\n"));
        if let Some(v) = d.views.lock().get(&key) {
            return Ok((**v).clone());
        }
        let v = self.view_of(&d, path, show)?;
        d.views.lock().insert(key, std::sync::Arc::new(v.clone()));
        Ok(v)
    }

    fn view_of(&self, d: &Data, path: &str, show: Vec<String>) -> Result<ScopeView> {
        let mut at = self.place(d, path)?;
        at.show = show;
        // Every view says which flows pass its boxes, also where nothing had to be chosen.
        parts::measure(d, &mut at);
        let cut = parts::cut(&at);
        let shown = cut.boxes.len();
        let rest_id = parts::rest_group(&at, &cut.rest).map(|g| g.0);
        // Boxes first, then what got none: those are parts too, only not drawn.
        let mut parts = cut.boxes;
        parts.extend(cut.rest);
        let folder = if at.is_file {
            at.children[0].files.clone()
        } else {
            d.folder(&at.folder)
        };
        let labels = Labels::new(d, &folder, &parts, at.level);
        let mut t = traffic(d, &labels, parts.len(), at.level);
        for (a, b, _) in package_links(d, &parts) {
            // Only where no import or call says it better.
            t.links.entry((a, b)).or_insert_with(|| {
                t.fan_out[a] += 1;
                t.fan_in[b] += 1;
                Link {
                    pairs: 1,
                    imports: 1,
                    ..Default::default()
                }
            });
        }

        let drawn = |k: &(usize, usize)| k.0 < shown && k.1 < shown;
        let mut arcs: Vec<Arc> = t
            .links
            .iter()
            .filter(|(k, _)| drawn(k))
            // Pairs of files decide; the number of calls only breaks a tie. A link of another
            // kind alone (a command sent to another process) counts as one pair.
            .map(|(&(a, b), l)| {
                let pairs = l.pairs.max(u32::from(!l.other.is_empty())) as u64;
                (a, b, pairs * 64 + l.calls.min(63) as u64)
            })
            .collect();
        arcs.sort_unstable();
        // By size in steps and path, so that a small edit does not change the order.
        let mut by_id: Vec<usize> = (0..shown).collect();
        // Runs of names read best by name.
        let runs = shown > 0 && parts[..shown].iter().all(|p| p.id().contains(".."));
        let size = |i: usize| {
            if runs {
                return std::cmp::Reverse(0);
            }
            let files = parts[i].members().iter().map(|m| &m.files);
            let lines: u64 = files.map(|r| d.visible_lines(r, at.level)).sum();
            std::cmp::Reverse(lines.max(1).ilog2())
        };
        by_id.sort_by_key(|&i| (size(i), parts[i].id()));
        let mut place_of = vec![0; shown];
        for (i, &p) in by_id.iter().enumerate() {
            place_of[p] = i;
        }
        let sorted: Vec<Arc> = arcs
            .iter()
            .map(|&(a, b, w)| (place_of[a], place_of[b], w))
            .collect();
        let low: Vec<bool> = by_id.iter().map(|&p| t.fan_in[p] > t.fan_out[p]).collect();
        let order = arrange(shown, &sorted, &low);

        let keys = self.key_symbols(d, &labels, shown, at.level)?;
        let mut boxes: Vec<ScopeBox> = parts[..shown]
            .iter()
            .zip(keys)
            .enumerate()
            .map(|(i, (p, key_symbols))| {
                let mut b = self.scope_box(d, p, at.level);
                b.row = order.row[place_of[i]];
                b.key_symbols = key_symbols;
                b.fan_in = t.fan_in[i];
                b.fan_out = t.fan_out[i];
                b
            })
            .collect();
        let lines = |b: &ScopeBox| std::cmp::Reverse(if runs { 0 } else { b.lines });
        boxes.sort_by(|a, b| (a.row, lines(a), &a.id).cmp(&(b.row, lines(b), &b.id)));
        let link = |a: usize, b: usize, l: &Link, upward: bool| ScopeLink {
            from: parts[a].id().to_string(),
            to: parts[b].id().to_string(),
            imports: l.imports,
            calls: l.calls,
            other: (l.other.iter())
                .map(|(kind, count)| ScopeLinkKind {
                    kind: kind.clone(),
                    count: *count,
                })
                .collect(),
            upward,
        };
        let by_weight = |a: &ScopeLink, b: &ScopeLink| {
            let w = |l: &ScopeLink| {
                (
                    l.imports,
                    l.calls + l.other.iter().map(|k| k.count).sum::<u32>(),
                )
            };
            (w(b), &a.from, &a.to).cmp(&(w(a), &b.from, &b.to))
        };
        let mut links: Vec<ScopeLink> = t
            .links
            .iter()
            .filter(|(k, _)| drawn(k))
            .map(|(&(a, b), l)| link(a, b, l, order.is_upward(place_of[a], place_of[b])))
            .collect();
        links.sort_by(by_weight);
        // Between a box and a part that is only named.
        let named = shown + MAX_REST;
        let mut rest_links: Vec<ScopeLink> = t
            .links
            .iter()
            .filter(|(k, _)| (k.0 < shown) != (k.1 < shown) && k.0 < named && k.1 < named)
            .map(|(&(a, b), l)| link(a, b, l, false))
            .collect();
        rest_links.sort_by(by_weight);
        rest_links.truncate(MAX_REST_LINKS);

        let files_of = |p: &Part| -> (u32, u64) {
            let ranges = p.members().iter().map(|m| &m.files);
            ranges.fold((0, 0), |n, r| {
                (
                    n.0 + d.visible(r, at.level),
                    n.1 + d.visible_lines(r, at.level),
                )
            })
        };
        let rest: Vec<ScopeRest> = parts[shown..]
            .iter()
            .take(MAX_REST)
            .map(|p| {
                let (files, lines) = files_of(p);
                ScopeRest {
                    id: p.id().to_string(),
                    name: p.name().to_string(),
                    kind: p.kind(),
                    files,
                    lines: lines as u32,
                    flows: p.signals().flows,
                }
            })
            .collect();
        let rest_size = parts[shown..].iter().map(files_of);
        let rest_size = rest_size.fold((0, 0), |n, s| (n.0 + s.0, n.1 + s.1));

        let children = at.children.iter().map(|c| &c.files);
        let count = |class| children.clone().map(|r| d.count(r, class)).sum::<u32>();
        let whole = |class| {
            if at.groups.is_empty() {
                d.count(&folder, class)
            } else {
                count(class)
            }
        };
        let pairs = |up: bool| -> u32 {
            let some = t.links.iter().filter(|(k, _)| drawn(k));
            let some = some.filter(|(k, _)| !up || order.is_upward(place_of[k.0], place_of[k.1]));
            some.map(|(_, l)| l.pairs).sum()
        };
        let (doc, doc_from) = self.place_doc(d, path, &at).unzip();
        Ok(ScopeView {
            crumbs: self.crumbs(d, &at),
            doc,
            doc_from,
            upward: pairs(true) as f32 / pairs(false).max(1) as f32,
            used_by: self.outside(d, &at.folder, &t.used_by),
            uses: self.outside(d, &at.folder, &t.uses),
            test_files: if at.level == Class::Code {
                whole(Class::Test)
            } else {
                0
            },
            other_files: if at.level == Class::Other {
                0
            } else {
                whole(Class::Other)
            },
            path: at.id(),
            boxes,
            links,
            rest_parts: (parts.len() - shown) as u32,
            rest_files: rest_size.0,
            rest_lines: rest_size.1 as u32,
            rest,
            rest_id,
            rest_links,
            flows: d.entries.get().map_or(0, |e| e.flows),
        })
    }

    fn scope_box(&self, d: &Data, p: &Part, level: Class) -> ScopeBox {
        let ranges = || p.members().iter().map(|m| &m.files);
        let sig = p.signals();
        let mut b = ScopeBox {
            id: p.id().to_string(),
            name: p.name().to_string(),
            kind: p.kind(),
            row: 0,
            files: ranges().map(|r| d.visible(r, level)).sum(),
            lines: ranges().map(|r| d.visible_lines(r, level)).sum::<u64>() as u32,
            test_files: if level == Class::Code {
                ranges().map(|r| d.count(r, Class::Test)).sum()
            } else {
                0
            },
            doc: None,
            doc_from: None,
            parts: Vec::new(),
            flows: sig.flows,
            starts: sig.starts,
            key_symbols: Vec::new(),
            members: Vec::new(),
            children: 0,
            fan_in: 0,
            fan_out: 0,
        };
        let doc = match p {
            Part::One(c) if c.dir => self.folder_doc(d, &c.path),
            Part::One(c) => self.file_doc(d, c.files.start),
            Part::Group { members, .. } => {
                b.members = members
                    .iter()
                    .take(MAX_MEMBERS)
                    .map(|m| m.path.clone())
                    .collect();
                None
            }
        };
        (b.doc, b.doc_from) = doc.unzip();
        if b.kind != ScopeKind::File
            && let Some(inside) = parts::resolve(d, &b.id)
        {
            let cut = parts::cut(&inside);
            b.children = cut.boxes.len() as u32;
            // What is in it says more than nothing, when its authors wrote no sentence. Never
            // for a run of names: its own name says that already.
            if b.doc.is_none() && b.kind == ScopeKind::Folder {
                let names = cut.boxes.iter().filter(|p| !p.id().contains(".."));
                let mut names: Vec<&Part> = names.collect();
                // Folders say most; of each sort, the heaviest first.
                names.sort_by_key(|p| {
                    (p.kind() != ScopeKind::Folder, std::cmp::Reverse(p.weight()))
                });
                b.parts = (names.iter().take(MAX_PART_NAMES))
                    .map(|p| p.name().to_string())
                    .collect();
            }
        }
        b
    }

    /// The exported functions and types of each part that code outside the part uses most.
    fn key_symbols(
        &self,
        d: &Data,
        labels: &Labels,
        parts: usize,
        level: Class,
    ) -> Result<Vec<Vec<ScopeSymbol>>> {
        let mut top: Vec<Vec<(u32, u32)>> = vec![Vec::new(); parts];
        // Outside importers of each part, for parts whose use the calls do not show.
        let mut importers: Vec<Vec<(u32, u32)>> = vec![Vec::new(); parts];
        // Only the parts drawn: `parts` of them, the first ones.
        for (f, a) in labels.files().filter(|l| l.1 < parts) {
            let elsewhere = |file: u32| {
                d.classes[file as usize] <= level && labels.get(file as usize) != Some(a)
            };
            for s in d.symbols_of(f).filter(|&s| d.symbols[s].exported) {
                let users = d.uses.into.row(s).iter();
                let n = users
                    .filter(|&&u| elsewhere(d.symbols[u as usize].file))
                    .count();
                if n > 0 {
                    top[a].push((n as u32, s as u32));
                }
            }
            let from = d.imports.into.row(f).iter().filter(|&&u| elsewhere(u));
            importers[a].extend(from.map(|&u| (u, f as u32)));
        }
        self.index.read(|c| {
            let mut out = Vec::new();
            for (mut found, pairs) in top.into_iter().zip(importers) {
                if found.len() < 3 {
                    // Components and constants-turned-functions are used by name, not by a call
                    // the index records: count the files that import the name.
                    let mut named: HashMap<u32, u32> = HashMap::new();
                    let mut exports: HashMap<u32, HashMap<String, u32>> = HashMap::new();
                    for (from, to) in pairs.into_iter().take(MAX_PAIRS) {
                        let (a, b) = (d.id(from as usize), d.id(to as usize));
                        let exports = match exports.entry(to) {
                            Entry::Occupied(e) => e.into_mut(),
                            Entry::Vacant(e) => e.insert(exported_names(c, d, to as usize)?),
                        };
                        for name in iso_index::imports_between(c, a, b)?
                            .into_iter()
                            .flat_map(|l| l.1)
                        {
                            if let Some(&s) = exports.get(&name)
                                && !found.iter().any(|f| f.1 == s)
                            {
                                *named.entry(s).or_default() += 1;
                            }
                        }
                    }
                    found.extend(named.into_iter().map(|(s, n)| (n, s)));
                }
                found.sort_unstable_by_key(|&(n, s)| (std::cmp::Reverse(n), s));
                let mut symbols = Vec::new();
                for (used_by, s) in found.into_iter().take(MAX_KEY_SYMBOLS) {
                    let s = &d.symbols[s as usize];
                    if let Some(r) = iso_index::symbol_by_id(c, symbol_id(s))? {
                        symbols.push(ScopeSymbol {
                            name: r.qualified_name,
                            path: d.paths[s.file as usize].to_string(),
                            line: s.line,
                            kind: r.kind,
                            used_by,
                        });
                    }
                }
                out.push(symbols);
            }
            Ok(out)
        })
    }

    /// Root to here. A folder whose only part is the next one shares its crumb, so every crumb
    /// opens a view of its own.
    fn crumbs(&self, d: &Data, at: &Place) -> Vec<ScopeCrumb> {
        let mut out = vec![ScopeCrumb {
            path: String::new(),
            name: self.name.clone(),
        }];
        let mut name = String::new();
        let mut end = 0;
        for part in at.folder.split('/').filter(|p| !p.is_empty()) {
            end += part.len() + usize::from(end > 0);
            let path = &at.folder[..end];
            if !name.is_empty() {
                name.push('/');
            }
            name.push_str(part);
            let same = path != at.folder
                && parts::skip_chain(d, path, parts::level_of(d, &d.folder(path))) != path;
            if !same {
                out.push(ScopeCrumb {
                    path: path.to_string(),
                    name: std::mem::take(&mut name),
                });
            }
        }
        out.extend(at.groups.iter().map(|(id, name)| ScopeCrumb {
            path: id.clone(),
            name: name.clone(),
        }));
        out
    }

    /// The imports and calls behind one link of [`Engine::scope`]. The ids say where the files
    /// are, so a link to a folder outside the view works too.
    pub fn scope_link(
        self: &std::sync::Arc<Self>,
        _path: &str,
        from: &str,
        to: &str,
    ) -> Result<Vec<LinkEvidence>> {
        let d = &*self.scope_data()?;
        let ends = [from.trim_matches('/'), to.trim_matches('/')];
        let (from, to) = (self.place(d, ends[0])?, self.place(d, ends[1])?);
        let level = from.level.max(to.level);
        let inside = |p: &Place, f: usize| {
            d.classes[f] <= level && p.children.iter().any(|c| c.files.contains(&f))
        };
        // Pairs of files, those with the most calls between them first.
        let mut pairs: HashMap<(u32, u32), u32> = HashMap::new();
        for f in from.children.iter().flat_map(|c| c.files.clone()) {
            if d.classes[f] > level {
                continue;
            }
            for &t in d.imports.out.row(f) {
                if inside(&to, t as usize) {
                    *pairs.entry((f as u32, t)).or_default() += 1;
                }
            }
            for s in d.symbols_of(f) {
                for &t in d.calls.out.row(s) {
                    let t = d.symbols[t as usize].file;
                    if inside(&to, t as usize) {
                        *pairs.entry((f as u32, t)).or_default() += 1;
                    }
                }
            }
            let first = d.across.partition_point(|a| (a.0 as usize) < f);
            for a in d.across[first..].iter().take_while(|a| a.0 as usize == f) {
                if inside(&to, a.1 as usize) {
                    *pairs.entry((a.0, a.1)).or_default() += 1;
                }
            }
        }
        let mut pairs: Vec<((u32, u32), u32)> = pairs.into_iter().collect();
        pairs.sort_unstable_by_key(|&(p, n)| (std::cmp::Reverse(n), p));
        // Every pair gives a line at least.
        pairs.truncate(MAX_EVIDENCE);

        // (how much the pair shares, position, evidence)
        let mut found: Vec<(u32, LinkEvidence)> = Vec::new();
        self.index.read(|c| {
            for &((a, b), _) in &pairs {
                let (ia, ib) = (d.id(a as usize), d.id(b as usize));
                let line = |line, names, call, kind: Option<String>| LinkEvidence {
                    from_path: d.paths[a as usize].to_string(),
                    line,
                    to_path: d.paths[b as usize].to_string(),
                    names,
                    call,
                    kind,
                };
                let imports = iso_index::imports_between(c, ia, ib)?;
                let calls = iso_index::calls_between(c, ia, ib)?;
                let other = data::other_links_between(c, ia, ib)?;
                let weight = imports.iter().map(|i| i.1.len().max(1)).sum::<usize>()
                    + calls.len()
                    + other.len();
                let cross = crosses(d, a as usize, b as usize).then(|| CROSS_LANGUAGE.to_string());
                // A few calls of each pair, so that one busy file does not hide the others.
                found.extend(
                    (imports.into_iter())
                        .map(|(l, names)| line(l, names, false, None))
                        .chain(
                            (calls.into_iter().take(4))
                                .map(|(l, n)| line(l, vec![n], true, cross.clone())),
                        )
                        .chain(
                            (other.into_iter().take(8))
                                .map(|(l, n, kind)| line(l, vec![n], true, Some(kind))),
                        )
                        .map(|e| (weight as u32, e)),
                );
            }
            Ok(())
        })?;
        if found.is_empty() {
            // The manifests are beside the code, so take the folders as asked for.
            let ends = [(ends[0], &from), (ends[1], &to)].map(|(id, p)| Part::Group {
                id: String::new(),
                name: String::new(),
                members: if p.groups.is_empty() && !p.is_file {
                    vec![parts::whole(d, id)]
                } else {
                    p.children.clone()
                },
            });
            for (a, _, p) in package_links(d, &ends) {
                if a == 0 {
                    let e = LinkEvidence {
                        from_path: d.paths[p.manifest as usize].to_string(),
                        line: p.line,
                        to_path: p.folder.clone(),
                        names: vec![p.name.clone()],
                        call: false,
                        kind: None,
                    };
                    found.push((0, e));
                }
            }
        }
        // Stable: a pair's import stays above its calls.
        found.sort_by(|x, y| {
            (y.0, &x.1.from_path, &x.1.to_path).cmp(&(x.0, &y.1.from_path, &y.1.to_path))
        });
        found.truncate(MAX_EVIDENCE);
        Ok(found.into_iter().map(|f| f.1).collect())
    }
}

/// The functions and types at the top of a file that others can import, by name.
fn exported_names(c: &Connection, d: &Data, file: usize) -> Result<HashMap<String, u32>> {
    let mut out = HashMap::new();
    for r in iso_index::exported_symbols(c, d.id(file))? {
        let known = d
            .symbols_of(file)
            .find(|&s| d.symbols[s].id == r.id.as_i64());
        if let Some(s) = known.filter(|&s| d.symbols[s].top) {
            out.insert(r.name, s as u32);
        }
    }
    Ok(out)
}

impl Engine {
    /// The folders that files outside a folder belong to, as a reader knows them: their package,
    /// or the neighbour of the folder, of its parent and so on. A neighbour that holds most of
    /// the links is opened, because "uses `src`" says little. Never a single file: files loose
    /// in a folder around this one count for that folder.
    fn outside(&self, d: &Data, folder: &str, files: &HashMap<u32, u32>) -> Vec<ScopeOutside> {
        type Group<'a> = (&'a str, Vec<(u32, u32)>);
        fn add<'a>(groups: &mut Vec<Group<'a>>, key: &'a str, f: (u32, u32)) {
            match groups.iter_mut().find(|g| g.0 == key) {
                Some(g) => g.1.push(f),
                None => groups.push((key, vec![f])),
            }
        }
        let sum = |v: &[(u32, u32)]| v.iter().map(|f| f.1).sum::<u32>();
        // The folder one level below the first `under` bytes, or those for a file right there.
        let below = |path: &'_ str, under: usize| -> usize {
            path[under..]
                .find('/')
                .map_or(under.saturating_sub(1), |i| under + i)
        };
        // Length of what a path shares with `folder`, in whole folders and with the last `/`.
        let shared = |path: &str| -> usize {
            let mut at = 0;
            for s in folder.split('/').filter(|s| !s.is_empty()) {
                match path[at..].strip_prefix(s) {
                    Some(r) if r.starts_with('/') => at += s.len() + 1,
                    _ => break,
                }
            }
            at
        };
        let mut files: Vec<(u32, u32)> = files.iter().map(|(f, n)| (*f, *n)).collect();
        files.sort_unstable();
        let total = sum(&files);
        let mut packages: Vec<Group> = Vec::new();
        let mut groups: Vec<Group> = Vec::new();
        for &f in &files {
            let path = &*d.paths[f.0 as usize];
            match d.package_of(path, folder) {
                Some(p) => add(&mut packages, p, f),
                None => add(&mut groups, &path[..below(path, shared(path))], f),
            }
        }
        // Open the folder that holds most links, until they go to its files.
        while let Some(i) = groups.iter().position(|g| {
            let around = folder == g.0 || folder.starts_with(&format!("{}/", g.0));
            sum(&g.1) * 2 > total && !around && !g.0.is_empty()
        }) {
            let (key, members) = groups.swap_remove(i);
            let mut inner: Vec<Group> = Vec::new();
            for &f in &members {
                let path = &*d.paths[f.0 as usize];
                add(&mut inner, &path[..below(path, key.len() + 1)], f);
            }
            let own = inner.iter().find(|g| g.0 == key).map_or(0, |g| sum(&g.1));
            // A folder with one folder in it (`src`) is known by its own name.
            if own * 2 > sum(&members) || inner.len() == 1 {
                packages.push((key, members));
            } else {
                groups.extend(inner);
            }
        }
        groups.extend(packages);
        groups.sort_by_key(|g| (std::cmp::Reverse(sum(&g.1)), g.0));
        groups
            .into_iter()
            .take(MAX_OUTSIDE)
            .map(|(path, files)| ScopeOutside {
                path: path.to_string(),
                name: match path.rsplit('/').next() {
                    Some("") | None => self.name.clone(),
                    Some(n) => n.to_string(),
                },
                imports: sum(&files),
            })
            .collect()
    }
}
