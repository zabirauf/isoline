//! The whole index in a compact form: files sorted by path, and imports, calls and type uses as
//! arrays of `u32`. Read once per state of the index, kept in memory and in a file beside the
//! index (`store`), so a view only walks arrays.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use std::ops::Range;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use iso_core::ipc::{EntryPoint, ScopeView};
use iso_core::{FileId, Language, SymbolId};
use parking_lot::{Condvar, Mutex};

use super::classify::{Class, classify};
use super::entries::Entries;
use super::manifests::{self, Packages};
use crate::Engine;

/// A file that imports one of these is a test, or a helper of tests, whatever its name.
const TEST_PACKAGES: &[&str] = &[
    "vitest",
    "jest",
    "@jest/globals",
    "mocha",
    "chai",
    "bun:test",
    "@playwright/test",
    // `node:test`
    "test",
    "pytest",
    "unittest",
    // Go
    "testing",
];

/// Ids are hashes already.
#[derive(Default)]
struct IdHasher(u64);

impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 = self.0.rotate_left(8) ^ *b as u64;
        }
    }
    fn write_i64(&mut self, v: i64) {
        self.0 = v as u64;
    }
}

type IdMap = HashMap<i64, u32, BuildHasherDefault<IdHasher>>;

/// Rows of `u32` packed one after the other: `row(i)` is what `i` points to.
#[derive(Default)]
pub(crate) struct Rows {
    pub start: Vec<u32>,
    pub to: Vec<u32>,
}

impl Rows {
    /// From pairs sorted by their first member.
    pub fn new(n: usize, pairs: &[(u32, u32)]) -> Rows {
        let mut start = vec![0u32; n + 1];
        for p in pairs {
            start[p.0 as usize + 1] += 1;
        }
        for i in 0..n {
            start[i + 1] += start[i];
        }
        Rows {
            start,
            to: pairs.iter().map(|p| p.1).collect(),
        }
    }

    pub fn row(&self, i: usize) -> &[u32] {
        &self.to[self.start[i] as usize..self.start[i + 1] as usize]
    }
}

/// Both directions of a set of pairs.
#[derive(Default)]
pub(crate) struct Links {
    pub out: Rows,
    pub into: Rows,
}

impl Links {
    fn new(n: usize, mut pairs: Vec<(u32, u32)>) -> Links {
        pairs.sort_unstable();
        pairs.dedup();
        let out = Rows::new(n, &pairs);
        for p in &mut pairs {
            *p = (p.1, p.0);
        }
        pairs.sort_unstable();
        Links {
            out,
            into: Rows::new(n, &pairs),
        }
    }
}

/// Totals of the files before a position; two of them give the totals of a range.
#[derive(Clone, Copy, Default)]
struct Sums {
    files: [u32; 3],
    lines: [u64; 3],
    weight: u64,
}

#[derive(Clone, Copy)]
pub(crate) struct Symbol {
    pub id: i64,
    pub file: u32,
    pub line: u32,
    pub callable: bool,
    pub exported: bool,
    pub top: bool,
    pub main: bool,
    pub command: bool,
    pub starts: bool,
}

/// Which state of the index this was read from.
pub(crate) type Stamp = iso_index::ScopeStamp;

/// What is read from the index, and kept in the file.
#[derive(Default)]
pub(crate) struct Tables {
    /// Sorted, so the files of a folder are neighbours.
    pub paths: Vec<Box<str>>,
    pub langs: Vec<Language>,
    pub classes: Vec<Class>,
    pub lines: Vec<u32>,
    /// Runtime imports between files.
    pub imports: Links,
    /// `imports`, and the calls between files that no import explains.
    pub links: Links,
    /// Sorted by file and line.
    pub symbols: Vec<Symbol>,
    pub calls: Links,
    /// Calls and type uses.
    pub uses: Links,
    /// The packages of the repo and their dependencies on each other.
    pub packages: Packages,
    /// Links from a file to a function that are neither an import nor a plain call, such as a
    /// command sent to another process: (from file, file of the function, position in `kinds`).
    pub across: Vec<(u32, u32, u32)>,
    /// The kinds of those links, as the index names them.
    pub kinds: Vec<String>,
}

pub(crate) struct Data {
    /// The generation at which `stamp` was last found to hold.
    generation: AtomicU64,
    stamp: Stamp,
    loaded: Instant,
    took: Duration,
    /// The file has these tables, or a thread is writing them.
    saved: AtomicBool,
    tables: Tables,
    sums: Vec<Sums>,
    file_symbols: Vec<u32>,

    // Filled on first use.
    pub docs: Mutex<HashMap<String, Option<super::docs::Doc>>>,
    pub entries: OnceLock<Entries>,
    pub views: Mutex<HashMap<String, Arc<ScopeView>>>,
    pub starts: Mutex<HashMap<(String, usize), Vec<EntryPoint>>>,
}

impl std::ops::Deref for Data {
    type Target = Tables;
    fn deref(&self) -> &Tables {
        &self.tables
    }
}

impl Data {
    /// Files under a folder ("" for the repo).
    pub fn folder(&self, path: &str) -> Range<usize> {
        if path.is_empty() {
            return 0..self.paths.len();
        }
        let prefix = format!("{path}/");
        let s = self.paths.partition_point(|p| **p < *prefix.as_str());
        let n = self.paths[s..].partition_point(|p| p.starts_with(&prefix));
        s..s + n
    }

    pub fn file(&self, path: &str) -> Option<usize> {
        self.paths.binary_search_by(|p| (**p).cmp(path)).ok()
    }

    pub fn id(&self, file: usize) -> FileId {
        FileId::of_path(&self.paths[file])
    }

    /// Files of one class in a range.
    pub fn count(&self, r: &Range<usize>, class: Class) -> u32 {
        let c = class as usize;
        self.sums[r.end].files[c] - self.sums[r.start].files[c]
    }

    /// Files up to and including a class.
    pub fn visible(&self, r: &Range<usize>, level: Class) -> u32 {
        (0..=level as usize)
            .map(|c| self.sums[r.end].files[c] - self.sums[r.start].files[c])
            .sum()
    }

    pub fn visible_lines(&self, r: &Range<usize>, level: Class) -> u64 {
        (0..=level as usize)
            .map(|c| self.sums[r.end].lines[c] - self.sums[r.start].lines[c])
            .sum()
    }

    /// How much a part matters: its lines, and how many files import it.
    pub fn weight(&self, r: &Range<usize>, level: Class) -> u64 {
        self.sums[r.end].weight - self.sums[r.start].weight
            + if level == Class::Code {
                0
            } else {
                self.visible_lines(r, level)
            }
    }

    pub fn symbols_of(&self, file: usize) -> Range<usize> {
        self.file_symbols[file] as usize..self.file_symbols[file + 1] as usize
    }

    /// The symbol is in a file that is not a test or generated.
    pub fn in_code(&self, symbol: u32) -> bool {
        self.classes[self.symbols[symbol as usize].file as usize] == Class::Code
    }

    pub fn is_package(&self, folder: &str) -> bool {
        let folders = &self.packages.folders;
        folders.binary_search_by(|f| f.as_str().cmp(folder)).is_ok()
    }

    /// How many packages a file is in, the one of the repo included.
    pub fn packages_around(&self, path: &str) -> usize {
        let dirs = path.match_indices('/').map(|(i, _)| &path[..i]);
        dirs.chain([""]).filter(|d| self.is_package(d)).count()
    }

    /// The outermost package that holds a file but not the folder `from`.
    pub fn package_of(&self, path: &str, from: &str) -> Option<&str> {
        let folders = &self.packages.folders;
        path.match_indices('/')
            .map(|(i, _)| &path[..i])
            .find_map(|dir| {
                let around =
                    from == dir || from.strip_prefix(dir).is_some_and(|r| r.starts_with('/'));
                let i = folders.binary_search_by(|f| f.as_str().cmp(dir)).ok()?;
                (!around).then(|| folders[i].as_str())
            })
    }

    fn load(eng: &Engine) -> Result<Data> {
        let t0 = Instant::now();
        // Taken before reading: a write during the load makes the next call look again.
        let generation = eng.index.generation();
        let stamp = eng.index.read(iso_index::scope_stamp)?;
        let (tables, entries) = match super::store::read(eng, &stamp) {
            Some((t, e)) => (t, Some(e)),
            None => (read_index(eng)?, None),
        };
        let saved = entries.is_some();
        let mut d = Data::new(tables, stamp);
        if let Some(e) = entries {
            let _ = d.entries.set(e);
        }
        d.generation = AtomicU64::new(generation);
        d.took = t0.elapsed();
        d.saved = AtomicBool::new(saved);
        Ok(d)
    }

    /// Keeps the tables in the file. Not while a run is changing the index: opening a repo reads
    /// the tables during its first run, so `scope_data` tries again when that run is over.
    fn save(&self, eng: &Engine) -> Result<()> {
        if eng.index_lock.try_lock().is_none()
            || eng.index.read(iso_index::scope_stamp)? != self.stamp
            || self.saved.swap(true, Ordering::Relaxed)
        {
            return Ok(());
        }
        super::store::write(eng, &self.stamp, &self.tables, eng.entries_of(self))
    }

    fn new(tables: Tables, stamp: Stamp) -> Data {
        let n = tables.paths.len();
        let mut file_symbols = vec![0u32; n + 1];
        for s in &tables.symbols {
            file_symbols[s.file as usize + 1] += 1;
        }
        for i in 0..n {
            file_symbols[i + 1] += file_symbols[i];
        }
        let mut sums = Vec::with_capacity(n + 1);
        let mut sum = Sums::default();
        sums.push(sum);
        for i in 0..n {
            let c = tables.classes[i] as usize;
            sum.files[c] += 1;
            sum.lines[c] += tables.lines[i] as u64;
            if tables.classes[i] == Class::Code {
                let users = tables.links.into.row(i).iter();
                let users = users
                    .filter(|&&f| tables.classes[f as usize] == Class::Code)
                    .count();
                sum.weight += tables.lines[i] as u64 + 30 * users as u64;
            }
            sums.push(sum);
        }
        Data {
            generation: Default::default(),
            stamp,
            loaded: Instant::now(),
            took: Duration::ZERO,
            saved: Default::default(),
            tables,
            sums,
            file_symbols,
            docs: Default::default(),
            entries: OnceLock::new(),
            views: Default::default(),
            starts: Default::default(),
        }
    }

    /// Still what the index says. Writes that only fill caches, and runs that find nothing to
    /// do, move the generation too, so the stamp decides.
    fn is_current(&self, eng: &Engine) -> bool {
        let now = eng.index.generation();
        if self.generation.load(Ordering::Relaxed) == now {
            return true;
        }
        let same = eng
            .index
            .read(iso_index::scope_stamp)
            .is_ok_and(|s| s == self.stamp);
        if same {
            self.generation.store(now, Ordering::Relaxed);
        }
        same
    }

    /// Too old to be read again while a run is under way.
    fn is_recent(&self) -> bool {
        self.loaded.elapsed() < (self.took * 20).max(Duration::from_secs(2))
    }
}

/// The last copy, and whether a new one is being read.
#[derive(Default)]
pub(crate) struct Cache {
    state: Mutex<CacheState>,
    done: Condvar,
}

#[derive(Default)]
struct CacheState {
    data: Option<Arc<Data>>,
    loading: bool,
    /// Loads that ended, and the message of the last one if it failed.
    loads: u64,
    error: Option<String>,
}

impl Engine {
    /// The index in memory. Never waits for an index run: while one is under way the answer is
    /// the copy at hand, and a new one is read behind it every few seconds. After a run that
    /// changed something, the caller waits for the new copy: nothing would tell the UI to ask
    /// again.
    pub(crate) fn scope_data(self: &Arc<Self>) -> Result<Arc<Data>> {
        let d = self.scope_tables()?;
        // Which parts get a box depends on the flows, so no view is cut before they are known.
        self.entries_of(&d);
        Ok(d)
    }

    fn scope_tables(self: &Arc<Self>) -> Result<Arc<Data>> {
        let cache = &self.scope_cache;
        let kept = cache.state.lock().data.clone();
        let running = self.index_lock.try_lock().is_none();
        if let Some(d) = kept
            && (d.is_current(self) || (running && d.is_recent()))
        {
            if !running && !d.saved.load(Ordering::Relaxed) {
                let (eng, d) = (Arc::clone(self), Arc::clone(&d));
                std::thread::spawn(move || d.save(&eng));
            }
            return Ok(d);
        }
        let mut st = cache.state.lock();
        let before = st.loads;
        if !st.loading {
            st.loading = true;
            let eng = Arc::clone(self);
            std::thread::spawn(move || {
                let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    Data::load(&eng).map(Arc::new)
                }))
                .unwrap_or_else(|_| Err(anyhow::anyhow!("reading the index failed")));
                let mut st = eng.scope_cache.state.lock();
                st.loading = false;
                st.loads += 1;
                match &got {
                    Ok(d) => {
                        st.data = Some(Arc::clone(d));
                        st.error = None;
                    }
                    Err(e) => st.error = Some(format!("{e:#}")),
                }
                drop(st);
                eng.scope_cache.done.notify_all();
                // Ready before the page asks for it.
                if let Ok(d) = got {
                    eng.entries_of(&d);
                    // Only a faster start next time: a failure costs nothing now.
                    let _ = d.save(&eng);
                }
            });
        }
        if running && let Some(d) = &st.data {
            return Ok(Arc::clone(d));
        }
        while st.loads == before {
            cache.done.wait(&mut st);
        }
        match (&st.data, &st.error) {
            (Some(d), None) => Ok(Arc::clone(d)),
            (_, e) => bail!("{}", e.as_deref().unwrap_or("reading the index failed")),
        }
    }
}

/// The index's id of a symbol.
pub(crate) fn symbol_id(s: &Symbol) -> SymbolId {
    SymbolId::from_i64(s.id)
}

fn read_index(eng: &Engine) -> Result<Tables> {
    let (files, testing, pairs, symbols, uses, other) = std::thread::scope(|s| {
        let other = s.spawn(|| eng.index.read(other_links));
        let pairs = s.spawn(|| eng.index.read(iso_index::runtime_import_pairs));
        let symbols = s.spawn(|| eng.index.read(iso_index::scope_symbols));
        let uses = s.spawn(|| eng.index.read(iso_index::scope_uses));
        let files = eng.index.read(iso_index::scope_files);
        let testing = eng
            .index
            .read(|c| iso_index::files_using_packages(c, TEST_PACKAGES));
        let lost = |_| anyhow::anyhow!("reading the index failed");
        Ok::<_, anyhow::Error>((
            files?,
            testing?,
            pairs.join().map_err(lost)??,
            symbols.join().map_err(lost)??,
            uses.join().map_err(lost)??,
            other.join().map_err(lost)??,
        ))
    })?;
    let testing: std::collections::HashSet<i64> = testing.into_iter().collect();
    let mut files = files;
    files.sort_unstable_by(|a, b| a.1.cmp(&b.1));
    let n = files.len();
    let mut by_id = IdMap::with_capacity_and_hasher(n, Default::default());
    let mut paths = Vec::with_capacity(n);
    let mut langs = Vec::with_capacity(n);
    let mut classes = Vec::with_capacity(n);
    let mut lines = Vec::with_capacity(n);
    for (i, (id, path, lang, count, binary)) in files.into_iter().enumerate() {
        by_id.insert(id, i as u32);
        classes.push(match classify(&path, lang) {
            Class::Code if binary => Class::Other,
            Class::Code if testing.contains(&id) => Class::Test,
            c => c,
        });
        paths.push(path.into_boxed_str());
        langs.push(lang);
        lines.push(count);
    }
    let pairs = pairs
        .into_iter()
        .filter_map(|(a, b, again)| Some((*by_id.get(&a)?, *by_id.get(&b)?, again)))
        // `pub use` of a crate's own module is like `mod`: the front door, not a use.
        .filter(|&(a, b, again)| {
            let (a, b) = (a as usize, b as usize);
            let own = || paths[b].starts_with(paths[a].rsplit_once('/').map_or("", |p| p.0));
            !(again && langs[a] == Language::Rust && own())
        })
        .map(|(a, b, _)| (a, b))
        .collect();
    let imports = Links::new(n, pairs);

    let mut syms: Vec<Symbol> = symbols
        .into_iter()
        .filter_map(|s| {
            Some(Symbol {
                id: s.id,
                file: *by_id.get(&s.file)?,
                line: s.line,
                callable: s.kind.is_callable(),
                exported: s.exported,
                top: s.top,
                main: s.main,
                command: s.command,
                starts: s.starts,
            })
        })
        .collect();
    syms.sort_unstable_by_key(|s| (s.file, s.line, s.id));
    let mut by_sym = IdMap::with_capacity_and_hasher(syms.len(), Default::default());
    for (i, s) in syms.iter().enumerate() {
        by_sym.insert(s.id, i as u32);
    }
    let mut calls = Vec::new();
    let mut between = Vec::new();
    let mut all = Vec::with_capacity(uses.len());
    for (a, b, call) in uses {
        if let (Some(&a), Some(&b)) = (by_sym.get(&a), by_sym.get(&b)) {
            all.push((a, b));
            if call {
                calls.push((a, b));
                let (a, b) = (syms[a as usize].file, syms[b as usize].file);
                if a != b {
                    between.push((a, b));
                }
            }
        }
    }
    let calls = Links::new(syms.len(), calls);
    let uses = Links::new(syms.len(), all);
    let mut kinds: Vec<String> = Vec::new();
    let mut across = Vec::new();
    for (from, to, kind) in other {
        if let (Some(&a), Some(&b)) = (by_id.get(&from), by_id.get(&to))
            && a != b
        {
            let k = kinds.iter().position(|k| *k == kind).unwrap_or_else(|| {
                kinds.push(kind);
                kinds.len() - 1
            });
            across.push((a, b, k as u32));
            // They place the parts as a call does.
            between.push((a, b));
        }
    }
    across.sort_unstable();

    let links = Links::new(n, with_calls(&paths, &imports, between));
    let found: Vec<(u32, &str)> = (0..n)
        .filter(|&i| manifests::is_manifest(&paths[i]) && classes[i] != Class::Test)
        .map(|i| (i as u32, &*paths[i]))
        .collect();
    let packages = manifests::load(&eng.root, &found);
    Ok(Tables {
        paths,
        langs,
        classes,
        lines,
        imports,
        links,
        symbols: syms,
        calls,
        uses,
        packages,
        across,
        kinds,
    })
}

/// Kinds of edges that the map counts as imports, calls and type uses.
const PLAIN_KINDS: &str = "'import', 'call', 'typeuse'";

/// Resolved edges of every other kind, as (from file, file of the target, kind). The parser
/// decides what kinds there are; the map shows whatever it finds, under the kind's own name.
fn other_links(conn: &iso_index::rusqlite::Connection) -> Result<Vec<(i64, i64, String)>> {
    let mut st = conn.prepare_cached(&format!(
        "SELECT e.from_file, s.file_id, e.kind FROM edges e JOIN symbols s ON s.id = e.to_symbol
         WHERE e.kind NOT IN ({PLAIN_KINDS})"
    ))?;
    Ok(st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<iso_index::rusqlite::Result<Vec<_>>>()?)
}

/// Lines where one file reaches a function of another by an edge of another kind: (line,
/// qualified name, kind).
pub(crate) fn other_links_between(
    conn: &iso_index::rusqlite::Connection,
    from: FileId,
    to: FileId,
) -> Result<Vec<(u32, String, String)>> {
    let mut st = conn.prepare_cached(&format!(
        "SELECT e.line, s.qualified_name, e.kind FROM edges e JOIN symbols s ON s.id = e.to_symbol
         WHERE e.from_file = ?1 AND s.file_id = ?2 AND e.kind NOT IN ({PLAIN_KINDS}) ORDER BY e.line"
    ))?;
    Ok(st
        .query_map([from.as_i64(), to.as_i64()], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<iso_index::rusqlite::Result<Vec<_>>>()?)
}

/// The import pairs, and the pairs of files where one calls the other without importing it: Rust
/// and Java code can name things by path alone, and a method is called on a value that came from
/// elsewhere. A call through a barrel is not one of them: the import of the barrel, or of a
/// neighbour of the called file, already says it.
fn with_calls(paths: &[Box<str>], imports: &Links, mut calls: Vec<(u32, u32)>) -> Vec<(u32, u32)> {
    let dir = |f: u32| paths[f as usize].rsplit_once('/').map_or("", |p| p.0);
    let front = |f: u32| {
        let name = paths[f as usize].rsplit('/').next().unwrap_or("");
        matches!(
            name.split('.').next(),
            Some("index" | "lib" | "mod" | "__init__")
        )
    };
    calls.sort_unstable();
    calls.dedup();
    calls.retain(|&(a, b)| {
        let to = dir(b);
        !imports.out.row(a as usize).iter().any(|&i| {
            let d = dir(i);
            i == b
                || d == to
                || (front(i) && to.strip_prefix(d).is_some_and(|r| r.starts_with('/')))
        })
    });
    for a in 0..paths.len() {
        calls.extend(imports.out.row(a).iter().map(|&b| (a as u32, b)));
    }
    calls
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opening a repo reads the tables while its first run holds the lock.
    #[test]
    fn tables_read_during_a_run_are_saved_after_it() {
        let (src, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(src.path().join("a.ts"), "export function a() {}\n").unwrap();
        let eng = Engine::open_with_data(src.path(), data.path()).unwrap();
        eng.index().unwrap();
        let file = eng.index.path().with_file_name("scope.bin");

        let run = eng.index_lock.lock();
        eng.scope("").unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(!file.exists(), "saved while a run was under way");
        drop(run);

        let t0 = Instant::now();
        while !file.exists() {
            assert!(t0.elapsed().as_secs() < 10, "never saved");
            eng.scope("").unwrap();
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
