//! Where a reader can start: programs, commands, handlers, the functions that start a part, and
//! the public face of a package (exported functions of files that no code here uses). Where a
//! folder has few of those, the functions that code outside it calls most, named as that.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use anyhow::Result;
use iso_core::ipc::{EntryKind, EntryPoint};
use iso_core::{FlowItem, Language, SymbolId};
use rayon::prelude::*;

use super::classify::{Class, is_tooling};
use super::data::{Data, Rows, symbol_id};
use super::docs::sentence;
use crate::Engine;

/// Calls followed to measure reach, as in a story of default depth.
const DEPTH: usize = 3;
/// Functions visited for one entry point at most.
const VISIT: usize = 3000;
/// Calls followed to see which parts a flow passes: deeper than a story opens at, because the
/// parts in the middle of a program are some calls away from where it starts.
const FLOW_DEPTH: usize = 5;
/// Functions visited for one flow at most.
const FLOW_VISIT: usize = 4000;
/// Candidates looked at in detail for one answer.
const CHECKS: usize = 300;
/// How many programs, commands and handlers, and exports are taken in one turn.
const TURN: [usize; 3] = [4, 4, 2];
/// Entry points one file gives before the others had their turn.
const PER_FILE: u32 = 4;
/// With fewer places to start than this, a folder also shows its most used functions.
const FEW: usize = 3;
/// Most used functions shown at most.
const MOST_USED: usize = 6;

/// Packages whose handlers and commands carry a mark above the function.
const FRAMEWORKS: &[&str] = &[
    "tauri",
    "actix_web",
    "rocket",
    "click",
    "typer",
    "fastapi",
    "flask",
    "@nestjs/common",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub symbol: u32,
    pub kind: EntryKind,
    pub reach: u32,
    /// A program, or a function that starts a part of the repo: `startGatewayServer`.
    pub starts: bool,
    /// Lines of code of the package or folder that it starts; 0 for a helper program.
    pub size: u64,
    /// Packages around it: the program of the repo comes before those of its plugins.
    pub nesting: u32,
    /// In a script, example or tool: only shown when there is nothing else.
    pub tooling: bool,
}

/// Where a reader can start, and which files each start runs through. Found once per state of
/// the index and kept with the tables (`store`).
#[derive(Default)]
pub(crate) struct Entries {
    /// Best first.
    pub list: Vec<Candidate>,
    /// Flows: what runs when a program, command or handler starts, [`FLOW_DEPTH`] calls deep.
    /// `through.row(file)` is the flows that pass a file.
    pub through: Rows,
    /// Beside each entry of `through`: the share of the flow's functions that are in the file.
    pub share: Vec<f32>,
    pub flows: u32,
    /// Files that hold a program start, sorted.
    pub programs: Vec<u32>,
}

impl Entries {
    pub fn new(d: &Data, list: Vec<Candidate>) -> Entries {
        let starts: Vec<u32> = list
            .iter()
            .filter(|c| c.is_start() && !c.tooling)
            .map(|c| c.symbol)
            .collect();
        let mut pairs: Vec<(u32, u32, f32)> = starts
            .par_iter()
            .enumerate()
            .flat_map_iter(|(i, &s)| {
                let files = flow_files(d, s);
                let all = files.iter().map(|f| f.1).sum::<u32>().max(1) as f32;
                (files.into_iter()).map(move |(f, n)| (f, i as u32, n as f32 / all))
            })
            .collect();
        pairs.sort_unstable_by_key(|p| (p.0, p.1));
        let plain: Vec<(u32, u32)> = pairs.iter().map(|p| (p.0, p.1)).collect();
        let mut programs: Vec<u32> = list
            .iter()
            .filter(|c| c.kind == EntryKind::Main && !c.tooling)
            .map(|c| d.symbols[c.symbol as usize].file)
            .collect();
        programs.sort_unstable();
        programs.dedup();
        Entries {
            through: Rows::new(d.paths.len(), &plain),
            share: pairs.into_iter().map(|p| p.2).collect(),
            flows: starts.len() as u32,
            programs,
            list,
        }
    }
}

impl Candidate {
    /// Something that runs: a program, a command, a handler, or the function that starts a part.
    /// An export that nothing calls is only a guess.
    pub fn is_start(&self) -> bool {
        self.kind != EntryKind::Export || self.starts
    }
}

/// Languages with flow units: only those can open a story.
fn has_flow(l: Language) -> bool {
    use Language::*;
    matches!(l, TypeScript | Tsx | JavaScript | Jsx | Python | Rust)
}

impl Engine {
    /// Where a reader can start, under a folder ("" for the repo).
    pub fn entry_points(
        self: &std::sync::Arc<Self>,
        path: &str,
        limit: usize,
    ) -> Result<Vec<EntryPoint>> {
        let d = self.scope_data()?;
        let key = (path.to_string(), limit);
        if let Some(e) = d.starts.lock().get(&key) {
            return Ok(e.clone());
        }
        let place = self.place(&d, path)?;
        let ranges: Vec<Range<usize>> = place.children.iter().map(|c| c.files.clone()).collect();
        let all = self.candidates_of(&d);
        let here = |c: &&Candidate| {
            let f = d.symbols[c.symbol as usize].file as usize;
            ranges.iter().any(|r| r.contains(&f))
        };
        let mut out = Vec::new();
        // Tools only when the folder has nothing else.
        for tooling in [false, true] {
            let picked = all.iter().filter(here).filter(|c| c.tooling == tooling);
            for c in mixed(&d, picked).into_iter().take(CHECKS) {
                if out.len() >= limit {
                    break;
                }
                if let Some(e) = self.check(&d, c)? {
                    out.push(e);
                }
            }
            if !out.is_empty() {
                break;
            }
        }
        // A library has no place where it starts: what others call most is the way in.
        if out.len() < FEW.min(limit) {
            let room = (limit - out.len()).min(MOST_USED);
            let known: HashSet<SymbolId> = out.iter().map(|e| e.symbol).collect();
            let used = self.most_used(&d, &place, room, &known)?;
            out.extend(used);
        }
        d.starts.lock().insert(key, out.clone());
        Ok(out)
    }

    /// The exported functions of a place that code outside it calls most. At the root nothing
    /// is outside, so there it is the code outside the function's own part.
    fn most_used(
        &self,
        d: &Data,
        place: &super::parts::Place,
        limit: usize,
        known: &HashSet<SymbolId>,
    ) -> Result<Vec<EntryPoint>> {
        let parts: Vec<&Range<usize>> = place.children.iter().map(|c| &c.files).collect();
        let part_of = |f: usize| parts.iter().position(|r| r.contains(&f));
        // The place holds all the code there is (the root, or the one folder with code in it).
        let code = |r: &Range<usize>| d.count(r, Class::Code);
        let whole = parts.iter().map(|r| code(r)).sum::<u32>() == code(&(0..d.paths.len()));
        let mut found: Vec<(u32, usize)> = Vec::new();
        for (i, r) in parts.iter().enumerate() {
            for f in (**r).clone() {
                if d.classes[f] != Class::Code || !has_flow(d.langs[f]) {
                    continue;
                }
                for s in d.symbols_of(f) {
                    if !d.symbols[s].callable || !d.symbols[s].exported {
                        continue;
                    }
                    let callers = d.calls.into.row(s).iter().filter(|&&c| {
                        let from = d.symbols[c as usize].file as usize;
                        d.in_code(c)
                            && match whole {
                                true => part_of(from) != Some(i),
                                false => part_of(from).is_none(),
                            }
                    });
                    let n = callers.count() as u32;
                    if n > 0 {
                        found.push((n, s));
                    }
                }
            }
        }
        found.sort_unstable_by_key(|&(n, s)| (std::cmp::Reverse(n), s));
        let folders = folder_ids(d);
        let mut out = Vec::new();
        for (used_by, s) in found.into_iter().take(CHECKS) {
            if out.len() >= limit {
                break;
            }
            let sym = &d.symbols[s];
            let file = sym.file as usize;
            let (unit, doc) = self.symbol_name(symbol_id(sym))?;
            if unit.is_empty() || known.contains(&symbol_id(sym)) || !self.has_unit(d, file, &unit)
            {
                continue;
            }
            out.push(EntryPoint {
                symbol: symbol_id(sym),
                path: d.paths[file].to_string(),
                unit,
                line: sym.line,
                kind: EntryKind::Used,
                doc: doc.as_deref().and_then(sentence),
                reach: reach(d, &folders, s as u32),
                used_by,
            });
        }
        Ok(out)
    }

    /// Every candidate of the repo, found once.
    pub(super) fn candidates_of<'a>(&self, d: &'a Data) -> &'a [Candidate] {
        &self.entries_of(d).list
    }

    /// The candidates and the files their flows pass, found once.
    pub(super) fn entries_of<'a>(&self, d: &'a Data) -> &'a Entries {
        // Reading the index only fails when the database is gone, and then nothing else works.
        d.entries
            .get_or_init(|| Entries::new(d, self.candidates(d).unwrap_or_default()))
    }

    /// Every candidate of the repo, best first.
    fn candidates(&self, d: &Data) -> Result<Vec<Candidate>> {
        let code = |f: usize| d.classes[f] == Class::Code && has_flow(d.langs[f]);
        let called = |s: usize| d.calls.into.row(s).iter().any(|&c| d.in_code(c));
        // Code elsewhere uses the file, so the repo holds the users of what it exports: a
        // function of it that nothing calls is unused or reached in a way the index cannot
        // see, not a way in. A front file that passes the names on is not a user.
        let used = |f: usize| {
            d.links.into.row(f).iter().any(|&u| {
                let path = &*d.paths[u as usize];
                d.classes[u as usize] == Class::Code && !is_tooling(path) && !is_front(path)
            })
        };
        let mut kinds: HashMap<u32, EntryKind> = HashMap::new();
        let mut parts: HashMap<u32, u64> = HashMap::new();
        for (i, s) in d.symbols.iter().enumerate() {
            let f = s.file as usize;
            if !s.callable || !s.top || !code(f) {
                continue;
            }
            let path = &*d.paths[f];
            if s.main && !called(i) {
                kinds.insert(i as u32, EntryKind::Main);
            } else if s.command && s.exported && in_command_folder(path) {
                kinds.insert(i as u32, EntryKind::Command);
            } else if s.exported {
                let part = if s.starts {
                    self.part_started(d, i)?
                } else {
                    0
                };
                if part > 0 {
                    // Kept though the program calls it: the reader looks for it by name.
                    parts.insert(i as u32, part);
                }
                if part > 0 || (!called(i) && !used(f)) {
                    kinds.insert(i as u32, EntryKind::Export);
                }
            }
        }
        for s in self.programs(d, &kinds)? {
            kinds.insert(s, EntryKind::Main);
        }
        for (s, kind) in self.marked(d)? {
            kinds.insert(s, kind);
        }

        let folders = folder_ids(d);
        let mut out: Vec<Candidate> = kinds
            .into_par_iter()
            .map(|(symbol, kind)| (symbol, kind, reach(d, &folders, symbol)))
            .map(|(symbol, kind, reach)| Candidate {
                symbol,
                kind,
                reach,
                starts: kind == EntryKind::Main || parts.contains_key(&symbol),
                size: match kind {
                    EntryKind::Main => package_size(d, symbol),
                    _ => parts.get(&symbol).copied().unwrap_or(0),
                },
                nesting: d.packages_around(&d.paths[d.symbols[symbol as usize].file as usize])
                    as u32,
                tooling: is_tooling(&d.paths[d.symbols[symbol as usize].file as usize]),
            })
            // An export that goes nowhere explains nothing.
            .filter(|c| c.kind != EntryKind::Export || c.starts || c.reach > 1)
            .collect();
        out.sort_unstable_by(|a, b| {
            // Of equal reach, those of a crate's or package's front file first.
            let weight = |c: &Candidate| {
                let f = d.symbols[c.symbol as usize].file as usize;
                let name = d.paths[f].rsplit('/').next().unwrap_or("");
                let front = matches!(name.split('.').next(), Some("lib" | "main" | "index"));
                (front, d.weight(&(f..f + 1), Class::Code))
            };
            (b.reach, weight(b), a.symbol).cmp(&(a.reach, weight(a), b.symbol))
        });
        Ok(out)
    }

    /// Lines of the folder that a function starts, when it is in that folder and named after it:
    /// `startGatewayServer` in `gateway`, `runCli` in `cli`. 0 when it is not.
    fn part_started(&self, d: &Data, s: usize) -> Result<u64> {
        let path = &*d.paths[d.symbols[s].file as usize];
        let name = self.symbol_name(symbol_id(&d.symbols[s]))?.0;
        let dir = path.rsplit_once('/').map_or("", |p| p.0);
        let at_top = dir.strip_suffix("/src").unwrap_or(dir);
        if !starts_folder(&name, at_top.rsplit('/').next().unwrap_or("")) {
            return Ok(0);
        }
        Ok(d.visible_lines(&d.folder(at_top), Class::Code))
    }

    /// Functions started by files that are run and not imported: `entry.ts`, `main.tsx`. Calls at
    /// the top of a file have no caller in the index, so look for functions nobody calls.
    fn programs(&self, d: &Data, known: &HashMap<u32, EntryKind>) -> Result<Vec<u32>> {
        let folders = folder_ids(d);
        let uncalled = |s: &usize| {
            d.symbols[*s].callable
                && d.symbols[*s].top
                && !d.calls.into.row(*s).iter().any(|&c| d.in_code(c))
        };
        let mut out = Vec::new();
        for f in 0..d.paths.len() {
            let path = &*d.paths[f];
            if d.classes[f] != Class::Code
                || !has_flow(d.langs[f])
                || !is_program(d, path)
                || is_tooling(path)
                || d.imports.into.row(f).iter().any(|&i| {
                    d.classes[i as usize] == Class::Code && !is_tooling(&d.paths[i as usize])
                })
            {
                continue;
            }
            let own: Vec<usize> = d.symbols_of(f).filter(uncalled).collect();
            if own
                .iter()
                .any(|s| known.get(&(*s as u32)) == Some(&EntryKind::Main))
            {
                continue;
            }
            let furthest = |v: Vec<usize>| {
                v.into_iter()
                    .max_by_key(|&s| (reach(d, &folders, s as u32), std::cmp::Reverse(s)))
            };
            let found = match furthest(own) {
                Some(s) => Some(s),
                None => {
                    // What it imports and starts: `App` of `main.tsx`.
                    let mut started = Vec::new();
                    for &t in d.imports.out.row(f) {
                        let t = t as usize;
                        if d.classes[t] != Class::Code {
                            continue;
                        }
                        let names = self
                            .index
                            .read(|c| iso_index::imports_between(c, d.id(f), d.id(t)))?;
                        let names: HashSet<String> = names.into_iter().flat_map(|n| n.1).collect();
                        for s in d.symbols_of(t).filter(uncalled) {
                            if names.contains(&self.symbol_name(symbol_id(&d.symbols[s]))?.0) {
                                started.push(s);
                            }
                        }
                    }
                    furthest(started)
                }
            };
            out.extend(found.map(|s| s as u32));
        }
        Ok(out)
    }

    /// Functions with a framework's mark above them: `#[tauri::command]`, `@app.get("/")`.
    fn marked(&self, d: &Data) -> Result<Vec<(u32, EntryKind)>> {
        let using = self
            .index
            .read(|c| iso_index::files_using_packages(c, FRAMEWORKS))?;
        let using: HashSet<i64> = using.into_iter().collect();
        let mut out = Vec::new();
        for f in (0..d.paths.len()).filter(|&f| d.classes[f] == Class::Code) {
            if !has_flow(d.langs[f]) || !using.contains(&d.id(f).as_i64()) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(self.root.join(&*d.paths[f])) else {
                continue;
            };
            let lines: Vec<&str> = text.lines().collect();
            for s in d.symbols_of(f).filter(|&s| d.symbols[s].callable) {
                if let Some(kind) = mark_above(&lines, d.symbols[s].line as usize) {
                    out.push((s as u32, kind));
                }
            }
        }
        Ok(out)
    }

    fn symbol_name(&self, id: SymbolId) -> Result<(String, Option<String>)> {
        Ok(self
            .index
            .read(|c| iso_index::symbol_by_id(c, id))?
            .map(|s| (s.qualified_name, s.doc))
            .unwrap_or_default())
    }

    /// The candidate as the reader sees it. `None` when it has no flow unit, or when it is an
    /// export that code uses by name without a call the index knows (a component, a callback).
    fn check(&self, d: &Data, c: &Candidate) -> Result<Option<EntryPoint>> {
        let s = &d.symbols[c.symbol as usize];
        let file = s.file as usize;
        let (unit, doc) = self.symbol_name(symbol_id(s))?;
        if unit.is_empty() || (c.kind == EntryKind::Command && !names_a_command(&unit)) {
            return Ok(None);
        }
        if c.kind == EntryKind::Export && !c.starts {
            for &user in d.imports.into.row(file) {
                if d.classes[user as usize] != Class::Code {
                    continue;
                }
                let lines = self.index.read(|conn| {
                    iso_index::imports_between(conn, d.id(user as usize), d.id(file))
                })?;
                if lines.iter().any(|l| l.1.contains(&unit)) {
                    return Ok(None);
                }
            }
        }
        // A component that only renders others has no calls to draw. Those it renders are not
        // followed, so opening it would show nothing.
        let component = matches!(d.langs[file], Language::Tsx | Language::Jsx);
        if !self.unit_is(d, file, &unit, |u| !component || makes_calls(&u.tree)) {
            return Ok(None);
        }
        let doc = doc.as_deref().and_then(sentence).or_else(|| {
            // A program is described at the top of its file.
            (c.kind == EntryKind::Main)
                .then(|| self.file_doc(d, file))
                .flatten()
                .map(|doc| doc.0)
        });
        Ok(Some(EntryPoint {
            symbol: symbol_id(s),
            path: d.paths[file].to_string(),
            unit,
            line: s.line,
            kind: c.kind,
            doc,
            reach: c.reach,
            used_by: (d.calls.into.row(c.symbol as usize).iter())
                .filter(|&&u| d.in_code(u) && d.symbols[u as usize].file != s.file)
                .count() as u32,
        }))
    }

    /// The function has a flow unit. Read without storing: a write would make every cache that
    /// follows the index's generation load again.
    fn has_unit(&self, d: &Data, file: usize, unit: &str) -> bool {
        self.unit_is(d, file, unit, |_| true)
    }

    fn unit_is(
        &self,
        d: &Data,
        file: usize,
        unit: &str,
        ok: impl Fn(&iso_core::FlowUnit) -> bool,
    ) -> bool {
        let path = &*d.paths[file];
        let Ok(text) = std::fs::read_to_string(self.root.join(path)) else {
            return false;
        };
        let lang = d.langs[file];
        std::panic::catch_unwind(|| iso_parse::flow_units(std::path::Path::new(path), lang, &text))
            .is_ok_and(|units| units.iter().any(|u| u.id == unit && ok(u)))
    }
}

/// Best first, but not one kind only: programs, then what users of the program run or call, then
/// far-reaching exports, in turns. One file gives a few at most before every other file had its
/// turn.
fn mixed<'a>(d: &Data, sorted: impl Iterator<Item = &'a Candidate>) -> Vec<&'a Candidate> {
    let mut turns: [Vec<&Candidate>; 3] = Default::default();
    let mut later: [Vec<&Candidate>; 3] = Default::default();
    let mut per_file: HashMap<u32, u32> = HashMap::new();
    let mut sorted: Vec<&Candidate> = sorted.collect();
    // Stable: of equal size, the order by reach stays.
    sorted.sort_by_key(|c| match c.starts {
        true => (c.nesting, std::cmp::Reverse(c.size)),
        false => (0, std::cmp::Reverse(0)),
    });
    for c in sorted {
        let kind = match c.kind {
            _ if c.starts => 0,
            EntryKind::Command | EntryKind::Handler => 1,
            _ => 2,
        };
        let n = per_file
            .entry(d.symbols[c.symbol as usize].file)
            .or_default();
        *n += 1;
        if *n <= PER_FILE {
            turns[kind].push(c);
        } else {
            later[kind].push(c);
        }
    }
    let mut out = Vec::new();
    for lists in [turns, later] {
        let mut lists = lists.map(|l| l.into_iter());
        loop {
            let before = out.len();
            for (list, n) in lists.iter_mut().zip(TURN) {
                out.extend(list.by_ref().take(n));
            }
            if out.len() == before {
                break;
            }
        }
    }
    out
}

/// Folders reached within [`DEPTH`] calls, its own included.
fn reach(d: &Data, folders: &[u32], symbol: u32) -> u32 {
    let mut seen: HashSet<u32> = HashSet::from([symbol]);
    let mut found: HashSet<u32> = HashSet::new();
    let mut level = vec![symbol];
    for step in 0..=DEPTH {
        let mut next = Vec::new();
        for &s in &level {
            found.insert(folders[d.symbols[s as usize].file as usize]);
            if step == DEPTH || seen.len() > VISIT {
                continue;
            }
            for &t in d.calls.out.row(s as usize) {
                if d.in_code(t) && seen.insert(t) {
                    next.push(t);
                }
            }
        }
        level = next;
    }
    found.len() as u32
}

/// The files that a flow passes, each with the number of its functions that the flow reaches:
/// those within [`FLOW_DEPTH`] calls of the start.
fn flow_files(d: &Data, symbol: u32) -> Vec<(u32, u32)> {
    let mut seen: HashSet<u32> = HashSet::from([symbol]);
    let mut files: Vec<u32> = Vec::new();
    let mut level = vec![symbol];
    for step in 0..=FLOW_DEPTH {
        let mut next = Vec::new();
        for &s in &level {
            files.push(d.symbols[s as usize].file);
            if step == FLOW_DEPTH || seen.len() > FLOW_VISIT {
                continue;
            }
            for &t in d.calls.out.row(s as usize) {
                if d.in_code(t) && seen.insert(t) {
                    next.push(t);
                }
            }
        }
        level = next;
    }
    files.sort_unstable();
    let mut out: Vec<(u32, u32)> = Vec::new();
    for f in files {
        match out.last_mut() {
            Some(l) if l.0 == f => l.1 += 1,
            _ => out.push((f, 1)),
        }
    }
    out
}

/// A number per file for the folder it is in.
fn folder_ids(d: &Data) -> Vec<u32> {
    let mut ids: HashMap<&str, u32> = HashMap::new();
    d.paths
        .iter()
        .map(|p| {
            let dir = p.rsplit_once('/').map_or("", |x| x.0);
            let next = ids.len() as u32;
            *ids.entry(dir).or_insert(next)
        })
        .collect()
}

/// A file that is run: a package's manifest runs it, or its name says so. `app.ts` and `server.ts`
/// say so only at the top of a package, where `node server.js` finds them.
fn is_program(d: &Data, path: &str) -> bool {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let stem = path.rsplit_once('.').map_or(path, |p| p.0);
    let at_top = || {
        let top = dir.strip_suffix("src").unwrap_or(dir).trim_end_matches('/');
        d.is_package(top)
    };
    match name.split('.').next().unwrap_or(name) {
        "main" | "entry" | "cli" | "__main__" => true,
        "server" | "app" | "manage" if at_top() => true,
        _ => dir == "bin" || dir.ends_with("/bin") || d.packages.programs.iter().any(|p| p == stem),
    }
}

/// The file through which a package or module is used: `index.ts`, `lib.rs`, `__init__.py`.
fn is_front(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    matches!(
        name.split('.').next(),
        Some("index" | "lib" | "mod" | "__init__")
    )
}

/// Whether there is a call anywhere in it: returns alone draw nothing.
fn makes_calls(items: &[FlowItem]) -> bool {
    items.iter().any(|i| match i {
        FlowItem::Call { .. } => true,
        FlowItem::Block { children, .. } => makes_calls(children),
        FlowItem::Exit { .. } => false,
    })
}

/// The name says that it starts the thing that the folder is named after.
fn starts_folder(name: &str, folder: &str) -> bool {
    let plain = |s: &str| s.replace(['-', '_'], "").to_ascii_lowercase();
    let (name, folder) = (plain(name), plain(folder));
    ["start", "run", "serve", "launch"]
        .iter()
        .filter_map(|v| name.strip_prefix(v))
        .any(|rest| {
            !folder.is_empty()
                && (rest == folder
                    || ["server", "daemon", "cli", "app"]
                        .iter()
                        .any(|e| rest.strip_suffix(e) == Some(folder.as_str())))
        })
}

/// Lines of the package whose front file has this function, 0 for a file deeper inside.
fn package_size(d: &Data, symbol: u32) -> u64 {
    let path = &*d.paths[d.symbols[symbol as usize].file as usize];
    let dir = path.rsplit_once('/').map_or("", |p| p.0);
    let top = dir.strip_suffix("src").unwrap_or(dir).trim_end_matches('/');
    match d.is_package(top) {
        true => d.visible_lines(&d.folder(top), Class::Code),
        false => 0,
    }
}

/// `src/commands/status.ts`, `src/cli/run.ts`.
fn in_command_folder(path: &str) -> bool {
    path.split('/')
        .rev()
        .skip(1)
        .any(|d| matches!(d, "commands" | "cli"))
}

/// `statusCommand` and `runDoctorCommand` run a command; `formatExecCommand` makes text of one.
fn names_a_command(name: &str) -> bool {
    const VERBS: &[&str] = &[
        "add",
        "apply",
        "assert",
        "build",
        "configure",
        "create",
        "define",
        "extract",
        "find",
        "finalize",
        "format",
        "get",
        "has",
        "is",
        "load",
        "log",
        "make",
        "mark",
        "normalize",
        "parse",
        "prepare",
        "print",
        "read",
        "register",
        "render",
        "request",
        "resolve",
        "should",
        "split",
        "to",
        "validate",
        "with",
        "wrap",
    ];
    let verb: String = name
        .chars()
        .take_while(|c| c.is_ascii_lowercase())
        .collect();
    !VERBS.contains(&verb.as_str())
}

/// The kind that attributes or decorators at a function's first line give it.
fn mark_above(lines: &[&str], line: usize) -> Option<EntryKind> {
    let mut found = Vec::new();
    // Decorators can be part of the function's range or stand above it.
    let own = lines.iter().skip(line.saturating_sub(1)).take(8);
    found.extend(own.take_while(|l| l.trim_start().starts_with(['@', '#'])));
    for l in lines[..line.saturating_sub(1).min(lines.len())]
        .iter()
        .rev()
        .take(8)
    {
        let t = l.trim();
        if t.starts_with("#[") || t.starts_with('@') || t.starts_with("///") {
            found.push(l);
        } else {
            break;
        }
    }
    found.iter().find_map(|l| mark_kind(l.trim()))
}

fn mark_kind(mark: &str) -> Option<EntryKind> {
    if let Some(m) = mark.strip_prefix("#[") {
        let name = m.split(['(', ']']).next().unwrap_or(m);
        return matches!(
            name,
            "tauri::command" | "get" | "post" | "put" | "patch" | "delete" | "route"
        )
        .then_some(EntryKind::Handler);
    }
    let m = mark.strip_prefix('@')?;
    let name = m.split('(').next().unwrap_or(m).trim();
    let last = name.rsplit('.').next().unwrap_or(name);
    match last {
        "command" => Some(EntryKind::Command),
        "get" | "post" | "put" | "patch" | "delete" | "route" | "websocket"
            if name.contains('.') =>
        {
            Some(EntryKind::Handler)
        }
        "Get" | "Post" | "Put" | "Patch" | "Delete" => Some(EntryKind::Handler),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_that_start_a_folder() {
        assert!(starts_folder("startGatewayServer", "gateway"));
        assert!(starts_folder("run_cli", "cli"));
        assert!(starts_folder("runRelayDaemon", "relay"));
        assert!(starts_folder("startSpawnBroker", "spawn-broker"));
        assert!(!starts_folder("runNativeHookRelayCli", "cli"));
        assert!(!starts_folder("startDebugProxyServer", "proxy-capture"));
        assert!(!starts_folder("startServer", ""));
    }

    #[test]
    fn marks() {
        let rs = ["#[tauri::command]", "async fn open() {}"];
        assert_eq!(mark_above(&rs, 2), Some(EntryKind::Handler));
        let py = ["@app.get(\"/\")", "@login", "def index():", "    pass"];
        assert_eq!(mark_above(&py, 3), Some(EntryKind::Handler));
        assert_eq!(mark_above(&py, 1), Some(EntryKind::Handler));
        let py = ["@cli.command()", "def run():"];
        assert_eq!(mark_above(&py, 2), Some(EntryKind::Command));
        assert_eq!(mark_above(&["", "def run():"], 2), None);
        assert_eq!(mark_kind("@property"), None);
    }

    #[test]
    fn command_names() {
        assert!(names_a_command("statusCommand"));
        assert!(names_a_command("runDoctorCommand"));
        assert!(!names_a_command("formatExecCommand"));
        assert!(!names_a_command("registerCronAddCommand"));
    }
}
