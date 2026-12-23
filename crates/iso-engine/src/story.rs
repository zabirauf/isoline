//! Stories: a function's calls in order, followed across files.
//!
//! A story starts from the flow tree of a unit. Each call is resolved (`calls.rs`), calls that
//! say nothing are left out (`noise.rs`), and what is left is opened level by level until the
//! asked depth or the size limit is reached. Small callees are opened first within a level, so
//! one long function cannot use up the limit alone.
//!
//! Every call also gets an importance, 0 to 100, worked out when the story is told from what the
//! index knows of the callee (`rank.rs`): how much it reaches, how many others call it, whether
//! the call leaves the folder, and whether the caller waits for it, returns it or ends with it.
//! The views show the calls that matter and fold the rest in place, with a count.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Result, anyhow, bail};
use iso_core::ipc::{Story, StoryItem, StoryResolution, StoryTarget, StoryVia};
use iso_core::{
    BlockKind, CallFact, Confidence, EdgeKind, ExitKind, FileId, FlowItem, FlowTarget,
    FlowTargetKind, FlowUnit, Language, SymbolFact, SymbolId, SymbolKind,
};
use iso_index::{EdgeRow, FileRow};
use rayon::prelude::*;

use crate::Engine;
use crate::calls::{Callee, FileScope, Resolver};
use crate::edges::ExportTable;
use crate::noise;

pub(crate) mod rank;

/// Calls in one story.
const MAX_CALLS: usize = 400;
const MAX_DEPTH: u32 = 12;
/// Readers that weigh the callees of a story side by side: the index has four.
const WEIGHERS: usize = 3;

/// A flow unit: file and unit id.
type Key = (FileId, String);
/// A unit with its body.
type Told = (Key, Arc<Body>);

/// One file, ready to resolve its calls and describe its functions.
pub(crate) struct FileCx {
    scope: FileScope,
    units: HashMap<String, FlowUnit>,
    /// Calls by name.
    calls: HashMap<String, Vec<u32>>,
    source: String,
    /// Calls into other files that a precise indexer confirmed.
    precise: Vec<EdgeRow>,
}

/// A unit's flow with calls resolved and noise removed. Calls are numbered in order.
#[derive(Default)]
struct Body {
    items: Vec<Piece>,
    calls: Vec<Call>,
    hidden: u32,
}

enum Piece {
    Call(usize),
    Block {
        kind: BlockKind,
        kw: String,
        label: String,
        line: u32,
        children: Vec<Piece>,
    },
    Exit {
        kind: ExitKind,
        label: String,
        line: u32,
    },
}

struct Call {
    label: String,
    line: u32,
    awaited: bool,
    resolution: StoryResolution,
    confidence: Confidence,
    /// The symbol, and the unit to open, when it has one.
    target: Option<(FileId, String)>,
    external: Option<String>,
    /// The function gives back what this call gives it.
    returned: bool,
    /// Written as an argument of another call.
    nested: bool,
    /// Inside `catch` or `finally`: what happens when things went wrong.
    rescue: bool,
    /// The last call into the repo: where the function hands over.
    last: bool,
    /// Reached by its name across a process boundary.
    via: Option<StoryVia>,
}

/// What the index knows of a callee: see `rank.rs`.
#[derive(Clone, Copy, Default)]
struct Weight {
    reach: u32,
    callers: u32,
}

/// An opened call: its body, and the opened calls in it.
struct Node {
    key: Key,
    parent: Option<usize>,
    body: Arc<Body>,
    open: HashMap<usize, usize>,
    more: Vec<bool>,
}

struct Teller<'a> {
    eng: &'a Engine,
    table: ExportTable<'a>,
    files: parking_lot::RwLock<HashMap<FileId, Option<Arc<FileCx>>>>,
    bodies: parking_lot::RwLock<HashMap<Key, Arc<Body>>>,
    /// Names, and whether the repo has no function called that.
    foreign: parking_lot::RwLock<HashMap<String, bool>>,
}

impl Engine {
    /// The story of one flow unit, `depth` calls deep.
    pub fn story(self: &Arc<Self>, path: &str, unit: &str, depth: u32) -> Result<Story> {
        let row = self.fresh_row(path)?;
        let t = Teller {
            eng: self,
            table: ExportTable::lazy(self),
            files: Default::default(),
            bodies: Default::default(),
            foreign: Default::default(),
        };
        let cx = t
            .file(row.id)
            .ok_or_else(|| anyhow!("cannot read {path}"))?;
        let Some(unit) = cx.unit_of(unit) else {
            bail!("no flow unit {unit} in {path}");
        };
        let depth = depth.clamp(1, MAX_DEPTH);
        t.tell((row.id, unit), depth)
    }

    /// A symbol as a story shows it, and whether it is a method of an interface or a trait.
    /// `files` keeps what was read, for the next symbol.
    pub(crate) fn describe(
        &self,
        id: SymbolId,
        files: &mut HashMap<FileId, Option<FileCx>>,
    ) -> Option<(StoryTarget, bool)> {
        let s = self.index.read(|c| iso_index::symbol_by_id(c, id)).ok()??;
        let cx = files.entry(s.file_id).or_insert_with(|| {
            let row = self.index.read(|c| iso_index::file_by_id(c, s.file_id));
            FileCx::load(self, &row.ok()??).ok()
        });
        let cx = cx.as_ref()?;
        let open = s.kind == SymbolKind::Method && cx.is_abstract(&s.qualified_name);
        Some((cx.target(&s.qualified_name)?, open))
    }

    /// For each function (file and qualified name): its calls whose target the index does not
    /// know, as its story shows them.
    pub(crate) fn lost_calls(&self, of: &[(FileId, String)]) -> Vec<Vec<Lost>> {
        let t = Teller {
            eng: self,
            table: ExportTable::lazy(self),
            files: Default::default(),
            bodies: Default::default(),
            foreign: Default::default(),
        };
        let lost = |(file, name): &(FileId, String)| {
            let Some(unit) = t.file(*file).and_then(|f| f.unit_of(name)) else {
                return Vec::new();
            };
            let calls = t.body(&(*file, unit));
            let calls = calls.calls.iter();
            calls
                .filter(|c| c.resolution == StoryResolution::Unknown)
                .map(|c| Lost {
                    label: c.label.clone(),
                    line: c.line,
                    hands_over: c.awaited || c.returned,
                })
                .collect()
        };
        crate::indexer::index_pool().install(|| of.par_iter().map(lost).collect())
    }
}

/// A call whose target the index does not know.
pub(crate) struct Lost {
    pub label: String,
    pub line: u32,
    /// The caller waits for it or returns what it gives.
    pub hands_over: bool,
}

/// A file of tests, by its path.
pub(crate) fn is_test_path(path: &str) -> bool {
    let (dirs, file) = path.rsplit_once('/').unwrap_or(("", path));
    let stem = file.split('.').next().unwrap_or(file);
    file.contains(".test.")
        || file.contains(".spec.")
        || file.contains(".test-")
        || stem.ends_with("_test")
        || stem.ends_with("_tests")
        || stem.starts_with("test_")
        || stem == "conftest"
        || dirs.split('/').any(|d| {
            matches!(
                d,
                "test" | "tests" | "__tests__" | "e2e" | "testing" | "test-helpers" | "fixtures"
            )
        })
}

pub(crate) fn is_test(path: &str, name: &str) -> bool {
    is_test_path(path) || (path.ends_with(".rs") && name.split('.').next() == Some("tests"))
}

/// A callee label as name and receiver, the way call facts have them. A path keeps its `::`.
fn split_label(label: &str) -> (&str, Option<&str>) {
    let l = label.strip_prefix("new ").unwrap_or(label);
    let l = match l.find("::<") {
        Some(i) if l.ends_with('>') => &l[..i],
        _ => l,
    };
    let from = l
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_alphanumeric() || matches!(c, '_' | '$' | '#'))
        .last()
        .map_or(l.len(), |x| x.0);
    let (before, name) = l.split_at(from);
    let receiver = match before.strip_suffix('.') {
        Some(r) => r.trim_end_matches(['?', '!']),
        None => before,
    };
    (name, (!receiver.is_empty()).then_some(receiver))
}

impl FileCx {
    fn load(eng: &Engine, row: &FileRow) -> Result<FileCx> {
        let source = std::fs::read_to_string(eng.root.join(&row.path)).unwrap_or_default();
        let facts = eng.facts_for(row)?;
        let units = eng.flow_units_for(row, &source)?;
        let (imports, edges) = eng.index.read(|c| {
            Ok((
                iso_index::imports_for_file(c, row.id)?,
                iso_index::edges_from_file(c, row.id)?,
            ))
        })?;
        let mut calls: HashMap<String, Vec<u32>> = HashMap::new();
        for (i, c) in facts.calls.iter().enumerate() {
            match calls.get_mut(&c.name) {
                Some(v) => v.push(i as u32),
                None => {
                    calls.insert(c.name.clone(), vec![i as u32]);
                }
            }
        }
        let scope = FileScope::new(row.id, &row.path, row.lang, facts, &imports);
        let own: std::collections::HashSet<SymbolId> = scope
            .facts
            .symbols
            .iter()
            .map(|s| scope.symbol_id(s))
            .collect();
        let precise = edges
            .into_iter()
            .filter(|e| {
                e.kind == EdgeKind::Call
                    && e.confidence == Confidence::Exact
                    && e.to_symbol.is_some_and(|t| !own.contains(&t))
            })
            .collect();
        Ok(FileCx {
            units: units.into_iter().map(|u| (u.id.clone(), u)).collect(),
            calls,
            scope,
            source,
            precise,
        })
    }

    /// The unit that runs when `name` is called: a class runs its constructor.
    fn unit_of(&self, name: &str) -> Option<String> {
        [
            name.to_string(),
            format!("{name}.constructor"),
            format!("{name}.__init__"),
        ]
        .into_iter()
        .find(|u| self.units.contains_key(u))
    }

    /// The call fact behind a flow call: it has the exact caller, and the whole receiver when
    /// the label was cut.
    fn fact(&self, unit: &FlowUnit, label: &str, name: &str, line: u32) -> Option<&CallFact> {
        let head = |s: &str| {
            let s = s.strip_prefix("new ").unwrap_or(s);
            let end = s
                .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '$' | '#')))
                .unwrap_or(s.len());
            s[..end].to_string()
        };
        let want = head(label);
        self.calls
            .get(name)?
            .iter()
            .map(|&i| &self.scope.facts.calls[i as usize])
            .filter(|c| c.line >= line && c.line <= (line + 40).min(unit.end))
            .find(|c| head(&c.callee) == want)
    }

    /// A method of an interface or a trait: which implementation runs is not known.
    pub(crate) fn is_abstract(&self, name: &str) -> bool {
        name.rsplit_once('.')
            .and_then(|(owner, _)| self.scope.symbol(owner))
            .is_some_and(|o| matches!(o.kind, SymbolKind::Interface | SymbolKind::Trait))
    }

    fn target(&self, name: &str) -> Option<StoryTarget> {
        let s = self.scope.symbol(name);
        let unit = self.units.get(name);
        // A factory's method has no symbol of its own: the factory's card holds it.
        let symbol = match (s, unit) {
            (Some(s), _) => s,
            (None, Some(u)) => self.scope.caller(Some(&u.owner))?,
            (None, None) => return None,
        };
        let (start, end) = match (s, unit) {
            (None, Some(u)) => (u.start, u.end),
            _ => (symbol.start_line, symbol.end_line),
        };
        let (params, returns) = match s {
            Some(s) if is_value(s) => (Vec::new(), None),
            Some(s) if s.signature.chars().count() < 199 => {
                let sig = crate::sig::parse(&s.signature);
                (sig.params, sig.returns)
            }
            _ => {
                let lines: Vec<&str> = self.source.lines().collect();
                let head = crate::sig::declaration_head(&lines, start, end);
                let sig = crate::sig::parse(&head);
                (sig.params, sig.returns)
            }
        };
        let owner = match (s, name.rsplit_once('.')) {
            (Some(s), Some((o, _))) => {
                let of_type = s.kind == SymbolKind::Method
                    || self.scope.symbol(o).is_some_and(|p| p.kind.is_type_like());
                of_type.then(|| o.to_string())
            }
            _ => None,
        };
        Some(StoryTarget {
            symbol: self.scope.symbol_id(symbol),
            path: self.scope.path.clone(),
            name: name.to_string(),
            owner,
            start,
            end,
            exported: symbol.exported,
            doc: s
                .and_then(|s| crate::view::doc_summary(&s.doc))
                .map(|d| d.desc),
            params,
            returns,
            test: is_test(&self.scope.path, name),
        })
    }
}

fn is_value(s: &SymbolFact) -> bool {
    s.kind.is_type_like() || matches!(s.kind, SymbolKind::Constant | SymbolKind::Variable)
}

impl Teller<'_> {
    fn file(&self, id: FileId) -> Option<Arc<FileCx>> {
        if let Some(f) = self.files.read().get(&id) {
            return f.clone();
        }
        let row = self
            .eng
            .index
            .read(|c| iso_index::file_by_id(c, id))
            .ok()
            .flatten();
        let f = row
            .and_then(|r| FileCx::load(self.eng, &r).ok())
            .map(Arc::new);
        self.files.write().entry(id).or_insert(f).clone()
    }

    fn body(&self, key: &Key) -> Arc<Body> {
        if let Some(b) = self.bodies.read().get(key) {
            return Arc::clone(b);
        }
        let mut body = Body::default();
        if let Some(cx) = self.file(key.0)
            && let Some(unit) = cx.units.get(&key.1)
        {
            let mut w = Walk {
                t: self,
                cx: &cx,
                unit,
                r: Resolver {
                    scope: &cx.scope,
                    table: &self.table,
                },
                body: &mut body,
                rescue: 0,
            };
            let mut items = w.items(&unit.tree, true);
            if w.body.calls.is_empty() {
                // Nothing is called: only a throw is worth telling.
                items.retain(throws);
            }
            body.items = items;
            // Where the function hands over: its last call into the repo that is not clean-up.
            let hands_over = |c: &&mut Call| !c.rescue && !c.nested && c.target.is_some();
            if let Some(c) = body.calls.iter_mut().rev().find(hands_over) {
                c.last = true;
            }
        }
        let body = Arc::new(body);
        self.bodies
            .write()
            .entry(key.clone())
            .or_insert(body)
            .clone()
    }

    fn tell(&self, root: Key, depth: u32) -> Result<Story> {
        let pool = crate::indexer::index_pool();
        let body = self.body(&root);
        let mut total = body.calls.len().min(MAX_CALLS);
        let mut truncated = body.calls.len() > MAX_CALLS;
        let node = |key: Key, parent: Option<usize>, body: Arc<Body>| Node {
            key,
            parent,
            more: vec![false; body.calls.len()],
            open: HashMap::new(),
            body,
        };
        let mut nodes = vec![node(root, None, body)];
        let mut level = vec![0usize];
        for d in 1..=depth {
            // Calls of this level that lead somewhere, with the unit each one runs.
            let targets: Vec<(usize, usize, (FileId, String))> = level
                .iter()
                .flat_map(|&n| {
                    let calls = nodes[n].body.calls.iter().take(MAX_CALLS).enumerate();
                    calls.filter_map(move |(i, c)| c.target.clone().map(|t| (n, i, t)))
                })
                .collect();
            let mut keys: Vec<&(FileId, String)> = targets.iter().map(|t| &t.2).collect();
            keys.sort_unstable();
            keys.dedup();
            let ready: HashMap<&(FileId, String), Told> = pool.install(|| {
                keys.into_par_iter()
                    .filter_map(|t| {
                        let unit = self.file(t.0)?.unit_of(&t.1)?;
                        let key = (t.0, unit);
                        let body = self.body(&key);
                        Some((t, (key, body)))
                    })
                    .collect()
            });
            let mut next: Vec<(usize, usize, &Told)> = targets
                .iter()
                .filter_map(|(n, i, t)| Some((*n, *i, ready.get(t)?)))
                .filter(|(n, _, (key, _))| !is_open(&nodes, *n, key))
                .collect();
            next.sort_by_key(|(_, _, (_, b))| b.calls.len());
            level = Vec::new();
            for (n, i, (key, body)) in next {
                let calls = body.calls.len();
                if d == depth {
                    nodes[n].more[i] = calls > 0;
                } else if total + calls > MAX_CALLS {
                    nodes[n].more[i] = true;
                    truncated = true;
                } else {
                    total += calls;
                    let id = nodes.len();
                    nodes.push(node(key.clone(), Some(n), Arc::clone(body)));
                    nodes[n].open.insert(i, id);
                    level.push(id);
                }
            }
        }
        let mut story = Story {
            root: self
                .file(nodes[0].key.0)
                .and_then(|f| f.target(&nodes[0].key.1))
                .ok_or_else(|| anyhow!("no symbol {}", nodes[0].key.1))?,
            items: Vec::new(),
            depth,
            resolved: 0,
            external: 0,
            unknown: 0,
            hidden: nodes.iter().map(|n| n.body.hidden).sum(),
            truncated,
        };
        let told = self.targets(&nodes);
        let body = Arc::clone(&nodes[0].body);
        story.items = self.render(&nodes, 0, &body.items, "", &mut story, &told);
        Ok(story)
    }

    /// Every function the story calls, as it is shown, with what the index knows of it.
    fn targets(&self, nodes: &[Node]) -> HashMap<Key, Option<(StoryTarget, Weight)>> {
        let mut told: HashMap<Key, Option<(StoryTarget, Weight)>> = HashMap::new();
        for n in nodes {
            for t in n.body.calls.iter().take(MAX_CALLS).flat_map(|c| &c.target) {
                if !told.contains_key(t) {
                    let target = self.file(t.0).and_then(|f| f.target(&t.1));
                    told.insert(t.clone(), target.map(|t| (t, Weight::default())));
                }
            }
        }
        // A few readers side by side, each with a share of the functions: what one callee
        // reaches the next one often reaches too, so a share is weighed by one reader. A failed
        // read leaves the weights at nothing: the story is still told, unranked.
        let mut all: Vec<&mut (StoryTarget, Weight)> = told.values_mut().flatten().collect();
        all.sort_unstable_by(|a, b| (&a.0.path, a.0.start).cmp(&(&b.0.path, b.0.start)));
        let share = all.len().div_ceil(WEIGHERS).max(1);
        crate::indexer::index_pool().install(|| {
            all.par_chunks_mut(share).for_each(|part| {
                let weighed = self.eng.index.read(|c| {
                    let mut w = rank::Weigher::new(c);
                    for (t, weight) in part.iter_mut().map(|x| &mut **x) {
                        *weight = Weight {
                            reach: w.reach(t.symbol)?,
                            callers: w.callers(t.symbol)?,
                        };
                    }
                    Ok(())
                });
                weighed.ok();
            })
        });
        told
    }

    fn render(
        &self,
        nodes: &[Node],
        n: usize,
        items: &[Piece],
        prefix: &str,
        story: &mut Story,
        told: &HashMap<Key, Option<(StoryTarget, Weight)>>,
    ) -> Vec<StoryItem> {
        let mut out: Vec<StoryItem> = Vec::with_capacity(items.len());
        for p in items {
            let id = format!("{prefix}{}", out.len());
            match p {
                Piece::Call(i) if *i >= MAX_CALLS => {}
                Piece::Call(i) => {
                    let c = &nodes[n].body.calls[*i];
                    match c.resolution {
                        StoryResolution::Repo => story.resolved += 1,
                        StoryResolution::External => story.external += 1,
                        StoryResolution::Unknown => story.unknown += 1,
                    }
                    let known = c.target.as_ref().and_then(|t| told.get(t)?.as_ref());
                    let from = self.file(nodes[n].key.0);
                    let from = from.as_ref().map_or("", |f| f.scope.path.as_str());
                    let importance = importance(c, from, known);
                    let target = known.map(|k| k.0.clone());
                    let children = match nodes[n].open.get(i) {
                        Some(&k) => {
                            let body = Arc::clone(&nodes[k].body);
                            let prefix = format!("{id}.");
                            self.render(nodes, k, &body.items, &prefix, story, told)
                        }
                        None => Vec::new(),
                    };
                    let recursive = c.target.as_ref().is_some_and(|t| {
                        self.file(t.0)
                            .and_then(|f| f.unit_of(&t.1))
                            .is_some_and(|u| is_open(nodes, n, &(t.0, u)))
                    });
                    out.push(StoryItem::Call {
                        id,
                        label: c.label.clone(),
                        line: c.line,
                        awaited: c.awaited,
                        resolution: c.resolution,
                        confidence: c.confidence,
                        target,
                        external: c.external.clone(),
                        via: c.via,
                        children,
                        more: nodes[n].more[*i],
                        recursive,
                        importance,
                    });
                }
                Piece::Block {
                    kind,
                    kw,
                    label,
                    line,
                    children,
                } => {
                    let children = self.render(nodes, n, children, &format!("{id}."), story, told);
                    if !children.is_empty() {
                        out.push(StoryItem::Block {
                            kind: *kind,
                            kw: kw.clone(),
                            label: label.clone(),
                            line: *line,
                            children,
                        });
                    }
                }
                Piece::Exit { kind, label, line } => out.push(StoryItem::Exit {
                    kind: *kind,
                    label: label.clone(),
                    line: *line,
                }),
            }
        }
        out
    }
}

/// The first two folders of a path: `src/cli`, `extensions/telegram`.
fn area(path: &str) -> &str {
    let dirs = path.rsplit_once('/').map_or("", |x| x.0);
    match dirs.match_indices('/').nth(1) {
        Some((i, _)) => &dirs[..i],
        None => dirs,
    }
}

/// How much a call matters in the function it is written in, 0 to 100. `from` is the caller's
/// file. Only the order among the calls of one function is used: the views show the highest and
/// fold the rest.
///
/// A callee counts for what it reaches (most of the score), a little for its length, and for how
/// far from the caller it lives. A helper everybody calls loses points. Waiting for a call,
/// returning its result or ending with it adds; being an argument of another call, or part of
/// clean-up after an error, takes away.
fn importance(c: &Call, from: &str, to: Option<&(StoryTarget, Weight)>) -> u8 {
    let mut s = match (c.resolution, to) {
        (StoryResolution::Repo, Some((t, w))) => {
            let lines = t.end.saturating_sub(t.start) + 1;
            let reach = 40.0 * (w.reach as f32 / rank::REACH_CAP as f32).sqrt();
            let size = 8.0 * ((1.0 + lines as f32).ln() / 121f32.ln()).min(1.0);
            let far = if t.path == from {
                0.0
            } else if area(&t.path) != area(from) {
                12.0
            } else if t.path.rsplit_once('/').map(|x| x.0) != from.rsplit_once('/').map(|x| x.0) {
                8.0
            } else {
                4.0
            };
            20.0 + reach + size + far - 22.0 * rank::helper(w.callers, lines, w.reach)
        }
        (StoryResolution::Repo, None) => 20.0,
        // A package: it leaves the repo, and what it reaches is not known.
        (StoryResolution::External, _) => 30.0,
        (StoryResolution::Unknown, _) => 14.0,
    };
    if c.awaited {
        s += 8.0;
    }
    if c.returned {
        s += 10.0;
    }
    if c.last {
        s += 12.0;
    }
    if c.nested {
        s -= 8.0;
    }
    if c.rescue {
        s -= 10.0;
    }
    s.round().clamp(0.0, 100.0) as u8
}

/// The unit is this node or one above it.
fn is_open(nodes: &[Node], n: usize, key: &Key) -> bool {
    std::iter::successors(Some(n), |&n| nodes[n].parent).any(|n| &nodes[n].key == key)
}

fn throws(p: &Piece) -> bool {
    match p {
        Piece::Call(_) => true,
        Piece::Exit { kind, .. } => *kind == ExitKind::Throw,
        Piece::Block { children, .. } => children.iter().any(throws),
    }
}

/// One call of a unit, as its story has it.
pub(crate) struct ToldCall {
    pub line: u32,
    pub confidence: Confidence,
    /// The function reached, when it is in the repo.
    pub target: Option<(FileId, String)>,
}

/// One flow unit's calls as its story has them, before any callee is opened.
pub(crate) struct ToldUnit {
    pub unit: String,
    pub owner: String,
    pub calls: Vec<ToldCall>,
    pub external: u32,
    pub unknown: u32,
    pub hidden: u32,
    pub truncated: bool,
}

impl Engine {
    /// Every flow unit of a file as a story tells it, one call deep, with one teller for the
    /// whole file. The file page is built on these, so it cannot disagree with a story.
    pub(crate) fn told_units(&self, file: FileId) -> Vec<ToldUnit> {
        let t = Teller {
            eng: self,
            table: ExportTable::lazy(self),
            files: Default::default(),
            bodies: Default::default(),
            foreign: Default::default(),
        };
        let Some(cx) = t.file(file) else {
            return Vec::new();
        };
        let mut units: Vec<&FlowUnit> = cx.units.values().collect();
        units.sort_by_key(|u| (u.start, u.id.as_str()));
        units
            .into_iter()
            .map(|u| {
                let body = t.body(&(file, u.id.clone()));
                let shown = || body.calls.iter().take(MAX_CALLS);
                let count = |r| shown().filter(|c| c.resolution == r).count() as u32;
                ToldUnit {
                    unit: u.id.clone(),
                    owner: u.owner.clone(),
                    calls: shown()
                        .map(|c| ToldCall {
                            line: c.line,
                            confidence: c.confidence,
                            target: c.target.clone(),
                        })
                        .collect(),
                    external: count(StoryResolution::External),
                    unknown: count(StoryResolution::Unknown),
                    hidden: body.hidden,
                    truncated: body.calls.len() > MAX_CALLS,
                }
            })
            .collect()
    }
}

/// Turns one unit's flow items into the pieces a story shows.
struct Walk<'a, 'b> {
    t: &'a Teller<'a>,
    cx: &'a FileCx,
    unit: &'a FlowUnit,
    r: Resolver<'a>,
    body: &'b mut Body,
    /// `catch` and `finally` blocks around what is walked.
    rescue: u32,
}

impl Walk<'_, '_> {
    fn items(&mut self, items: &[FlowItem], top: bool) -> Vec<Piece> {
        let mut out = Vec::new();
        // The condition of an `if` that was left out, for the `else` after it.
        let mut skipped: Option<String> = None;
        // Calls written directly in this list since the last statement that ended.
        let mut direct: Vec<usize> = Vec::new();
        for it in items {
            let was = skipped.take();
            match it {
                FlowItem::Call {
                    label,
                    target,
                    line,
                    awaited,
                    arg_of,
                    inner,
                    ..
                } => {
                    // `call("open_repo")`: a command sent by name, told as the handler it reaches.
                    let (name, recv) = split_label(label);
                    let sends = recv.is_none() && self.r.command_sent(name, *line).is_some();
                    let local = target.kind == FlowTargetKind::Local && !inner.is_empty() && !sends;
                    // A helper inside the unit is told where it is called.
                    if !local {
                        let label = label.replace(" .", ".");
                        let call = self
                            .call(&label, target, *line, *awaited)
                            .filter(|c| !self.chained(c));
                        match call {
                            Some(mut c) => {
                                if sends && c.resolution == StoryResolution::Repo {
                                    c.via = Some(StoryVia::Command);
                                }
                                // `(condition)` is not a call: the call decides a branch.
                                c.nested = arg_of.as_deref().is_some_and(|a| !a.starts_with('('));
                                c.rescue = self.rescue > 0;
                                direct.push(self.body.calls.len());
                                out.push(Piece::Call(self.body.calls.len()));
                                self.body.calls.push(c);
                            }
                            None => self.body.hidden += 1,
                        }
                    }
                    if !sends {
                        out.extend(self.items(inner, false));
                    }
                    // Conditions with calls come just before their block.
                    skipped = was;
                }
                FlowItem::Block {
                    kind,
                    kw,
                    label,
                    line,
                    children,
                } => {
                    direct.clear();
                    let rescue = matches!(kind, BlockKind::Catch | BlockKind::Finally);
                    self.rescue += rescue as u32;
                    let mut children = self.items(children, false);
                    self.rescue -= rescue as u32;
                    let matters = children.iter().any(|c| {
                        !matches!(
                            c,
                            Piece::Exit {
                                kind: ExitKind::Return,
                                ..
                            }
                        )
                    });
                    if !matters {
                        if kw == "if" {
                            skipped = Some(label.clone());
                        }
                        continue;
                    }
                    let (mut kw, mut label) = (kw.clone(), label.clone());
                    if kw == "else"
                        && let Some(cond) = was
                    {
                        // `else { if (b) … }` after a dropped `if (a)` keeps its own condition.
                        kw = "unless".into();
                        label = cond;
                    }
                    if children.len() == 1
                        && kw == "body"
                        && matches!(children[0], Piece::Block { .. })
                    {
                        out.append(&mut children);
                        continue;
                    }
                    out.push(Piece::Block {
                        kind: *kind,
                        kw,
                        label,
                        line: *line,
                        children,
                    });
                }
                FlowItem::Exit {
                    kind,
                    label,
                    line,
                    early,
                    ..
                } => {
                    // The calls of a `return` statement are on its lines: what they give is
                    // what the function gives back.
                    for i in direct.drain(..) {
                        let c = &mut self.body.calls[i];
                        c.returned = *kind == ExitKind::Return && c.line >= *line && !c.nested;
                    }
                    let keep = match kind {
                        // `?` passes an error on. It is on most lines and tells nothing.
                        ExitKind::Throw => {
                            self.cx.scope.lang != Language::Rust
                                || label.split('(').next().is_some_and(|m| m.ends_with('!'))
                        }
                        ExitKind::Return => !label.is_empty() && (!top || *early != Some(true)),
                    };
                    if keep {
                        out.push(Piece::Exit {
                            kind: *kind,
                            label: label.clone(),
                            line: *line,
                        });
                    }
                }
            }
        }
        out
    }

    /// What a call is in the story, or `None` when it is left out.
    fn call(&self, label: &str, target: &FlowTarget, line: u32, awaited: bool) -> Option<Call> {
        let lang = self.cx.scope.lang;
        let cut = label.contains('…');
        let (mut name, mut recv) = split_label(label);
        if cut && let Some(id) = target.id.as_deref() {
            name = split_label(id).0;
            recv = None;
        }
        if name.is_empty() {
            return None;
        }
        let fact = self.cx.fact(self.unit, label, name, line);
        let path = fact.and_then(crate::calls::receiver);
        if cut {
            recv = path.as_deref();
        }
        let caller = fact
            .and_then(|f| f.caller.as_deref())
            .unwrap_or(&self.unit.id);
        let at = fact.map_or(line, |f| f.line);
        let bare = recv.is_none();
        let show = |resolution, confidence, target, external| {
            Some(Call {
                label: label.to_string(),
                line,
                awaited,
                resolution,
                confidence,
                target,
                external,
                returned: false,
                nested: false,
                rescue: false,
                last: false,
                via: None,
            })
        };
        let unknown = |ty| show(StoryResolution::Unknown, Confidence::Heuristic, None, ty);
        let callee = if bare && target.kind == FlowTargetKind::Param {
            Callee::Unknown {
                ty: None,
                factory: None,
            }
        } else {
            self.r.resolve(Some(caller), name, recv, at)
        };
        let callee = self.precise(callee, caller, name, at);
        match callee {
            Callee::Symbol {
                file,
                mut name,
                mut kind,
                confidence,
                ..
            } => {
                let mut file = file;
                if !kind.is_callable()
                    && !kind.is_type_like()
                    && let Some(f) = self.r.behind(file, &name)
                {
                    (file, name, kind) = (f.file, f.name, f.kind);
                }
                let data = match lang {
                    Language::Rust => kind.is_type_like(),
                    _ => {
                        kind.is_type_like()
                            && (name.ends_with("Error") || name.ends_with("Exception"))
                    }
                };
                if data {
                    return None;
                }
                // Through an interface or a trait: the method is known, the one that runs is not.
                let open = kind == SymbolKind::Method
                    && confidence != Confidence::Exact
                    && self.t.file(file).is_some_and(|f| f.is_abstract(&name));
                let confidence = if open {
                    Confidence::Inferred
                } else {
                    confidence
                };
                let t = Some((file, name));
                show(StoryResolution::Repo, confidence, t, None)
            }
            Callee::External { module, name } => {
                if noise::hides_external(lang, &module, &name) {
                    return None;
                }
                let p = match name.split_once(['.', ':']) {
                    Some((m, _)) if module == "std" => format!("std::{m}"),
                    _ => noise::package(lang, &module),
                };
                show(
                    StoryResolution::External,
                    Confidence::Heuristic,
                    None,
                    Some(p),
                )
            }
            Callee::Unknown { ty, factory } => {
                // A method of an object that a factory returned.
                let unit = match (&factory, &target.unit) {
                    (Some((f, maker)), _) => Some((*f, format!("{maker}.{name}"))),
                    (None, Some(u)) => Some((self.cx.scope.id, u.clone())),
                    _ => None,
                };
                if let Some((f, u)) = unit {
                    let own = f == self.cx.scope.id;
                    let known = if own {
                        self.cx.units.contains_key(&u)
                    } else {
                        self.t.file(f).is_some_and(|c| c.units.contains_key(&u))
                    };
                    if known {
                        let c = if own {
                            Confidence::Exact
                        } else {
                            Confidence::Heuristic
                        };
                        return show(StoryResolution::Repo, c, Some((f, u)), None);
                    }
                }
                // A variant with data, or a derived constructor.
                if lang == Language::Rust
                    && recv.is_some_and(|r| r.ends_with("::"))
                    && (name.starts_with(|c: char| c.is_uppercase()) || name == "default")
                {
                    return None;
                }
                if let Some(ty) = ty {
                    // Derived, or made by a macro: `id.clone()`, `id.as_i64()`.
                    let made = lang == Language::Rust
                        && (noise::hides_method(lang, "", name) || self.foreign(name));
                    return if made || noise::hides_typed(lang, &ty, name) {
                        None
                    } else {
                        unknown(Some(ty))
                    };
                }
                if bare {
                    if let Some(p) = noise::outside(lang, name)
                        && target.kind != FlowTargetKind::Param
                    {
                        return show(
                            StoryResolution::External,
                            Confidence::Heuristic,
                            None,
                            Some(p.into()),
                        );
                    }
                    // A second call of a helper that is already told, or state setters.
                    let hidden = target.kind == FlowTargetKind::Local
                        || noise::hides_function(lang, name)
                        || self.is_setter(name);
                    return if hidden { None } else { unknown(None) };
                }
                let r = recv.unwrap_or("");
                if let Some(p) = noise::outside(lang, r) {
                    return show(
                        StoryResolution::External,
                        Confidence::Heuristic,
                        None,
                        Some(p.into()),
                    );
                }
                if target.kind == FlowTargetKind::Builtin
                    || noise::hides_method(lang, r, name)
                    || (!noise::is_js(lang) && self.foreign(name))
                {
                    return None;
                }
                unknown(None)
            }
        }
    }

    /// The next link of a chain into the same package: `builder.hidden(true).build()` is told
    /// once.
    fn chained(&self, c: &Call) -> bool {
        c.resolution == StoryResolution::External
            && split_label(&c.label).1.is_some_and(|r| r.contains('('))
            && self.body.calls.last().is_some_and(|p| {
                p.resolution == StoryResolution::External && p.external == c.external
            })
    }

    /// No function of the repo has this name, so an untyped receiver is not from the repo.
    fn foreign(&self, name: &str) -> bool {
        if let Some(f) = self.t.foreign.read().get(name) {
            return *f;
        }
        let f = self
            .t
            .eng
            .index
            .read(|c| iso_index::has_callable(c, name))
            .is_ok_and(|found| !found);
        self.t.foreign.write().insert(name.to_string(), f);
        f
    }

    /// React's `const [x, setX] = useState()`.
    fn is_setter(&self, name: &str) -> bool {
        noise::is_js(self.cx.scope.lang)
            && self.cx.calls.contains_key("useState")
            && name
                .strip_prefix("set")
                .is_some_and(|r| r.starts_with(|c: char| c.is_uppercase()))
    }

    /// What a precise indexer said about this call, when it said something.
    fn precise(&self, callee: Callee, caller: &str, name: &str, line: u32) -> Callee {
        if self.cx.precise.is_empty() {
            return callee;
        }
        let Some(from) = self.cx.scope.caller(Some(caller)) else {
            return callee;
        };
        let from = self.cx.scope.symbol_id(from);
        let edges = self.cx.precise.iter().filter(|e| e.from_symbol == from);
        if let Callee::Symbol { id, file, .. } = &callee {
            if *file == self.cx.scope.id {
                return callee;
            }
            if edges.clone().any(|e| e.to_symbol == Some(*id)) {
                let Callee::Symbol {
                    id,
                    file,
                    name,
                    kind,
                    ..
                } = callee
                else {
                    unreachable!()
                };
                return Callee::Symbol {
                    id,
                    file,
                    name,
                    kind,
                    confidence: Confidence::Exact,
                };
            }
        }
        for e in edges.filter(|e| e.line == line) {
            let to = e.to_symbol.and_then(|t| {
                self.t
                    .eng
                    .index
                    .read(|c| iso_index::symbol_by_id(c, t))
                    .ok()
                    .flatten()
            });
            if let Some(s) = to.filter(|s| s.name == name) {
                return Callee::Symbol {
                    id: s.id,
                    file: s.file_id,
                    name: s.qualified_name,
                    kind: s.kind,
                    confidence: Confidence::Exact,
                };
            }
        }
        callee
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_labels() {
        assert_eq!(split_label("foo"), ("foo", None));
        assert_eq!(split_label("new Foo"), ("Foo", None));
        assert_eq!(split_label("a.b().c"), ("c", Some("a.b()")));
        assert_eq!(split_label("a?.b"), ("b", Some("a")));
        assert_eq!(split_label("a::b::f"), ("f", Some("a::b::")));
        assert_eq!(split_label("a::f::<T>"), ("f", Some("a::")));
    }

    #[test]
    fn knows_test_files() {
        assert!(is_test_path("src/a.test.ts"));
        assert!(is_test_path("crates/x/tests/y.rs"));
        assert!(is_test_path("pkg/test_a.py"));
        assert!(!is_test_path("src/latest.ts"));
        assert!(is_test("src/a.rs", "tests.b"));
    }
}
