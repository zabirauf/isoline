//! What matters among calls, paths and search hits, from what the index already holds: how much
//! a function reaches, how many others call it, and where its file sits.
//!
//! Nothing here is stored. A story asks for a few hundred functions at most, and every answer is
//! one or a few indexed lookups in the edge table.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use anyhow::Result;
use iso_core::SymbolId;
use iso_index::rusqlite::Connection;

use super::is_test_path;

/// Functions counted as reached before the count stops: past this, a callee simply reaches a lot.
pub(crate) const REACH_CAP: u32 = 120;
/// Calls followed from a callee to see what it reaches.
const REACH_HOPS: u32 = 4;
/// Call edges read to count the callers of one function.
pub(crate) const CALLER_ROWS: u32 = 100;
/// Up to this many callers say nothing about a function: from ten times as many, it is shared
/// by everybody.
pub(crate) const FEW_CALLERS: u32 = 6;

/// Reads reach and caller counts, each function once.
pub(crate) struct Weigher<'c> {
    conn: &'c Connection,
    callees: HashMap<SymbolId, Rc<[SymbolId]>>,
    callers: HashMap<SymbolId, u32>,
    reach: HashMap<SymbolId, u32>,
    /// Files, and whether they hold tests.
    tests: HashMap<i64, bool>,
}

impl<'c> Weigher<'c> {
    pub(crate) fn new(conn: &'c Connection) -> Weigher<'c> {
        Weigher {
            conn,
            callees: HashMap::new(),
            callers: HashMap::new(),
            reach: HashMap::new(),
            tests: HashMap::new(),
        }
    }

    /// The repo functions `of` calls.
    pub(crate) fn callees(&mut self, of: SymbolId) -> Result<Rc<[SymbolId]>> {
        if let Some(v) = self.callees.get(&of) {
            return Ok(Rc::clone(v));
        }
        let mut st = self.conn.prepare_cached(
            "SELECT DISTINCT to_symbol FROM edges
             WHERE from_symbol = ?1 AND kind IN ('call', 'command') AND to_symbol IS NOT NULL",
        )?;
        let v: Vec<SymbolId> = st
            .query_map([of.as_i64()], |r| r.get::<_, i64>(0))?
            .filter_map(|r| r.ok())
            .map(SymbolId::from_i64)
            .filter(|&s| s != of)
            .collect();
        let v: Rc<[SymbolId]> = v.into();
        self.callees.insert(of, Rc::clone(&v));
        Ok(v)
    }

    /// Functions `of` can run within a few calls, counted up to [`REACH_CAP`].
    pub(crate) fn reach(&mut self, of: SymbolId) -> Result<u32> {
        if let Some(&n) = self.reach.get(&of) {
            return Ok(n);
        }
        let mut seen: HashSet<SymbolId> = HashSet::from([of]);
        let mut level = vec![of];
        'hops: for _ in 0..REACH_HOPS {
            let mut next = Vec::new();
            for at in level {
                for &to in self.callees(at)?.iter() {
                    if seen.insert(to) {
                        next.push(to);
                        if seen.len() as u32 > REACH_CAP {
                            break 'hops;
                        }
                    }
                }
            }
            if next.is_empty() {
                break;
            }
            level = next;
        }
        let n = (seen.len() as u32 - 1).min(REACH_CAP);
        self.reach.insert(of, n);
        Ok(n)
    }

    /// Functions outside test files that call `of`, counted over its first [`CALLER_ROWS`]
    /// calls. A function with a few edges gets their number: that is read from the index
    /// alone, and for most functions it is all there is to know.
    pub(crate) fn callers(&mut self, of: SymbolId) -> Result<u32> {
        if let Some(&n) = self.callers.get(&of) {
            return Ok(n);
        }
        let mut st = self.conn.prepare_cached(
            "SELECT COUNT(*) FROM (SELECT 1 FROM edges WHERE to_symbol = ?1 LIMIT ?2)",
        )?;
        let few = FEW_CALLERS as i64 + 1;
        let mut n: u32 = st.query_row([of.as_i64(), few], |r| r.get(0))?;
        if n > FEW_CALLERS {
            let mut st = self.conn.prepare_cached(
                "SELECT DISTINCT from_symbol, from_file FROM edges
                 WHERE to_symbol = ?1 AND kind = 'call' LIMIT ?2",
            )?;
            let mut rows = st.query([of.as_i64(), CALLER_ROWS as i64])?;
            n = 0;
            while let Some(r) = rows.next()? {
                let (from, file): (i64, i64) = (r.get(0)?, r.get(1)?);
                let test = match self.tests.get(&file) {
                    Some(&t) => t,
                    None => {
                        let mut st = self
                            .conn
                            .prepare_cached("SELECT path FROM files WHERE id = ?1")?;
                        let path: Option<String> = st.query_row([file], |r| r.get(0)).ok();
                        let t = path.is_some_and(|p| is_test_path(&p));
                        self.tests.insert(file, t);
                        t
                    }
                };
                n += (!test && from != of.as_i64()) as u32;
            }
        }
        self.callers.insert(of, n);
        Ok(n)
    }
}

/// How much there is to a function, from its length and what it calls: about 1 for a two-line
/// leaf, 4 for a short function with two calls, 9 and more for one that runs a part of the
/// program.
pub(crate) fn substance(lines: u32, calls: u32) -> f32 {
    (1.0 + lines as f32).ln() + 1.5 * (1.0 + calls as f32).ln()
}

/// How much a function is a helper everybody uses, 0 to 1: many callers, and little to it. A
/// long function with many callers is the middle of the program, not a helper.
pub(crate) fn helper(callers: u32, lines: u32, calls: u32) -> f32 {
    if callers <= FEW_CALLERS {
        return 0.0;
    }
    let shared = ((callers as f32 / FEW_CALLERS as f32).ln() / 10f32.ln()).min(1.0);
    let small = (1.0 - substance(lines, calls) / 8.0).clamp(0.25, 1.0);
    shared * small
}

/// Folders whose code is not the program: what tests read, examples, and code nobody here wrote.
const ASIDE_DIRS: &[&str] = &[
    "__fixtures__",
    "__generated__",
    "__mocks__",
    "__snapshots__",
    "benchmarks",
    "demo",
    "demos",
    "dist",
    "example",
    "examples",
    "fixture",
    "generated",
    "mock",
    "mocks",
    "node_modules",
    "sample",
    "samples",
    "testdata",
    "third_party",
    "vendor",
];

/// A file a search puts after the others: a test, a fixture, an example or generated code.
pub(crate) fn is_aside(path: &str) -> bool {
    if is_test_path(path) {
        return true;
    }
    let (dirs, file) = path.rsplit_once('/').unwrap_or(("", path));
    let file = file.to_ascii_lowercase();
    let mut parts: Vec<&str> = file.split('.').collect();
    parts.pop();
    let stem = parts.first().copied().unwrap_or("");
    let marked = parts.iter().skip(1).any(|p| {
        matches!(
            *p,
            "generated" | "gen" | "g" | "pb" | "min" | "d" | "mock" | "mocks" | "stories"
        ) || p.starts_with("test-")
            || p.starts_with("fixture")
            || p.starts_with("e2e")
    });
    marked
        || ["-generated", "_generated", "_pb2", "_pb2_grpc"]
            .iter()
            .any(|s| stem.ends_with(s))
        || dirs.split('/').any(|d| {
            let d = d.to_ascii_lowercase();
            ASIDE_DIRS.contains(&d.as_str()) || d.starts_with("test-") || d.ends_with("-fixtures")
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers_are_shared_and_small() {
        // A one-line formatter that 1,600 functions call.
        assert!(helper(300, 2, 0) > 0.8);
        // A parameter reader with 180 callers.
        assert!(helper(180, 15, 2) > 0.4);
        // Few callers: never a helper, however small.
        assert_eq!(helper(5, 2, 0), 0.0);
        // Forty plugins call the function that runs a turn: not a helper.
        assert!(helper(40, 140, 12) < 0.25);
    }

    #[test]
    fn knows_files_that_are_not_the_program() {
        for p in [
            "src/a.test.ts",
            "src/gateway/talk/client.test-support.ts",
            "extensions/x/src/sources/github/responses.fixtures.ts",
            "extensions/x/src/test-support/monitor-fixture.ts",
            "examples/basic/main.rs",
            "src/worker/manifest-script.generated.mjs",
            "proto/api_pb2.py",
            "ui/src/e2e/admin.e2e-helpers.ts",
            "types/index.d.ts",
        ] {
            assert!(is_aside(p), "{p}");
        }
        for p in [
            "src/config/io.runtime.ts",
            "src/latest.ts",
            "scripts/check.mts",
            "src/generator.ts",
        ] {
            assert!(!is_aside(p), "{p}");
        }
    }
}
