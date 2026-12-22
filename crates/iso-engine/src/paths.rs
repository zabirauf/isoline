//! Call paths between two places: a breadth-first search from both ends over the edge table.

use std::collections::{HashMap, HashSet, hash_map::Entry};

use anyhow::{Result, anyhow, bail};
use iso_core::ipc::{CallPath, PathSearch, PathStep};
use iso_core::{Confidence, SymbolId};
use iso_index::rusqlite::Connection;

use crate::Engine;
use crate::story::{is_test, is_test_path};

/// Functions one request may follow.
const MAX_FOLLOWED: usize = 5_000;
/// Functions of a folder that a search starts from. A larger folder is only searched for.
const MAX_ENDS: usize = 2_000;
const MAX_CALLS: usize = 25;
/// Other paths may be this much longer than the shortest one.
const DETOUR: usize = 3;

#[derive(Clone, Copy)]
struct Link {
    to: SymbolId,
    line: u32,
    confidence: Confidence,
    /// In the folder a search looks for, when that is too large to list.
    in_from: bool,
    in_to: bool,
}

/// Functions in calling order, each with the call that leads to it.
type Chain = Vec<(SymbolId, Option<Link>)>;

struct Graph<'a> {
    conn: &'a Connection,
    /// Callees and callers already read.
    next: HashMap<SymbolId, Vec<Link>>,
    prev: HashMap<SymbolId, Vec<Link>>,
    tests: bool,
    from: Ends,
    to: Ends,
    /// Functions reached, the ends included.
    visited: HashSet<SymbolId>,
    /// Functions whose calls or callers were followed.
    followed: usize,
    truncated: bool,
}

/// One side of the search: how each function was reached.
struct Side {
    seen: HashMap<SymbolId, Option<(SymbolId, Link)>>,
    frontier: Vec<SymbolId>,
}

impl Side {
    fn new(ends: &[SymbolId]) -> Side {
        Side {
            seen: ends.iter().map(|&e| (e, None)).collect(),
            frontier: ends.to_vec(),
        }
    }
}

/// What a search found so far must not repeat.
#[derive(Default)]
struct Used {
    functions: HashSet<SymbolId>,
    /// Direct calls between the ends.
    calls: HashSet<(SymbolId, SymbolId)>,
}

impl Graph<'_> {
    fn links(&mut self, of: SymbolId, forward: bool) -> Result<&[Link]> {
        let memo = if forward {
            &mut self.next
        } else {
            &mut self.prev
        };
        if let Entry::Vacant(slot) = memo.entry(of) {
            let sql = if forward {
                "SELECT e.to_symbol, e.line, e.confidence, f.path, s.qualified_name
                 FROM edges e JOIN symbols s ON s.id = e.to_symbol JOIN files f ON f.id = s.file_id
                 WHERE e.from_symbol = ?1 AND e.kind = 'call' ORDER BY e.line, e.to_symbol"
            } else {
                "SELECT e.from_symbol, e.line, e.confidence, f.path, s.qualified_name
                 FROM edges e JOIN symbols s ON s.id = e.from_symbol JOIN files f ON f.id = s.file_id
                 WHERE e.to_symbol = ?1 AND e.kind = 'call' ORDER BY f.path, e.line, e.from_symbol"
            };
            let mut st = self.conn.prepare_cached(sql)?;
            let tests = self.tests;
            let mut v = Vec::new();
            let mut rows = st.query([of.as_i64()])?;
            while let Some(r) = rows.next()? {
                if !tests && is_test(r.get_ref(3)?.as_str()?, r.get_ref(4)?.as_str()?) {
                    continue;
                }
                let path = r.get_ref(3)?.as_str()?;
                v.push(Link {
                    in_from: self.from.holds(path),
                    in_to: self.to.holds(path),
                    to: SymbolId::from_i64(r.get(0)?),
                    line: r.get(1)?,
                    confidence: Confidence::parse(r.get_ref(2)?.as_str()?),
                });
            }
            slot.insert(v);
        }
        Ok(&memo[&of])
    }

    /// The shortest path between the two places, at most `max` calls long, that avoids what is
    /// used.
    fn shortest(&mut self, used: &Used, max: usize) -> Result<Option<Chain>> {
        let (mut a, mut b) = (Side::new(&self.from.symbols), Side::new(&self.to.symbols));
        let found = self.search(&mut a, &mut b, used, max);
        self.visited.extend(a.seen.keys().chain(b.seen.keys()));
        found
    }

    fn search(
        &mut self,
        a: &mut Side,
        b: &mut Side,
        used: &Used,
        max: usize,
    ) -> Result<Option<Chain>> {
        // A place too large to list is not searched from, unless both are.
        let from_only = self.to.folder.is_some();
        let to_only = self.from.folder.is_some() && !from_only;
        for _ in 0..max {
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
                self.followed += 1;
                if self.followed > MAX_FOLLOWED {
                    self.truncated = true;
                    return Ok(None);
                }
                for l in self.links(at, forward)? {
                    let call = if forward { (at, l.to) } else { (l.to, at) };
                    if this.seen.contains_key(&l.to) || used.calls.contains(&call) {
                        continue;
                    }
                    let there = if forward { l.in_to } else { l.in_from };
                    let meets = there || other.seen.contains_key(&l.to);
                    if used.functions.contains(&l.to) {
                        continue;
                    }
                    this.seen.insert(l.to, Some((at, *l)));
                    if meets {
                        return Ok(Some(join(a, b, l.to)));
                    }
                    next.push(l.to);
                }
            }
            this.frontier = next;
        }
        Ok(None)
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

#[derive(Default)]
struct Ends {
    symbols: Vec<SymbolId>,
    test: bool,
    /// The path of a folder with more functions than `symbols` holds.
    folder: Option<String>,
}

impl Ends {
    fn holds(&self, path: &str) -> bool {
        self.folder.as_deref().is_some_and(|f| {
            f.is_empty() || path.strip_prefix(f).is_some_and(|r| r.starts_with('/'))
        })
    }
}

/// The functions a place stands for: one function, a class with its methods, or everything in a
/// file or folder.
fn ends(c: &Connection, place: &str) -> Result<Ends> {
    let (path, name) = match place.split_once('#') {
        Some((p, n)) => (p, Some(n)),
        None => (place, None),
    };
    let path = path.trim_end_matches('/');
    let mut symbols = Vec::new();
    let mut test = is_test_path(path);
    if let Some(name) = name {
        test |= is_test(path, name);
        let file = iso_index::file_by_path(c, path)?.ok_or_else(|| anyhow!("no file {path}"))?;
        for s in iso_index::symbols_for_file(c, file.id)? {
            let inside = s
                .qualified_name
                .strip_prefix(name)
                .is_some_and(|r| r.is_empty() || r.starts_with('.'));
            if inside {
                symbols.push(s.id);
            }
        }
        if symbols.is_empty() {
            bail!("no symbol {name} in {path}");
        }
        return Ok(Ends {
            symbols,
            test,
            folder: None,
        });
    }
    // A file, or the range of paths that start with `folder/`.
    let (low, high) = match iso_index::file_by_path(c, path)? {
        Some(_) => (path.to_string(), format!("{path}\u{1}")),
        None if path.is_empty() => (String::new(), "\u{10ffff}".to_string()),
        None => (format!("{path}/"), format!("{path}0")),
    };
    let mut st = c.prepare_cached(
        "SELECT s.id, f.path, s.qualified_name FROM files f CROSS JOIN symbols s ON s.file_id = f.id
         WHERE f.path >= ?1 AND f.path < ?2 AND s.kind IN ('function', 'method', 'class', 'constant')
         ORDER BY f.path",
    )?;
    let mut rows = st.query([&low, &high])?;
    let mut folder = None;
    while let Some(r) = rows.next()? {
        if !test && is_test(r.get_ref(1)?.as_str()?, r.get_ref(2)?.as_str()?) {
            continue;
        }
        if symbols.len() >= MAX_ENDS {
            folder = Some(path.to_string());
            break;
        }
        symbols.push(SymbolId::from_i64(r.get(0)?));
    }
    if symbols.is_empty() {
        let mut st = c.prepare_cached("SELECT 1 FROM files WHERE path >= ?1 AND path < ?2")?;
        if !st.exists([&low, &high])? {
            bail!("nothing at {path}");
        }
    }
    Ok(Ends {
        symbols,
        test,
        folder,
    })
}

impl Engine {
    /// Call paths between two places, shortest first. Each place is `path` (file or folder) or
    /// `path#qualified_name`. Paths after the first go through other functions.
    pub fn find_paths(&self, from: &str, to: &str, limit: usize) -> Result<PathSearch> {
        let (found, visited, truncated) = self.index.read(|c| {
            let (mut a, mut b) = (ends(c, from)?, ends(c, to)?);
            // One place can be inside the other: what both hold stays with the smaller one, so
            // a folder and a function in it asks who in the folder reaches the function.
            let (small, large) = if b.symbols.len() < a.symbols.len() {
                (&b, &mut a)
            } else {
                (&a, &mut b)
            };
            let both: HashSet<SymbolId> = small.symbols.iter().copied().collect();
            large.symbols.retain(|s| !both.contains(s));
            let truncated = a.folder.is_some() && b.folder.is_some();
            let mut g = Graph {
                conn: c,
                next: HashMap::new(),
                prev: HashMap::new(),
                tests: a.test || b.test,
                from: a,
                to: b,
                visited: HashSet::new(),
                followed: 0,
                truncated,
            };
            let mut used = Used::default();
            let mut found: Vec<Chain> = Vec::new();
            while found.len() < limit {
                let max = found.first().map_or(MAX_CALLS, |p| p.len() - 1 + DETOUR);
                let Some(path) = g.shortest(&used, max)? else {
                    break;
                };
                if path.len() == 2 {
                    used.calls.insert((path[0].0, path[1].0));
                }
                if path.len() > 2 {
                    used.functions
                        .extend(path[1..path.len() - 1].iter().map(|s| s.0));
                }
                found.push(path);
            }
            Ok((found, g.visited.len() as u32, g.truncated))
        })?;
        let mut paths = Vec::with_capacity(found.len());
        let mut files = HashMap::new();
        for p in found {
            let mut steps = Vec::with_capacity(p.len());
            for (id, link) in p {
                let target = self
                    .describe(id, &mut files)
                    .ok_or_else(|| anyhow!("symbol {id} is gone"))?;
                steps.push(PathStep {
                    target,
                    call_line: link.map_or(0, |l| l.line),
                    confidence: link.map_or(Confidence::Exact, |l| l.confidence),
                });
            }
            paths.push(CallPath { steps });
        }
        Ok(PathSearch {
            paths,
            visited,
            truncated,
        })
    }
}
