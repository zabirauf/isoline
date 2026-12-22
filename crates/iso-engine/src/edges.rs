//! Cross-file edges from call and reference facts plus resolved imports.
//!
//! Same-file calls are `exact`. Calls matched through an import or a declared type are
//! `heuristic` until a precise indexer upgrades them. Re-exports (barrel files) are followed up
//! to four hops. What a call reaches is decided in `calls.rs`.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use anyhow::Result;
use iso_core::cache::{DerivedKind, EXTRACTOR_VERSION};
use iso_core::{
    CommandFact, Confidence, EdgeKind, FileId, ImportFact, ImportKind, SymbolId, SymbolKind,
    TypeFact, TypeFactKind,
};
use iso_index::{EdgeRow, FileRow, ImportRow};
use iso_resolve::{Resolution, Resolver as _, rust::RustResolver};
use rayon::prelude::*;

use crate::Engine;
use crate::calls::{Callee, FileScope, Names, Resolver};

/// A symbol found by name.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Found {
    pub id: SymbolId,
    pub kind: SymbolKind,
    pub file: FileId,
    /// Qualified name.
    pub name: String,
}

#[derive(Clone, Copy)]
struct Entry {
    id: SymbolId,
    kind: SymbolKind,
    /// Other files can name it.
    visible: bool,
}

/// Symbols of one file, by bare name (top level) and by qualified name.
#[derive(Default)]
pub(crate) struct Exports {
    by_name: HashMap<String, Entry>,
    by_qualified: HashMap<String, Entry>,
    /// Re-exports: (exported name or "*", imported name, target file).
    reexports: Vec<(String, String, FileId)>,
}

/// Where a Rust path leads.
#[derive(Clone, Copy, Debug)]
pub(crate) enum RustModule {
    /// The file of the deepest module on the path, and the number of segments it takes.
    File(FileId, usize),
    External,
}

pub(crate) struct ExportTable<'a> {
    eng: &'a Engine,
    /// Every file's exports are loaded already (full runs).
    preloaded: bool,
    files: parking_lot::RwLock<HashMap<FileId, Arc<Exports>>>,
    names: parking_lot::RwLock<HashMap<FileId, Option<Arc<Names>>>>,
    /// Rust methods in `impl` blocks outside the type's file, by `Type.method`.
    impls: parking_lot::RwLock<HashMap<String, Vec<Found>>>,
    rust: std::sync::OnceLock<Option<Arc<RustResolver>>>,
    rust_paths: parking_lot::RwLock<HashMap<(String, String), Option<RustModule>>>,
    /// Command name to its one handler.
    commands: parking_lot::RwLock<HashMap<String, Option<Found>>>,
}

type ExportRow = (
    SymbolId,
    FileId,
    String,
    String,
    SymbolKind,
    Option<String>,
    bool,
);

fn export_row(r: &iso_index::rusqlite::Row) -> iso_index::rusqlite::Result<ExportRow> {
    Ok((
        SymbolId::from_i64(r.get(0)?),
        FileId::from_i64(r.get(1)?),
        r.get::<_, String>(2)?,
        r.get::<_, String>(3)?,
        SymbolKind::parse(&r.get::<_, String>(4)?),
        r.get::<_, Option<String>>(5)?,
        r.get(6)?,
    ))
}

fn add_symbol(e: &mut Exports, row: ExportRow) {
    let (id, _file, name, qn, kind, parent, visible) = row;
    let entry = Entry { id, kind, visible };
    if parent.is_none() {
        // An exported symbol wins over a private one with the same name.
        let slot = e.by_name.entry(name).or_insert(entry);
        if visible && !slot.visible {
            *slot = entry;
        }
    }
    // A type wins over the function or constant beside it.
    let slot = e.by_qualified.entry(qn).or_insert(entry);
    if kind.is_type_like() || (kind.is_callable() && !slot.kind.is_type_like()) {
        *slot = entry;
    }
}

fn add_reexports(e: &mut Exports, names: &str, target: FileId) {
    let names: Vec<iso_core::ImportedName> = serde_json::from_str(names).unwrap_or_default();
    if names.is_empty() {
        e.reexports.push(("*".into(), "*".into(), target));
    }
    for n in names {
        e.reexports
            .push((n.local().to_string(), n.name.clone(), target));
    }
}

// Rust items are visible without `pub` too: `pub(crate)`, and private items in child modules.
// Private types and functions of any language are what exported signatures and constants name.
const EXPORT_SQL: &str = "SELECT s.id, s.file_id, s.name, s.qualified_name, s.kind, s.parent, \
    s.exported = 1 OR f.lang = 'rust' FROM symbols s JOIN files f ON f.id = s.file_id \
    WHERE (s.exported = 1 OR s.parent IS NOT NULL OR f.lang = 'rust' \
    OR s.kind IN ('function', 'class', 'interface', 'type', 'enum'))";
const REEXPORT_SQL: &str = "SELECT file_id, names_json, resolved_file_id FROM imports WHERE kind = 'reexport' AND resolved_file_id IS NOT NULL";

/// The part of a file's facts that other files need.
#[derive(Default, serde::Deserialize)]
struct OnlyTypes {
    #[serde(default)]
    types: Vec<TypeFact>,
    #[serde(default)]
    commands: Vec<CommandFact>,
}

impl<'a> ExportTable<'a> {
    fn empty(eng: &'a Engine, preloaded: bool) -> ExportTable<'a> {
        ExportTable {
            eng,
            preloaded,
            files: Default::default(),
            names: Default::default(),
            impls: Default::default(),
            rust: Default::default(),
            rust_paths: Default::default(),
            commands: Default::default(),
        }
    }

    /// Preload every file's exports in two queries (full index runs).
    pub(crate) fn preload(eng: &'a Engine) -> Result<ExportTable<'a>> {
        let mut map: HashMap<FileId, Exports> = HashMap::new();
        eng.index.read(|c| {
            let mut st = c.prepare_cached(EXPORT_SQL)?;
            for row in st.query_map([], export_row)? {
                let row = row?;
                add_symbol(map.entry(row.1).or_default(), row);
            }
            let mut st = c.prepare_cached(REEXPORT_SQL)?;
            let rows = st.query_map([], |r| {
                Ok((
                    FileId::from_i64(r.get(0)?),
                    r.get::<_, String>(1)?,
                    FileId::from_i64(r.get(2)?),
                ))
            })?;
            for row in rows {
                let (file, names, target) = row?;
                add_reexports(map.entry(file).or_default(), &names, target);
            }
            Ok(())
        })?;
        let table = ExportTable::empty(eng, true);
        *table.files.write() = map.into_iter().map(|(k, v)| (k, Arc::new(v))).collect();
        Ok(table)
    }

    /// Load exports on demand, one file at a time (incremental runs and file views).
    pub(crate) fn lazy(eng: &'a Engine) -> ExportTable<'a> {
        ExportTable::empty(eng, false)
    }

    fn get(&self, file: FileId) -> Option<Arc<Exports>> {
        if let Some(e) = self.files.read().get(&file) {
            return Some(Arc::clone(e));
        }
        if self.preloaded {
            return None;
        }
        let mut e = Exports::default();
        self.eng
            .index
            .read(|c| {
                let mut st = c.prepare_cached(&format!("{EXPORT_SQL} AND s.file_id = ?1"))?;
                for row in st.query_map([file.as_i64()], export_row)? {
                    add_symbol(&mut e, row?);
                }
                let mut st = c.prepare_cached(&format!("{REEXPORT_SQL} AND file_id = ?1"))?;
                let rows = st.query_map([file.as_i64()], |r| {
                    Ok((r.get::<_, String>(1)?, FileId::from_i64(r.get(2)?)))
                })?;
                for row in rows {
                    let (names, target) = row?;
                    add_reexports(&mut e, &names, target);
                }
                Ok(())
            })
            .ok()?;
        let e = Arc::new(e);
        self.files.write().insert(file, Arc::clone(&e));
        Some(e)
    }

    /// Find an exported symbol `name` in `file`, following re-exports.
    pub(crate) fn find(
        &self,
        file: FileId,
        name: &str,
        depth: u32,
    ) -> Option<(SymbolId, SymbolKind)> {
        self.find_symbol(file, name, depth).map(|f| (f.id, f.kind))
    }

    /// [`ExportTable::find`], with the file the symbol is declared in.
    pub(crate) fn find_symbol(&self, file: FileId, name: &str, depth: u32) -> Option<Found> {
        let e = self.get(file)?;
        if let Some(s) = e.by_name.get(name).filter(|s| s.visible) {
            return Some(Found {
                id: s.id,
                kind: s.kind,
                file,
                name: name.to_string(),
            });
        }
        if depth >= 4 {
            return None;
        }
        for (exported, imported, target) in &e.reexports {
            if exported == name {
                let n = if imported == "*" || imported == "default" {
                    name
                } else {
                    imported.as_str()
                };
                if let Some(s) = self.find_symbol(*target, n, depth + 1) {
                    return Some(s);
                }
            }
        }
        for (exported, _, target) in &e.reexports {
            if exported == "*"
                && let Some(s) = self.find_symbol(*target, name, depth + 1)
            {
                return Some(s);
            }
        }
        None
    }

    /// A symbol declared in `file` itself, by qualified name.
    pub(crate) fn qualified(&self, file: FileId, qn: &str) -> Option<Found> {
        let e = self.get(file)?;
        e.by_qualified.get(qn).map(|s| Found {
            id: s.id,
            kind: s.kind,
            file,
            name: qn.to_string(),
        })
    }

    /// A top-level symbol declared in `file` itself, exported or not.
    pub(crate) fn local(&self, file: FileId, name: &str) -> Option<Found> {
        let e = self.get(file)?;
        e.by_name.get(name).map(|s| Found {
            id: s.id,
            kind: s.kind,
            file,
            name: name.to_string(),
        })
    }

    /// Types and imports of a file.
    pub(crate) fn names(&self, file: FileId) -> Option<Arc<Names>> {
        if let Some(n) = self.names.read().get(&file) {
            return n.clone();
        }
        let n = self.load_names(file).ok().flatten().map(Arc::new);
        self.names.write().insert(file, n.clone());
        n
    }

    fn load_names(&self, file: FileId) -> Result<Option<Names>> {
        self.eng.index.read(|c| {
            let Some(row) = iso_index::file_by_id(c, file)? else {
                return Ok(None);
            };
            let imports = iso_index::imports_for_file(c, file)?;
            let facts: Option<OnlyTypes> = self.eng.derived.get(
                c,
                DerivedKind::Facts,
                &row.content_hash,
                EXTRACTOR_VERSION,
            )?;
            let facts = facts.unwrap_or_default();
            Ok(Some(Names::new(
                &row.path,
                row.lang,
                &facts.types,
                &facts.commands,
                &imports,
            )))
        })
    }

    /// The function that handles the command `name`, when the repo has exactly one: a Rust
    /// function of that name marked `#[tauri::command]`.
    pub(crate) fn command(&self, name: &str) -> Option<Found> {
        if let Some(f) = self.commands.read().get(name) {
            return f.clone();
        }
        let named: Vec<Found> = self
            .eng
            .index
            .read(|c| {
                let mut st = c.prepare_cached(
                    "SELECT s.id, s.file_id, s.qualified_name FROM symbols s \
                     JOIN files f ON f.id = s.file_id \
                     WHERE s.name = ?1 AND s.kind = 'function' AND f.lang = 'rust'",
                )?;
                let rows = st.query_map([name], |r| {
                    Ok(Found {
                        id: SymbolId::from_i64(r.get(0)?),
                        kind: SymbolKind::Function,
                        file: FileId::from_i64(r.get(1)?),
                        name: r.get(2)?,
                    })
                })?;
                Ok(rows.collect::<iso_index::rusqlite::Result<Vec<_>>>()?)
            })
            .unwrap_or_default();
        let mut handlers = named.into_iter().filter(|f| {
            self.names(f.file)
                .is_some_and(|n| n.commands.contains(&f.name))
        });
        let one = match (handlers.next(), handlers.next()) {
            (Some(f), None) => Some(f),
            _ => None,
        };
        self.commands.write().insert(name.to_string(), one.clone());
        one
    }

    /// Rust methods named `Type.method`, in any file.
    pub(crate) fn impls(&self, qn: &str) -> Vec<Found> {
        if let Some(v) = self.impls.read().get(qn) {
            return v.clone();
        }
        let v: Vec<Found> = self
            .eng
            .index
            .read(|c| iso_index::rust_methods(c, qn))
            .unwrap_or_default()
            .into_iter()
            .map(|(id, file)| Found {
                id,
                kind: SymbolKind::Method,
                file,
                name: qn.to_string(),
            })
            .collect();
        self.impls.write().insert(qn.to_string(), v.clone());
        v
    }

    /// The module a Rust path seen from the file `from` leads to.
    pub(crate) fn rust_module(&self, from: &str, path: &[String]) -> Option<RustModule> {
        let key = (from.to_string(), path.join("::"));
        if let Some(r) = self.rust_paths.read().get(&key) {
            return *r;
        }
        let rust = self.rust.get_or_init(|| self.eng.rust_resolver().ok());
        let r = rust.as_ref().and_then(|r| {
            let resolve = |n: usize| {
                r.resolve(
                    from,
                    &ImportFact {
                        specifier: path[..n].join("::"),
                        kind: ImportKind::Static,
                        names: Vec::new(),
                        type_only: false,
                        line: 0,
                    },
                )
            };
            match resolve(path.len()) {
                Resolution::File(f) => {
                    let mut used = path.len();
                    while used > 1 && resolve(used - 1) == Resolution::File(f.clone()) {
                        used -= 1;
                    }
                    Some(RustModule::File(FileId::of_path(&f), used))
                }
                Resolution::External(_) => Some(RustModule::External),
                Resolution::Unresolved => None,
            }
        });
        self.rust_paths.write().insert(key, r);
        r
    }
}

impl Engine {
    /// The Rust resolver of the last index run, or a new one over the indexed Rust files.
    fn rust_resolver(&self) -> Result<Arc<RustResolver>> {
        if let Some((_, r)) = &self.state.lock().resolvers {
            return Ok(Arc::clone(&r.rust));
        }
        let mut slot = self.rust_resolver.lock();
        if let Some(r) = slot.as_ref() {
            return Ok(Arc::clone(r));
        }
        let files = self.index.read(iso_index::rust_paths)?;
        let repo = iso_resolve::RepoFiles::new(self.root.clone(), files);
        let r = Arc::new(RustResolver::new(&repo));
        *slot = Some(Arc::clone(&r));
        Ok(r)
    }
}

/// Where a file-level local name points.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Binding {
    /// A name imported from a repo file: (file, imported name). `*` for namespaces.
    File(FileId, String),
    /// A name imported from outside the repo: (module, imported name).
    External(String, String),
}

/// Local name → binding for every import of a file.
pub(crate) fn bindings(imports: &[ImportRow]) -> HashMap<String, Binding> {
    let mut m = HashMap::new();
    // `const { a } = await import("x")` binds inside one function, but names here are the whole
    // file's: one that stands for different things in different functions is left out.
    let mut dynamic: HashMap<&str, Option<Binding>> = HashMap::new();
    for i in imports {
        if i.kind == ImportKind::Reexport {
            continue;
        }
        let bind = |name: &str| -> Option<Binding> {
            if let Some(f) = i.resolved {
                Some(Binding::File(f, name.to_string()))
            } else {
                i.external
                    .as_ref()
                    .map(|e| Binding::External(e.clone(), name.to_string()))
            }
        };
        if i.names.is_empty() {
            // `import a.b` / `use a::b` / `mod b;`: bind the last path segment as a namespace.
            let last = i
                .specifier
                .rsplit(['.', ':', '/'])
                .find(|s| !s.is_empty())
                .unwrap_or(&i.specifier);
            if let Some(b) = bind("*") {
                m.entry(last.to_string()).or_insert(b);
            }
            continue;
        }
        for n in &i.names {
            let b = bind(&n.name);
            if i.kind == ImportKind::Dynamic {
                let e = dynamic.entry(n.local()).or_insert_with(|| b.clone());
                if *e != b {
                    *e = None;
                }
            } else if let Some(b) = b {
                m.insert(n.local().to_string(), b);
            }
        }
    }
    for (name, b) in dynamic {
        match (b, m.get(name)) {
            (Some(b), None) => {
                m.insert(name.to_string(), b);
            }
            (b, Some(top)) if b.as_ref() != Some(top) => {
                m.remove(name);
            }
            _ => {}
        }
    }
    m
}

/// Build and store outgoing edges for `targets`. `preload` loads every export up front (full
/// runs); otherwise exports load lazily for just the files the targets import.
pub(crate) fn rebuild(eng: &Engine, targets: &[FileId], preload: bool) -> Result<()> {
    let rows: Vec<FileRow> = eng.index.read(|c| {
        let mut v = Vec::with_capacity(targets.len());
        for t in targets {
            if let Some(r) = iso_index::file_by_id(c, *t)? {
                v.push(r);
            }
        }
        Ok(v)
    })?;
    let table = if preload {
        ExportTable::preload(eng)?
    } else {
        ExportTable::lazy(eng)
    };
    let results: Vec<(FileId, Vec<EdgeRow>)> = crate::indexer::index_pool().install(|| {
        rows.par_iter()
            .filter_map(|row| {
                let facts = eng.facts_for(row).ok()?;
                let imports = eng
                    .index
                    .read(|c| iso_index::imports_for_file(c, row.id))
                    .ok()?;
                let scope = FileScope::new(row.id, &row.path, row.lang, facts, &imports);
                Some((row.id, build_edges(&scope, &table)))
            })
            .collect()
    });
    for chunk in results.chunks(500) {
        eng.index.write(|tx| {
            for (fid, edges) in chunk {
                iso_index::replace_edges_from_file(tx, *fid, edges)?;
            }
            Ok(())
        })?;
    }
    // Which files send commands: an index run asks on every change of a Rust file, and the
    // edge table has no index by kind.
    let had = eng.index.read(command_senders)?;
    let mut now = had.clone();
    for (fid, edges) in &results {
        if edges.iter().any(|e| e.kind == EdgeKind::Command) {
            now.insert(*fid);
        } else {
            now.remove(fid);
        }
    }
    if now != had {
        let mut ids: Vec<String> = now.iter().map(|f| f.as_i64().to_string()).collect();
        ids.sort();
        eng.index
            .write(|tx| iso_index::meta_set(tx, COMMAND_SENDERS, &ids.join(",")))?;
    }
    Ok(())
}

const COMMAND_SENDERS: &str = "command_senders";

/// Files with a command edge (see [`EdgeKind::Command`]), as of the last edge build.
pub(crate) fn command_senders(c: &iso_index::rusqlite::Connection) -> Result<HashSet<FileId>> {
    let list = iso_index::meta_get(c, COMMAND_SENDERS)?.unwrap_or_default();
    Ok(list
        .split(',')
        .filter_map(|id| id.parse().ok())
        .map(FileId::from_i64)
        .collect())
}

fn build_edges(scope: &FileScope, table: &ExportTable) -> Vec<EdgeRow> {
    let mut out: Vec<EdgeRow> = Vec::new();
    let mut seen: HashSet<(SymbolId, Option<SymbolId>, Option<String>, EdgeKind)> = HashSet::new();
    let mut push = |from: SymbolId,
                    to: Option<SymbolId>,
                    ext: Option<String>,
                    kind: EdgeKind,
                    confidence: Confidence,
                    line: u32| {
        if to != Some(from) && seen.insert((from, to, ext.clone(), kind)) {
            out.push(EdgeRow {
                from_symbol: from,
                to_symbol: to,
                to_external: ext,
                kind,
                confidence,
                line,
                from_file: scope.id,
            });
        }
    };
    let r = Resolver { scope, table };
    // Commands sent by name: a link of its own kind to the handler, or the name alone while
    // no single function handles it (the index run finds these again when a handler appears).
    for c in scope.facts.commands.iter().filter(|c| !c.handler) {
        let Some(from) = scope.caller(c.symbol.as_deref()) else {
            continue;
        };
        let from = scope.symbol_id(from);
        let to = table.command(&c.name).map(|f| f.id);
        let name = to.is_none().then(|| format!("tauri\u{0}{}", c.name));
        push(
            from,
            to,
            name,
            EdgeKind::Command,
            Confidence::Heuristic,
            c.line,
        );
    }
    for c in &scope.facts.calls {
        let Some(from) = scope.caller(c.caller.as_deref()) else {
            continue;
        };
        let from = scope.symbol_id(from);
        if c.receiver.is_none() && r.command_sent(&c.name, c.line).is_some() {
            continue;
        }
        match r.resolve(
            c.caller.as_deref(),
            &c.name,
            crate::calls::receiver(c).as_deref(),
            c.line,
        ) {
            Callee::Symbol { id, confidence, .. } => {
                push(from, Some(id), None, EdgeKind::Call, confidence, c.line)
            }
            Callee::External { module, name } => push(
                from,
                None,
                Some(format!("{module}\u{0}{name}")),
                EdgeKind::Call,
                Confidence::Heuristic,
                c.line,
            ),
            Callee::Unknown { .. } => {}
        }
    }
    // `export const t = translate`: calls of `t` go on to `translate`.
    for v in &scope.facts.types {
        if v.kind == TypeFactKind::Var
            && v.owner.is_none()
            && v.ty.starts_with('=')
            && let Some(from) = scope.symbol(&v.name)
            && !from.kind.is_callable()
            && let Some(f) = r.behind(scope.id, &v.name)
        {
            push(
                scope.symbol_id(from),
                Some(f.id),
                None,
                EdgeKind::Call,
                Confidence::Heuristic,
                v.line,
            );
        }
    }
    let binds = &scope.names().binds;
    for t in &scope.facts.refs {
        if !t.type_position {
            continue;
        }
        let Some(from) = scope.caller(t.from.as_deref()) else {
            continue;
        };
        if let Some(Binding::File(f, name)) = binds.get(t.name.as_str()) {
            let n = if name == "*" || name == "default" {
                t.name.as_str()
            } else {
                name.as_str()
            };
            if let Some((to, _)) = table.find(*f, n, 0) {
                push(
                    scope.symbol_id(from),
                    Some(to),
                    None,
                    EdgeKind::TypeUse,
                    Confidence::Heuristic,
                    t.line,
                );
            }
        }
    }
    out
}
