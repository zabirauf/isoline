//! Call paths between two places.
//!
//! A breadth-first search from both ends over the edge table finds where the two places meet.
//! Between two folders the shortest way is nearly always a helper that both of them call, so
//! shortness alone does not decide:
//!
//! - the first rounds do not pass through, or end at, a helper everybody calls
//!   (`rank::helper`); paths that need one come after the others;
//! - a search goes on a little past its first meeting and takes the meeting that says the most:
//!   few calls, and in a folder an end with something to it;
//! - a path out of a folder starts where the folder is entered, not at its last function before
//!   the target;
//! - every path has its own start, end and functions in between.
//!
//! When nothing is found, the trail says how far both ends got and where it can go on unseen.

use std::collections::{HashMap, HashSet, hash_map::Entry};
use std::rc::Rc;

use anyhow::{Result, anyhow, bail};
use iso_core::ipc::{CallPath, PathSearch, PathStep, Trail, TrailCall, TrailLead, TrailStop};
use iso_core::{Confidence, FileId, SymbolId};
use iso_index::rusqlite::Connection;

use crate::Engine;
use crate::story::rank;
use crate::story::{FileCx, is_test, is_test_path};

/// Functions one search may follow, and functions whose calls one request may read from the
/// index: later searches of a request mostly walk what the first ones read.
const MAX_FOLLOWED: usize = 5_000;
const MAX_READ: usize = 6_000;
/// Functions of a folder that a search starts from. A larger folder is only searched for.
const MAX_ENDS: usize = 2_000;
const MAX_CALLS: usize = 25;
/// Other paths may be this much longer than the shortest one.
const DETOUR: usize = 3;
/// Rounds a search goes on after its first meeting, for a path that says more.
const DEEPER: usize = 2;
/// Functions a search follows after its first meeting.
const MAX_DEEPER: usize = 800;
/// Meetings one search weighs.
const MAX_MEETS: usize = 400;
/// From here on a function is a helper everybody calls (`rank::helper`).
const HELPER: f32 = 0.4;
/// Callers a path is led back through, to where its folder is entered.
const LEAD_IN: usize = 3;
/// Functions reached from each end when no path was found.
const TRAIL_REACH: usize = 2_000;
/// Reached functions whose unknown calls are read, and stops shown.
const TRAIL_READ: usize = 48;
const TRAIL_STOPS: usize = 8;
const TRAIL_LEADS: usize = 5;
const TRAIL_ROOTS: usize = 6;

#[derive(Clone, Copy)]
struct Link {
    to: SymbolId,
    line: u32,
    confidence: Confidence,
    /// In the place the search starts from, or the one it looks for.
    in_from: bool,
    in_to: bool,
}

/// Functions in calling order, each with the call that leads to it.
type Chain = Vec<(SymbolId, Option<Link>)>;
/// Functions one end reaches, each with the number of calls to it.
type Reached = Vec<(SymbolId, u32)>;

struct Graph<'a> {
    conn: &'a Connection,
    /// Callees and callers already read.
    next: HashMap<SymbolId, Rc<[Link]>>,
    prev: HashMap<SymbolId, Rc<[Link]>>,
    /// The length of every function on the way.
    lines: HashMap<SymbolId, u32>,
    weigher: rank::Weigher<'a>,
    helpers: HashMap<SymbolId, f32>,
    tests: bool,
    from: Place,
    to: Place,
    /// Functions reached, the ends included.
    visited: HashSet<SymbolId>,
    truncated: bool,
    /// A search left a helper out, so one that lets them in can find more.
    left_out: bool,
    /// Functions whose callees or callers were read from the index.
    read: usize,
}

/// One side of the search: how each function was reached.
struct Side {
    seen: HashMap<SymbolId, Option<(SymbolId, Link)>>,
    frontier: Vec<SymbolId>,
}

impl Side {
    fn new(ends: &[SymbolId], spent: Option<&HashSet<SymbolId>>) -> Side {
        let ends = ends
            .iter()
            .filter(|e| !spent.is_some_and(|s| s.contains(e)));
        Side {
            seen: ends.clone().map(|&e| (e, None)).collect(),
            frontier: ends.copied().collect(),
        }
    }
}

/// What a search found so far must not repeat.
#[derive(Default)]
struct Used {
    /// Functions between the ends of a path.
    functions: HashSet<SymbolId>,
    /// Direct calls between the ends.
    calls: HashSet<(SymbolId, SymbolId)>,
    /// Where paths began and ended, when the place has more than one function.
    starts: HashSet<SymbolId>,
    ends: HashSet<SymbolId>,
    /// Nothing new starts anywhere else: a start may be used again, for another end.
    any_start: bool,
}

impl Used {
    fn starts(&self) -> Option<&HashSet<SymbolId>> {
        (!self.any_start).then_some(&self.starts)
    }
}

impl Graph<'_> {
    fn links(&mut self, of: SymbolId, forward: bool) -> Result<Rc<[Link]>> {
        let memo = if forward {
            &mut self.next
        } else {
            &mut self.prev
        };
        if let Entry::Vacant(slot) = memo.entry(of) {
            self.read += 1;
            let sql = if forward {
                "SELECT e.to_symbol, e.line, e.confidence, f.path, s.qualified_name,
                        s.end_line - s.start_line + 1
                 FROM edges e JOIN symbols s ON s.id = e.to_symbol JOIN files f ON f.id = s.file_id
                 WHERE e.from_symbol = ?1 AND e.kind IN ('call', 'command')
                 ORDER BY e.line, e.to_symbol"
            } else {
                "SELECT e.from_symbol, e.line, e.confidence, f.path, s.qualified_name,
                        s.end_line - s.start_line + 1
                 FROM edges e JOIN symbols s ON s.id = e.from_symbol JOIN files f ON f.id = s.file_id
                 WHERE e.to_symbol = ?1 AND e.kind IN ('call', 'command')
                 ORDER BY f.path, e.line, e.from_symbol"
            };
            let mut st = self.conn.prepare_cached(sql)?;
            let tests = self.tests;
            let mut v = Vec::new();
            let mut rows = st.query([of.as_i64()])?;
            while let Some(r) = rows.next()? {
                let (path, name) = (r.get_ref(3)?.as_str()?, r.get_ref(4)?.as_str()?);
                if !tests && is_test(path, name) {
                    continue;
                }
                let to = SymbolId::from_i64(r.get(0)?);
                v.push(Link {
                    in_from: self.from.has(to, path),
                    in_to: self.to.has(to, path),
                    to,
                    line: r.get(1)?,
                    confidence: Confidence::parse(r.get_ref(2)?.as_str()?),
                });
                if let Entry::Vacant(e) = self.lines.entry(to) {
                    e.insert(r.get(5)?);
                }
            }
            slot.insert(v.into());
        }
        Ok(Rc::clone(&memo[&of]))
    }

    /// Functions outside tests that call `of`.
    fn callers(&mut self, of: SymbolId) -> Result<u32> {
        self.weigher.callers(of)
    }

    /// Functions `of` calls.
    fn calls(&mut self, of: SymbolId) -> Result<u32> {
        let mut to: Vec<SymbolId> = self.links(of, true)?.iter().map(|l| l.to).collect();
        to.sort_unstable();
        to.dedup();
        Ok(to.len() as u32)
    }

    fn lines(&self, of: SymbolId) -> u32 {
        self.lines.get(&of).copied().unwrap_or(1)
    }

    /// How much `of` is a helper everybody calls, 0 to 1.
    fn helper(&mut self, of: SymbolId) -> Result<f32> {
        if let Some(&h) = self.helpers.get(&of) {
            return Ok(h);
        }
        // A function with enough to it is no helper whoever calls it, so its callers are not
        // counted: that is the slower read.
        let (lines, calls) = (self.lines(of), self.calls(of)?);
        let h = if rank::helper(u32::MAX, lines, calls) < HELPER {
            0.0
        } else {
            rank::helper(self.callers(of)?, lines, calls)
        };
        self.helpers.insert(of, h);
        Ok(h)
    }

    /// How much a path says. A call costs 1. A helper on the way costs up to 4. When the
    /// target is a folder or a file, the function the path ends at counts for what there is to
    /// it, up to 4: two more calls are worth it to end at something that does work.
    fn worth(&mut self, chain: &Chain) -> Result<f32> {
        let mut s = -((chain.len() - 1) as f32);
        for &(f, _) in &chain[1..chain.len() - 1] {
            s -= 4.0 * self.helper(f)?;
        }
        if self.to.many() {
            let end = chain[chain.len() - 1].0;
            let substance = rank::substance(self.lines(end), self.calls(end)?);
            s += 0.4 * substance.min(10.0) - 4.0 * self.helper(end)?;
        }
        Ok(s)
    }

    /// The path between the two places that says the most, at most `max` calls long, that
    /// avoids what is used. With `plain`, helpers everybody calls are not passed through, and
    /// are not where a path into a folder ends.
    fn best(&mut self, used: &Used, max: usize, plain: bool) -> Result<Option<Chain>> {
        let mut a = Side::new(&self.from.symbols, used.starts());
        let mut b = Side::new(&self.to.symbols, Some(&used.ends));
        let met = self.search(&mut a, &mut b, used, max, plain);
        self.visited.extend(a.seen.keys().chain(b.seen.keys()));
        let mut best: Option<(f32, Chain)> = None;
        for m in met? {
            let chain = join(&a, &b, m);
            let worth = self.worth(&chain)?;
            if best.as_ref().is_none_or(|b| worth > b.0) {
                best = Some((worth, chain));
            }
        }
        Ok(best.map(|b| b.1))
    }

    /// The functions where the two sides met, in the order they were found.
    fn search(
        &mut self,
        a: &mut Side,
        b: &mut Side,
        used: &Used,
        max: usize,
        plain: bool,
    ) -> Result<Vec<SymbolId>> {
        // A place too large to list is not searched from, unless both are.
        let from_only = self.to.folder.is_some();
        let to_only = self.from.folder.is_some() && !from_only;
        let mut met = Vec::new();
        let mut followed = 0;
        let mut budget = MAX_FOLLOWED;
        let mut rounds = max;
        let mut round = 0;
        'rounds: while round < rounds {
            if (a.frontier.is_empty() && !to_only) || (b.frontier.is_empty() && !from_only) {
                break;
            }
            let forward = from_only || (!to_only && a.frontier.len() <= b.frontier.len());
            let (this, other) = if forward {
                (&mut *a, &*b)
            } else {
                (&mut *b, &*a)
            };
            let mut next = Vec::new();
            for at in std::mem::take(&mut this.frontier) {
                // A function between the ends, or an end that the reader did not name.
                let judged = this.seen[&at].is_some() || (!forward && self.to.many());
                if plain && judged && self.helper(at)? >= HELPER {
                    self.left_out = true;
                    continue;
                }
                let known = if forward { &self.next } else { &self.prev };
                if self.read >= MAX_READ && !known.contains_key(&at) {
                    self.truncated |= met.is_empty();
                    continue;
                }
                followed += 1;
                if followed > budget {
                    // Before anything was met, there can still be a path past the limit.
                    self.truncated |= met.is_empty();
                    break 'rounds;
                }
                for l in self.links(at, forward)?.iter() {
                    let call = if forward { (at, l.to) } else { (l.to, at) };
                    if this.seen.contains_key(&l.to)
                        || used.calls.contains(&call)
                        || used.functions.contains(&l.to)
                    {
                        continue;
                    }
                    let (there, spent) = if forward {
                        (l.in_to, Some(&used.ends))
                    } else {
                        (l.in_from, used.starts())
                    };
                    let across = other.seen.get(&l.to);
                    if across.is_none() && !there {
                        this.seen.insert(l.to, Some((at, *l)));
                        next.push(l.to);
                        continue;
                    }
                    if there && spent.is_some_and(|s| s.contains(&l.to)) {
                        continue;
                    }
                    // The other side's end, or a function on its way there.
                    let between = across.is_some_and(|x| x.is_some());
                    let end = forward && !between && self.to.many();
                    if plain && (between || end) && self.helper(l.to)? >= HELPER {
                        self.left_out = true;
                        continue;
                    }
                    this.seen.insert(l.to, Some((at, *l)));
                    if met.is_empty() {
                        rounds = rounds.min(round + 1 + DEEPER);
                        budget = budget.min(followed + MAX_DEEPER);
                    }
                    met.push(l.to);
                    if met.len() >= MAX_MEETS {
                        break 'rounds;
                    }
                }
            }
            this.frontier = next;
            round += 1;
        }
        Ok(met)
    }

    /// Leads a path out of a folder or a file back to where that place is entered: a function
    /// that nothing else in it calls.
    fn lead_in(&mut self, chain: &mut Chain, used: &Used) -> Result<()> {
        if !self.from.many() {
            return Ok(());
        }
        for _ in 0..LEAD_IN {
            let start = chain[0].0;
            let inside = |l: &&Link| l.in_from && l.to != start;
            let callers: Vec<Link> = self
                .links(start, false)?
                .iter()
                .filter(inside)
                .copied()
                .collect();
            let mut best: Option<((bool, u32), Link)> = None;
            for l in callers.into_iter().take(24) {
                if chain.iter().any(|c| c.0 == l.to) || used.functions.contains(&l.to) {
                    continue;
                }
                let above = self.links(l.to, false)?;
                let entry = !above.iter().any(|c| c.in_from && c.to != l.to);
                let key = (entry, self.lines(l.to));
                if best.as_ref().is_none_or(|b| key > b.0) {
                    best = Some((key, l));
                }
            }
            let Some((_, l)) = best else {
                break;
            };
            chain[0].1 = Some(Link { to: start, ..l });
            chain.insert(0, (l.to, None));
        }
        Ok(())
    }

    /// Everything one end reaches, nearest first, with the number of calls to it. The second
    /// list holds the functions where the way ends: nothing known calls them (going back).
    fn spread(&mut self, forward: bool) -> Result<(Reached, Vec<SymbolId>)> {
        let place = if forward { &self.from } else { &self.to };
        if place.folder.is_some() {
            return Ok((Vec::new(), Vec::new()));
        }
        let mut seen: HashSet<SymbolId> = place.symbols.iter().copied().collect();
        let mut out: Vec<(SymbolId, u32)> = place.symbols.iter().map(|&s| (s, 0)).collect();
        let mut ends = Vec::new();
        let mut i = 0;
        while i < out.len() && out.len() < TRAIL_REACH {
            let (at, depth) = out[i];
            i += 1;
            let links = self.links(at, forward)?;
            if links.is_empty() {
                ends.push(at);
            }
            for l in links.iter() {
                if seen.insert(l.to) {
                    out.push((l.to, depth + 1));
                }
            }
        }
        Ok((out, ends))
    }
}

/// The path through `middle`, which both sides reached. Each step has the call that leads to it.
fn join(a: &Side, b: &Side, middle: SymbolId) -> Chain {
    let mut path = Vec::new();
    let mut at = middle;
    while let Some(Some((prev, l))) = a.seen.get(&at) {
        path.push((at, Some(*l)));
        at = *prev;
    }
    path.push((at, None));
    path.reverse();
    let mut at = middle;
    while let Some(Some((next, l))) = b.seen.get(&at) {
        path.push((*next, Some(*l)));
        at = *next;
    }
    path
}

/// One end of a search: the functions a place stands for.
#[derive(Default)]
struct Place {
    symbols: Vec<SymbolId>,
    set: HashSet<SymbolId>,
    test: bool,
    /// The path of a folder with more functions than `symbols` holds.
    folder: Option<String>,
    /// The reader named one function or one class.
    named: bool,
    lines: Vec<(SymbolId, u32)>,
}

impl Place {
    fn has(&self, id: SymbolId, path: &str) -> bool {
        self.set.contains(&id)
            || self.folder.as_deref().is_some_and(|f| {
                f.is_empty() || path.strip_prefix(f).is_some_and(|r| r.starts_with('/'))
            })
    }

    /// A folder or a file: any of its functions can be where a path starts or ends.
    fn many(&self) -> bool {
        !self.named && (self.folder.is_some() || self.symbols.len() > 1)
    }
}

/// The functions a place stands for: one function, a class with its methods, or everything in a
/// file or folder.
fn place(c: &Connection, place: &str) -> Result<Place> {
    let (path, name) = match place.split_once('#') {
        Some((p, n)) => (p, Some(n)),
        None => (place, None),
    };
    let path = path.trim_end_matches('/');
    let mut out = Place {
        test: is_test_path(path),
        named: name.is_some(),
        ..Place::default()
    };
    if let Some(name) = name {
        out.test |= is_test(path, name);
        let file = iso_index::file_by_path(c, path)?.ok_or_else(|| anyhow!("no file {path}"))?;
        for s in iso_index::symbols_for_file(c, file.id)? {
            let inside = s
                .qualified_name
                .strip_prefix(name)
                .is_some_and(|r| r.is_empty() || r.starts_with('.'));
            if inside {
                out.lines
                    .push((s.id, s.end_line.saturating_sub(s.start_line) + 1));
            }
        }
        if out.lines.is_empty() {
            bail!("no symbol {name} in {path}");
        }
    } else {
        // A file, or the range of paths that start with `folder/`.
        let (low, high) = match iso_index::file_by_path(c, path)? {
            Some(_) => (path.to_string(), format!("{path}\u{1}")),
            None if path.is_empty() => (String::new(), "\u{10ffff}".to_string()),
            None => (format!("{path}/"), format!("{path}0")),
        };
        let mut st = c.prepare_cached(
            "SELECT s.id, f.path, s.qualified_name, s.end_line - s.start_line + 1
             FROM files f CROSS JOIN symbols s ON s.file_id = f.id
             WHERE f.path >= ?1 AND f.path < ?2 AND s.kind IN ('function', 'method', 'class', 'constant')
             ORDER BY f.path, s.start_line",
        )?;
        let mut rows = st.query([&low, &high])?;
        while let Some(r) = rows.next()? {
            if !out.test && is_test(r.get_ref(1)?.as_str()?, r.get_ref(2)?.as_str()?) {
                continue;
            }
            if out.lines.len() >= MAX_ENDS {
                out.folder = Some(path.to_string());
                break;
            }
            out.lines.push((SymbolId::from_i64(r.get(0)?), r.get(3)?));
        }
        if out.lines.is_empty() {
            let mut st = c.prepare_cached("SELECT 1 FROM files WHERE path >= ?1 AND path < ?2")?;
            if !st.exists([&low, &high])? {
                bail!("nothing at {path}");
            }
        }
    }
    out.symbols = out.lines.iter().map(|l| l.0).collect();
    out.set = out.symbols.iter().copied().collect();
    Ok(out)
}

/// What a search without a result knows, before it is put in words.
struct Loose {
    /// The start is one function: what it reaches first is read first.
    near: bool,
    forward: Reached,
    backward: Reached,
    roots: Vec<SymbolId>,
    /// The file and the name of each of them.
    names: HashMap<SymbolId, (FileId, String)>,
    lines: HashMap<SymbolId, u32>,
}

/// A reached function where a trail can go on unseen.
struct Stop {
    id: SymbolId,
    /// A function on the target's side that it names, and the line.
    lead: Option<(SymbolId, u32)>,
    unknown: Vec<TrailCall>,
    /// Unknown calls it waits for or returns.
    handed: u32,
}

/// A path as found: each function, the call that leads to it, and how many call it.
type Found = Vec<(SymbolId, Option<Link>, u32)>;

impl Engine {
    /// Call paths between two places, the most telling first. Each place is `path` (file or
    /// folder) or `path#qualified_name`. Every path has its own functions between the ends;
    /// between folders and files, its own start and end too.
    pub fn find_paths(&self, from: &str, to: &str, limit: usize) -> Result<PathSearch> {
        let (found, visited, truncated, loose) = self.index.read(|c| {
            let (mut a, mut b) = (place(c, from)?, place(c, to)?);
            // One place can be inside the other: what both hold stays with the smaller one, so
            // a folder and a function in it asks who in the folder reaches the function.
            let (small, large) = if b.symbols.len() < a.symbols.len() {
                (&b, &mut a)
            } else {
                (&a, &mut b)
            };
            large.symbols.retain(|s| !small.set.contains(s));
            large.set = large.symbols.iter().copied().collect();
            let truncated = a.folder.is_some() && b.folder.is_some();
            let mut g = Graph {
                conn: c,
                next: HashMap::new(),
                prev: HashMap::new(),
                lines: HashMap::new(),
                weigher: rank::Weigher::new(c),
                helpers: HashMap::new(),
                tests: a.test || b.test,
                visited: HashSet::new(),
                truncated,
                left_out: false,
                read: 0,
                from: a,
                to: b,
            };
            for p in [&mut g.from, &mut g.to] {
                g.lines.extend(std::mem::take(&mut p.lines));
            }
            let mut used = Used::default();
            let mut found: Vec<Chain> = Vec::new();
            let mut shortest: Option<usize> = None;
            // First without the helpers everybody calls, then with them.
            for plain in [true, false] {
                while found.len() < limit {
                    let max = shortest.map_or(MAX_CALLS, |n| (n + DETOUR).min(MAX_CALLS));
                    let mut path = g.best(&used, max, plain)?;
                    if path.is_none() && !used.starts.is_empty() {
                        used.any_start = true;
                        path = g.best(&used, max, plain)?;
                        used.any_start = false;
                    }
                    let Some(mut path) = path else {
                        break;
                    };
                    let (start, end) = (path[0].0, path[path.len() - 1].0);
                    shortest = Some(shortest.map_or(path.len() - 1, |n| n.min(path.len() - 1)));
                    if path.len() == 2 {
                        used.calls.insert((start, end));
                    }
                    let between = path[1..path.len() - 1].iter().map(|s| s.0);
                    used.functions.extend(between);
                    if g.from.many() {
                        used.starts.insert(start);
                    }
                    if g.to.many() {
                        used.ends.insert(end);
                    }
                    g.lead_in(&mut path, &used)?;
                    found.push(path);
                }
                if !g.left_out {
                    break;
                }
            }
            let mut out: Vec<Found> = Vec::with_capacity(found.len());
            for p in found {
                let mut steps = Vec::with_capacity(p.len());
                for (id, link) in p {
                    steps.push((id, link, g.callers(id)?));
                }
                out.push(steps);
            }
            let loose = if out.is_empty() {
                let (forward, _) = g.spread(true)?;
                let (backward, roots) = g.spread(false)?;
                let mut names = HashMap::new();
                let mut st =
                    c.prepare_cached("SELECT file_id, qualified_name FROM symbols WHERE id = ?1")?;
                for (id, _) in forward.iter().chain(&backward) {
                    let found = st.query_row([id.as_i64()], |r| {
                        Ok((FileId::from_i64(r.get(0)?), r.get::<_, String>(1)?))
                    });
                    if let Ok(found) = found {
                        names.insert(*id, found);
                    }
                }
                Some(Loose {
                    near: !g.from.many(),
                    forward,
                    backward,
                    roots,
                    names,
                    lines: std::mem::take(&mut g.lines),
                })
            } else {
                None
            };
            Ok((out, g.visited.len() as u32, g.truncated, loose))
        })?;
        let mut paths = Vec::with_capacity(found.len());
        let mut files = HashMap::new();
        for p in found {
            let mut steps = Vec::with_capacity(p.len());
            for (id, link, callers) in p {
                let (target, open) = self
                    .describe(id, &mut files)
                    .ok_or_else(|| anyhow!("symbol {id} is gone"))?;
                let confidence = match link {
                    None => Confidence::Exact,
                    // Through an interface or a trait: which implementation runs is not known.
                    Some(l) if open && l.confidence != Confidence::Exact => Confidence::Inferred,
                    Some(l) => l.confidence,
                };
                steps.push(PathStep {
                    target,
                    call_line: link.map_or(0, |l| l.line),
                    confidence,
                    callers,
                });
            }
            paths.push(CallPath { steps });
        }
        Ok(PathSearch {
            paths,
            visited,
            truncated,
            trail: loose.map(|l| self.trail(l, &mut files)),
        })
    }

    /// Where a search without a result stopped. The likeliest place for a missing link is a
    /// reached function that names a function on the target's side (imports it and uses the
    /// name) without a call the index could follow: an alias, a table of handlers, a callback.
    /// After those come the longest reached functions that have calls to unknown targets.
    fn trail(&self, l: Loose, files: &mut HashMap<FileId, Option<FileCx>>) -> Trail {
        let depth: HashMap<SymbolId, u32> = l.forward.iter().copied().collect();
        // Functions that reach the target, by file.
        let mut back: HashMap<FileId, Vec<(SymbolId, &str)>> = HashMap::new();
        for (id, _) in &l.backward {
            if let Some((file, name)) = l.names.get(id) {
                back.entry(*file).or_default().push((*id, name));
            }
        }
        // Reached functions by file, files in the order they were reached.
        let mut order: Vec<FileId> = Vec::new();
        let mut ahead: HashMap<FileId, Vec<(SymbolId, &str)>> = HashMap::new();
        for (id, _) in &l.forward {
            if let Some((file, name)) = l.names.get(id) {
                let v = ahead.entry(*file).or_default();
                if v.is_empty() {
                    order.push(*file);
                }
                v.push((*id, name));
            }
        }
        let mut leads: Vec<(SymbolId, SymbolId, u32)> = Vec::new();
        if !back.is_empty() {
            for file in order.iter().take(400) {
                if leads.len() >= TRAIL_LEADS {
                    break;
                }
                // Names this file has for functions on the target's side: its own, and imports.
                let mut named: Vec<(String, SymbolId)> = Vec::new();
                for (id, name) in back.get(file).into_iter().flatten() {
                    named.push((name.to_string(), *id));
                }
                let imports = self.index.read(|c| iso_index::imports_for_file(c, *file));
                for imp in imports.unwrap_or_default() {
                    let Some(there) = imp.resolved.and_then(|f| back.get(&f)) else {
                        continue;
                    };
                    for n in imp.names.iter().filter(|n| !n.type_only && !imp.type_only) {
                        if let Some((id, _)) = there.iter().find(|(_, name)| *name == n.name) {
                            named.push((n.local().to_string(), *id));
                        }
                    }
                }
                if named.is_empty() {
                    continue;
                }
                let row = self.index.read(|c| iso_index::file_by_id(c, *file));
                let Some(facts) = row.ok().flatten().and_then(|r| self.facts_for(&r).ok()) else {
                    continue;
                };
                for r in facts.refs.iter().filter(|r| !r.type_position) {
                    let Some(lead) = named.iter().find(|(n, _)| *n == r.name).map(|x| x.1) else {
                        continue;
                    };
                    // The reached function the name is used in, or the one around it.
                    let within = r.from.as_deref().unwrap_or("");
                    let stop = ahead[file]
                        .iter()
                        .filter(|(_, name)| {
                            within
                                .strip_prefix(name)
                                .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
                        })
                        .max_by_key(|(_, name)| name.len());
                    if let Some(&(stop, _)) = stop
                        && stop != lead
                        && !leads.iter().any(|x| x.0 == stop)
                    {
                        leads.push((stop, lead, r.line));
                    }
                }
            }
        }
        leads.truncate(TRAIL_LEADS);
        // Which reached functions to read for unknown calls. From one function: the nearest.
        // From a folder all of its functions are as near, so the longest ones that the search
        // reached outside it: a program hands over in its long functions.
        let outside = l.forward.iter().any(|f| f.1 > 0);
        let mut long: Vec<SymbolId> = l
            .forward
            .iter()
            .filter(|f| l.near || f.1 > 0 || !outside)
            .map(|f| f.0)
            .collect();
        long.retain(|id| !leads.iter().any(|x| x.0 == *id) && l.names.contains_key(id));
        if !l.near {
            long.sort_by_key(|id| std::cmp::Reverse(l.lines.get(id).copied().unwrap_or(0)));
        }
        long.truncate(TRAIL_READ);
        let read: Vec<SymbolId> = leads.iter().map(|x| x.0).chain(long).collect();
        let keys: Vec<(FileId, String)> = read.iter().map(|id| l.names[id].clone()).collect();
        let lost = self.lost_calls(&keys);
        let mut stops: Vec<Stop> = Vec::new();
        for (i, (id, mut lost)) in read.iter().zip(lost).enumerate() {
            let lead = leads.get(i).map(|x| (x.1, x.2));
            if lead.is_none() && lost.is_empty() {
                continue;
            }
            lost.sort_by_key(|c| (!c.hands_over, c.line));
            lost.dedup_by(|a, b| a.line == b.line && a.label == b.label);
            let handed = lost.iter().filter(|c| c.hands_over).count() as u32;
            let calls = lost.into_iter().take(5);
            let calls = calls.map(|c| TrailCall {
                label: c.label,
                line: c.line,
            });
            stops.push(Stop {
                id: *id,
                lead,
                unknown: calls.collect(),
                handed,
            });
        }
        // Leads first, as found. Then functions that wait for an unknown call or return what
        // it gives, nearest first.
        let rest = leads.len().min(stops.len());
        stops[rest..].sort_by_key(|s| {
            (
                s.handed == 0,
                depth.get(&s.id).copied().unwrap_or(0),
                std::cmp::Reverse(s.handed),
            )
        });
        stops.truncate(TRAIL_STOPS);
        let mut target = |id: SymbolId| self.describe(id, files).map(|t| t.0);
        let stops = stops
            .into_iter()
            .filter_map(|s| {
                Some(TrailStop {
                    target: target(s.id)?,
                    calls: depth.get(&s.id).copied().unwrap_or(0),
                    unknown: s.unknown,
                    lead: s.lead.and_then(|(to, line)| {
                        Some(TrailLead {
                            target: target(to)?,
                            line,
                        })
                    }),
                })
            })
            .collect();
        let roots = l.roots.iter().take(TRAIL_ROOTS);
        Trail {
            forward: l.forward.len() as u32,
            forward_calls: l.forward.iter().map(|f| f.1).max().unwrap_or(0),
            backward: l.backward.len() as u32,
            stops,
            roots: roots.filter_map(|&id| target(id)).collect(),
        }
    }
}
