//! What a call reaches: one resolver for the edge table and for stories.
//!
//! A call is a name and the text of its receiver (`self.index.read().get`). The receiver is
//! read as a chain of names, fields and calls, and each step is looked up in what the
//! extractors recorded: declared types of parameters, fields and variables, return types,
//! base classes, imports. A step that leads nowhere ends the search: nothing is matched by
//! bare name across the repo.
//!
//! One step of indirection is followed where the source says what it stands for:
//! - a variable called by its name is what it was bound to (`const run = start`, with or
//!   without a cast, `const run = given ?? start`), and hides the file's own `run`. A variable
//!   that is assigned again stands for nothing;
//! - a dynamic import is the module it loads, also through `() => import("./x.js")`, a
//!   `.then((m) => …)` callback and `Promise.all([…])`;
//! - a generic function gives what its arguments say: `blocking(|| Engine::open(p))` with
//!   `fn blocking<T>(f: impl FnOnce() -> Result<T>) -> CmdResult<T>` is a `CmdResult` of what
//!   `Engine::open` returns;
//! - a command sent by name (`invoke("open_repo")`) reaches the one function that handles it.
//!
//! A call is put in another package only when the receiver is known to be that package's:
//! what a container or a generic function of a package gives back (`Arc::clone(&x)`,
//! `from_str::<T>(…)`, `State<'_, AppState>`) is the caller's type, so a method on it is
//! unknown unless its type can be read.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use iso_core::{
    CallFact, CommandFact, Confidence, FileFacts, FileId, ImportKind, Language, SymbolFact,
    SymbolId, SymbolKind, TypeFact, TypeFactKind,
};
use iso_index::ImportRow;

use crate::edges::{Binding, ExportTable, Found, bindings};
use crate::sig::split_top;

/// Steps (fields, calls, aliases) one receiver may take.
const MAX_STEPS: u32 = 10;

/// What a call reaches.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Callee {
    Symbol {
        id: SymbolId,
        file: FileId,
        name: String,
        kind: SymbolKind,
        confidence: Confidence,
    },
    External {
        module: String,
        name: String,
    },
    /// Not known. `ty` is the receiver's type; `factory` the function that made the receiver,
    /// when no declared type leads further.
    Unknown {
        ty: Option<String>,
        factory: Option<(FileId, String)>,
    },
}

/// What the names of a file mean, as far as other files need it.
pub(crate) struct Names {
    pub path: String,
    pub lang: Language,
    pub binds: HashMap<String, Binding>,
    /// Files whose names are all visible: `use x::*`, `from x import *`.
    globs: Vec<FileId>,
    /// Rust: local name to the full path it was imported from.
    paths: HashMap<String, String>,
    /// `Type.field` to its type.
    fields: HashMap<String, String>,
    returns: HashMap<String, String>,
    extends: HashMap<String, Vec<String>>,
    /// Types and constant objects with fields.
    owners: HashSet<String>,
    /// Variables at module top level.
    vars: HashMap<String, String>,
    /// Specifier to file, for `import("./x.js")` read as an expression.
    loads: HashMap<String, FileId>,
    /// Function to the type parameters its result names: (type parameter, index of the
    /// parameter that binds it, that parameter's type).
    generics: HashMap<String, Vec<(String, usize, String)>>,
    /// Functions of the file that handle a command of their name (`#[tauri::command]`).
    pub commands: HashSet<String>,
}

impl Names {
    pub(crate) fn new(
        path: &str,
        lang: Language,
        types: &[TypeFact],
        commands: &[CommandFact],
        imports: &[ImportRow],
    ) -> Names {
        let mut n = Names {
            path: path.to_string(),
            lang,
            binds: bindings(imports),
            globs: Vec::new(),
            paths: HashMap::new(),
            fields: HashMap::new(),
            returns: HashMap::new(),
            extends: HashMap::new(),
            owners: HashSet::new(),
            vars: HashMap::new(),
            loads: HashMap::new(),
            generics: HashMap::new(),
            commands: commands
                .iter()
                .filter(|c| c.handler)
                .filter_map(|c| c.symbol.clone())
                .collect(),
        };
        for i in imports {
            if i.kind == ImportKind::Dynamic
                && let Some(f) = i.resolved
            {
                n.loads.insert(i.specifier.clone(), f);
            }
            let glob = i.names.iter().any(|x| x.name == "*" && x.alias.is_none());
            if glob
                && matches!(lang, Language::Rust | Language::Python)
                && let Some(f) = i.resolved
            {
                n.globs.push(f);
            }
            if lang == Language::Rust && !glob && i.kind != ImportKind::Mod {
                for x in &i.names {
                    n.paths.insert(x.local().to_string(), i.specifier.clone());
                }
            }
        }
        for t in types {
            let owner = t.owner.as_deref().unwrap_or("");
            match t.kind {
                // A declared type wins over one read from a later assignment.
                TypeFactKind::Field => {
                    if !n.owners.contains(owner) {
                        n.owners.insert(owner.to_string());
                    }
                    let e = n.fields.entry(format!("{owner}.{}", t.name));
                    let e = e.or_insert_with(|| t.ty.clone());
                    if e.starts_with('=') && !t.ty.starts_with('=') {
                        *e = t.ty.clone();
                    }
                }
                TypeFactKind::Returns => {
                    n.returns
                        .entry(owner.to_string())
                        .or_insert_with(|| t.ty.clone());
                }
                TypeFactKind::Extends => n
                    .extends
                    .entry(owner.to_string())
                    .or_default()
                    .push(t.ty.clone()),
                TypeFactKind::Var if t.owner.is_none() => {
                    n.vars.insert(t.name.clone(), t.ty.clone());
                }
                TypeFactKind::Var => {}
                TypeFactKind::Generic => {
                    if let Some((i, ty)) = t.ty.split_once(':')
                        && let Ok(i) = i.parse()
                    {
                        let g = n.generics.entry(owner.to_string()).or_default();
                        g.push((t.name.clone(), i, ty.to_string()));
                    }
                }
            }
        }
        n
    }
}

/// One file as its own calls see it.
pub(crate) struct FileScope {
    pub id: FileId,
    pub path: String,
    pub lang: Language,
    pub facts: FileFacts,
    names: Arc<Names>,
    /// Symbols by qualified name.
    symbols: Vec<u32>,
    /// `Var` facts by name.
    vars: Vec<u32>,
}

impl FileScope {
    pub(crate) fn new(
        id: FileId,
        path: &str,
        lang: Language,
        facts: FileFacts,
        imports: &[ImportRow],
    ) -> FileScope {
        let names = Arc::new(Names::new(
            path,
            lang,
            &facts.types,
            &facts.commands,
            imports,
        ));
        let mut symbols: Vec<u32> = (0..facts.symbols.len() as u32).collect();
        symbols.sort_by_key(|&i| (&facts.symbols[i as usize].qualified_name, i));
        let mut vars: Vec<u32> = (0..facts.types.len() as u32)
            .filter(|&i| facts.types[i as usize].kind == TypeFactKind::Var)
            .collect();
        vars.sort_by_key(|&i| (&facts.types[i as usize].name, i));
        FileScope {
            id,
            path: path.to_string(),
            lang,
            facts,
            names,
            symbols,
            vars,
        }
    }

    pub(crate) fn names(&self) -> &Names {
        &self.names
    }

    pub(crate) fn symbol(&self, qn: &str) -> Option<&SymbolFact> {
        self.symbol_where(qn, |_| true)
    }

    fn symbol_where(&self, qn: &str, ok: impl Fn(&SymbolFact) -> bool) -> Option<&SymbolFact> {
        let at = |i: &u32| &self.facts.symbols[*i as usize];
        let from = self
            .symbols
            .partition_point(|i| at(i).qualified_name.as_str() < qn);
        self.symbols[from..]
            .iter()
            .map(at)
            .take_while(|s| s.qualified_name == qn)
            .find(|s| ok(s))
    }

    pub(crate) fn symbol_id(&self, s: &SymbolFact) -> SymbolId {
        SymbolId::new(&self.path, &s.qualified_name, s.kind)
    }

    /// The nearest enclosing symbol the index knows: nested helpers count toward it.
    pub(crate) fn caller(&self, qn: Option<&str>) -> Option<&SymbolFact> {
        scopes(qn).find_map(|q| self.symbol(q))
    }

    /// The type of a variable: the binding closest above, among those that reach the line.
    /// `before` limits the search to earlier facts, so `x = x.y()` reads the outer `x`.
    fn var(
        &self,
        name: &str,
        within: Option<&str>,
        line: u32,
        before: u32,
    ) -> Option<(u32, &TypeFact)> {
        let at = |i: &u32| &self.facts.types[*i as usize];
        let from = self.vars.partition_point(|i| at(i).name.as_str() < name);
        let found: Vec<(u32, &TypeFact)> = self.vars[from..]
            .iter()
            .map(|i| (*i, at(i)))
            .take_while(|(_, t)| t.name == name)
            .filter(|(i, t)| *i < before && t.line <= line && line <= t.end)
            .collect();
        scopes(within)
            .map(Some)
            .chain([None])
            .find_map(|q| found.iter().rev().find(|(_, t)| t.owner.as_deref() == q))
            .copied()
    }
}

impl FileScope {
    /// How many times `owner` binds the variable `name`.
    fn bindings(&self, name: &str, owner: Option<&str>) -> usize {
        let at = |i: &u32| &self.facts.types[*i as usize];
        let from = self.vars.partition_point(|i| at(i).name.as_str() < name);
        self.vars[from..]
            .iter()
            .map(at)
            .take_while(|t| t.name == name)
            .filter(|t| t.owner.as_deref() == owner)
            .count()
    }
}

/// The receiver of a call fact, as [`Resolver::resolve`] takes it.
pub(crate) fn receiver(c: &CallFact) -> Option<Cow<'_, str>> {
    let r = c.receiver.as_deref()?;
    let path = c
        .callee
        .strip_prefix(r)
        .is_some_and(|rest| rest.starts_with("::"));
    Some(if path {
        Cow::Owned(format!("{r}::"))
    } else {
        Cow::Borrowed(r)
    })
}

/// `a.b.c`, `a.b`, `a`.
pub(crate) fn scopes(qn: Option<&str>) -> impl Iterator<Item = &str> {
    std::iter::successors(qn, |q| q.rsplit_once('.').map(|(p, _)| p))
}

#[derive(Clone, Debug, PartialEq)]
enum Ty {
    /// A type declared in a repo file, by qualified name.
    Repo(FileId, String),
    External(String, String),
}

#[derive(Clone, Debug)]
enum Val {
    /// A value with the type written `text` in `file`, inside `within`.
    Of {
        text: String,
        file: FileId,
        within: Option<String>,
        made_by: Option<(FileId, String)>,
        /// What the type parameters in `text` stand for at this call.
        env: Env,
    },
    Instance(Ty),
    /// The type itself: static methods, constructors.
    Class(Ty),
    Module(FileId),
    /// The promise of a module: `import("./x.js")` before it is awaited.
    Loading(FileId),
    Func(Found),
    External(String, String),
}

/// Type parameters of a generic function and the values a call bound them to.
type Env = Option<Arc<Vec<(String, Val)>>>;

/// Where an expression is read.
#[derive(Clone, Copy)]
struct Cx<'a> {
    file: FileId,
    within: Option<&'a str>,
    line: u32,
    before: u32,
    steps: u32,
}

pub(crate) struct Resolver<'a> {
    pub scope: &'a FileScope,
    pub table: &'a ExportTable<'a>,
}

impl Resolver<'_> {
    /// What a call by `caller` to `receiver.name(…)` reaches. A Rust path (`a::b::name`) has
    /// the receiver `a::b::`, so that a variable `b` is not taken for a module `b`.
    pub(crate) fn resolve(
        &self,
        caller: Option<&str>,
        name: &str,
        receiver: Option<&str>,
        line: u32,
    ) -> Callee {
        let unknown = Callee::Unknown {
            ty: None,
            factory: None,
        };
        let cx = Cx {
            file: self.scope.id,
            within: caller,
            line,
            before: u32::MAX,
            steps: 0,
        };
        let Some(recv) = receiver else {
            // A command sent by name reaches its handler, when exactly one function handles it.
            if let Some(c) = self.command_sent(name, line) {
                return match self.table.command(&c.name) {
                    Some(f) => Callee::Symbol {
                        id: f.id,
                        file: f.file,
                        name: f.name,
                        kind: f.kind,
                        confidence: Confidence::Heuristic,
                    },
                    None => unknown,
                };
            }
            return match self.function(name, cx) {
                Some(v) => self.callee(v, None),
                None => unknown,
            };
        };
        let Some(v) = self.eval(recv, cx).map(|v| self.settle(v)) else {
            return unknown;
        };
        if let Val::Module(f) = &v
            && let Some(c) = self.table.find_symbol(*f, name, 0)
            && !c.kind.is_callable()
            && !c.kind.is_type_like()
        {
            // The constant the code names, as for a bare name.
            return self.callee(Val::Func(c), None);
        }
        if let Some(m) = self.member(&v, name, 0) {
            let recv = recv.trim_end_matches("::");
            let own = is_name(recv);
            // A name that is a variable got here through its type, which is less certain.
            let by_type = matches!(v, Val::Of { .. })
                || (matches!(v, Val::Instance(_)) && !matches!(recv, "this" | "self"));
            let c = self.callee(m, Some(own && !by_type));
            // A field that holds a function, or an interface's method: the type is known.
            if !matches!(c, Callee::Unknown { .. }) {
                return c;
            }
        }
        let (ty, factory) = match v {
            Val::Of {
                text,
                file,
                within,
                made_by,
                ..
            } => {
                let ty = self.named(&text, file, within.as_deref(), 0);
                match ty {
                    // A wrapper around a type of the repo that has this method too.
                    Some(Ty::External(..))
                        if self.inner_has(&text, file, within.as_deref(), name) =>
                    {
                        (type_label(&text), made_by)
                    }
                    Some(Ty::External(module, ty)) => {
                        return Callee::External {
                            module,
                            name: format!("{ty}.{name}"),
                        };
                    }
                    Some(Ty::Repo(_, n)) => (Some(n), made_by),
                    None => (type_label(&text), made_by),
                }
            }
            Val::Instance(Ty::Repo(_, n)) | Val::Class(Ty::Repo(_, n)) => (Some(n), None),
            _ => (None, None),
        };
        Callee::Unknown { ty, factory }
    }

    fn callee(&self, v: Val, exact: Option<bool>) -> Callee {
        match v {
            Val::Func(f) => Callee::Symbol {
                id: f.id,
                file: f.file,
                confidence: if f.file == self.scope.id && exact != Some(false) {
                    Confidence::Exact
                } else {
                    Confidence::Heuristic
                },
                name: f.name,
                kind: f.kind,
            },
            Val::Class(Ty::Repo(file, name)) => match self.table.qualified(file, &name) {
                Some(f) => self.callee(Val::Func(f), exact),
                None => Callee::Unknown {
                    ty: Some(name),
                    factory: None,
                },
            },
            Val::Instance(Ty::Repo(_, name)) => Callee::Unknown {
                ty: Some(name),
                factory: None,
            },
            Val::External(module, name) | Val::Class(Ty::External(module, name)) => {
                Callee::External { module, name }
            }
            _ => Callee::Unknown {
                ty: None,
                factory: None,
            },
        }
    }

    /// The command that the call of `name` on `line` sends: `invoke("open_repo", …)`.
    /// `None` too when the line sends two commands: which call is which is not recorded.
    pub(crate) fn command_sent(&self, name: &str, line: u32) -> Option<&CommandFact> {
        let mut sent = self
            .scope
            .facts
            .commands
            .iter()
            .filter(|c| !c.handler && c.line == line && c.via == name);
        let first = sent.next()?;
        sent.all(|c| c.name == first.name).then_some(first)
    }

    fn is_rust(&self) -> bool {
        self.scope.lang == Language::Rust
    }

    /// The value is a standard container (`Option<T>`, `Mutex<T>`), not a type of the repo
    /// with such a name.
    fn is_container(&self, v: &Val) -> bool {
        let Val::Of {
            text, file, within, ..
        } = v
        else {
            return false;
        };
        let (head, _) = generic(strip_refs(text));
        let last = head.rsplit(['.', ':']).next().unwrap_or(head);
        has(CONTAINERS, last)
            && !matches!(
                self.type_named(*file, within.as_deref(), last),
                Some(Ty::Repo(..))
            )
    }

    fn names(&self, file: FileId) -> Option<Arc<Names>> {
        if file == self.scope.id {
            return Some(Arc::clone(&self.scope.names));
        }
        self.table.names(file)
    }

    // ---- names

    /// A function or class called by its bare name.
    fn function(&self, name: &str, cx: Cx) -> Option<Val> {
        if name == "super" {
            let Ty::Repo(f, t) = self.self_type(cx.file, cx.within)? else {
                return None;
            };
            return self.base_types(f, &t).into_iter().next().map(Val::Class);
        }
        if name.contains("::") {
            return self.path(name, cx);
        }
        let callable = |v: &Val| matches!(v, Val::Func(_) | Val::Class(_) | Val::External(..));
        // A variable of the function stands for what it was bound to (`const run = start`),
        // and hides whatever else the file calls by that name.
        if cx.file == self.scope.id
            && cx.before > 0
            && let Some((i, t)) = self.scope.var(name, cx.within, cx.line, cx.before)
            && t.owner.is_some()
            // `if let Ok(state) = state(window)` calls what the name meant before.
            && !(t.line == cx.line && head_of(&t.ty) == Some(name))
        {
            let owner = t.owner.as_deref();
            // Python has no declarations: a name bound twice in a function is one variable
            // that was assigned again, and which value is called is not known.
            if self.scope.lang == Language::Python && self.scope.bindings(name, owner) > 1 {
                return None;
            }
            // What a package's function returned is not that function.
            let made = t.ty.contains('(');
            let at = Some((t.line, i));
            let v = match t.ty.split_once(" ?? ") {
                // `const run = override ?? start`: the one side that is a known function.
                Some((left, right)) if !made => {
                    let side = |e: &str| {
                        self.written(&format!("={e}"), cx.file, owner, cx.steps, at)
                            .filter(|v| matches!(v, Val::Func(_) | Val::Class(_)))
                    };
                    match (side(&left[1..]), side(right)) {
                        (Some(v), None) | (None, Some(v)) => Some(v),
                        _ => None,
                    }
                }
                Some(_) => None,
                None => self
                    .written(&t.ty, cx.file, owner, cx.steps, at)
                    .filter(|v| callable(v) && !(made && matches!(v, Val::External(..)))),
            };
            // `const { open } = await load()`: when nothing is known about what `load` gives,
            // `open` is still most likely the `open` this file knows by that name.
            let member =
                t.ty.strip_suffix(name)
                    .is_some_and(|r| r.starts_with('=') && r.ends_with('.'));
            if v.is_some() || !member {
                return v;
            }
        }
        let v = self.name(name, cx).filter(callable);
        let own = matches!(&v, Some(Val::Func(f)) if f.file == cx.file)
            || matches!(&v, Some(Val::Class(Ty::Repo(f, _))) if *f == cx.file);
        if own {
            return v;
        }
        // The constant the code names, not the function behind it (see `behind`).
        self.constant(name)
            .filter(|f| !f.kind.is_callable() && !f.kind.is_type_like())
            .map(Val::Func)
            .or(v)
            // A constant no other file can name: `const run = start` at the top of the file.
            .or_else(|| {
                let names = self.names(cx.file)?;
                let alias = names.vars.get(name).filter(|t| !t.contains('('))?;
                self.written(alias, cx.file, None, cx.steps + 1, None)
                    .filter(callable)
            })
    }

    /// The function a constant stands for: `export const t = translate`.
    pub(crate) fn behind(&self, file: FileId, name: &str) -> Option<Found> {
        match self.module_var(file, name, 0)? {
            Val::Func(f) if f.kind.is_callable() => Some(f),
            _ => None,
        }
    }

    /// A constant that is called: its value is a function (`export const t = bind(…)`).
    fn constant(&self, name: &str) -> Option<Found> {
        let own = self.scope.id;
        if let Some(f) = self.table.local(own, name) {
            return Some(f);
        }
        match self.scope.names.binds.get(name)? {
            Binding::File(t, n) if n != "*" => {
                let lookup = if n == "default" { name } else { n };
                self.table.find_symbol(*t, lookup, 0)
            }
            _ => None,
        }
    }

    /// What a name that is not a variable means in a file.
    fn name(&self, name: &str, cx: Cx) -> Option<Val> {
        let as_val = |f: Found| {
            if f.kind.is_type_like() {
                Val::Class(Ty::Repo(f.file, f.name))
            } else {
                Val::Func(f)
            }
        };
        let own = cx.file == self.scope.id;
        if own {
            // Declared in an enclosing function or module, then at the top of the file. A
            // method is not reachable by its bare name.
            for q in scopes(cx.within).map(Some).chain([None]) {
                let qn = match q {
                    Some(q) => format!("{q}.{name}"),
                    None => name.to_string(),
                };
                let ok = |s: &SymbolFact| {
                    matches!(s.kind, SymbolKind::Function) || s.kind.is_type_like()
                };
                if let Some(s) = self.scope.symbol_where(&qn, ok) {
                    return Some(as_val(Found {
                        id: self.scope.symbol_id(s),
                        kind: s.kind,
                        file: cx.file,
                        name: s.qualified_name.clone(),
                    }));
                }
            }
        } else if let Some(f) = self.table.local(cx.file, name)
            && (f.kind.is_callable() || f.kind.is_type_like())
        {
            return Some(as_val(f));
        }
        let names = self.names(cx.file)?;
        match names.binds.get(name) {
            Some(Binding::File(t, n)) if n == "*" => return Some(Val::Module(*t)),
            Some(Binding::File(t, n)) => {
                let lookup = if n == "default" { name } else { n };
                if let Some(f) = self.table.find_symbol(*t, lookup, 0) {
                    if f.kind.is_callable() || f.kind.is_type_like() {
                        return Some(as_val(f));
                    }
                    return self.module_var(f.file, &f.name, cx.steps);
                }
                // `use crate::edges`, `from . import models`: the module itself.
                let module = matches!(names.lang, Language::Rust | Language::Python)
                    && self
                        .names(*t)
                        .is_some_and(|m| is_module(&m.path, n.rsplit('.').next().unwrap_or(n)));
                return module.then_some(Val::Module(*t));
            }
            Some(Binding::External(m, n)) => {
                // `import os` binds the module, not a name in it.
                let n = if n == m { "*" } else { n };
                return Some(Val::External(m.clone(), n.to_string()));
            }
            None => {}
        }
        names
            .globs
            .iter()
            .filter(|g| **g != cx.file)
            .find_map(|g| self.table.find_symbol(*g, name, 0))
            .filter(|f| f.kind.is_callable() || f.kind.is_type_like())
            .map(as_val)
    }

    /// The value of a variable or constant at the top of a file.
    fn module_var(&self, file: FileId, name: &str, steps: u32) -> Option<Val> {
        if steps > MAX_STEPS {
            return None;
        }
        let names = self.names(file)?;
        match names.vars.get(name) {
            Some(ty) => self.written(ty, file, None, steps, None),
            // An object of functions: `export const api = { open, close }`.
            None => names
                .owners
                .contains(name)
                .then(|| Val::Instance(Ty::Repo(file, name.to_string()))),
        }
    }

    /// A type text or `=expression` of a fact, as a value.
    fn written(
        &self,
        ty: &str,
        file: FileId,
        within: Option<&str>,
        steps: u32,
        at: Option<(u32, u32)>,
    ) -> Option<Val> {
        if ty.is_empty() {
            return None;
        }
        let Some(e) = ty.strip_prefix('=') else {
            return Some(Val::Of {
                text: ty.to_string(),
                file,
                within: within.map(str::to_string),
                made_by: None,
                env: None,
            });
        };
        let (line, before) = at.unwrap_or((0, 0));
        self.eval(
            e,
            Cx {
                file,
                within,
                line,
                before,
                steps: steps + 1,
            },
        )
    }

    /// `a::b::c` in Rust.
    fn path(&self, path: &str, cx: Cx) -> Option<Val> {
        let segs: Vec<&str> = path.split("::").filter(|s| !s.is_empty()).collect();
        let (&head, rest) = segs.split_first()?;
        let descend = |v: Val, rest: &[&str]| rest.iter().try_fold(v, |v, s| self.member(&v, s, 0));
        if head == "Self" {
            let t = self.self_type(cx.file, cx.within)?;
            return descend(Val::Class(t), rest);
        }
        if !matches!(head, "crate" | "self" | "super" | "std" | "core" | "alloc")
            && let Some(v @ Val::Class(Ty::Repo(..))) = self.name(head, cx)
        {
            return descend(v, rest);
        }
        let names = self.names(cx.file)?;
        // Inline modules are symbols of the file: `super` inside one is the file itself.
        let mut inline: Vec<&str> = Vec::new();
        if cx.file == self.scope.id {
            for q in scopes(cx.within) {
                if self
                    .scope
                    .symbol_where(q, |s| s.kind == SymbolKind::Module)
                    .is_some()
                {
                    inline.insert(0, q.rsplit('.').next().unwrap_or(q));
                }
            }
        }
        let mut full: Vec<String> = Vec::new();
        let mut segs = &segs[..];
        if head == "super" && !inline.is_empty() {
            while segs.first() == Some(&"super") && inline.pop().is_some() {
                segs = &segs[1..];
            }
            full.push("self".into());
            full.extend(inline.iter().map(|s| s.to_string()));
        } else if let Some(p) = names.paths.get(head) {
            full.extend(p.split("::").map(str::to_string));
            segs = rest;
        }
        full.extend(segs.iter().map(|s| s.to_string()));
        let module_len = match self.table.rust_module(&names.path, &full)? {
            crate::edges::RustModule::File(f, used) => {
                let rest: Vec<&str> = full[used..].iter().map(String::as_str).collect();
                if rest.is_empty() {
                    return Some(Val::Module(f));
                }
                // The longest dotted prefix that is a symbol: inline modules nest names.
                if rest.len() > 1
                    && let Some(s) = self.table.qualified(f, &rest.join("."))
                {
                    return Some(Val::Func(s));
                }
                return descend(Val::Module(f), &rest);
            }
            crate::edges::RustModule::External => full
                .iter()
                .position(|s| s.starts_with(|c: char| c.is_uppercase()))
                .unwrap_or(full.len() - 1)
                .clamp(1, full.len().max(2) - 1),
        };
        if full.len() == 1 {
            return Some(Val::External(full[0].clone(), "*".into()));
        }
        Some(Val::External(
            full[..module_len].join("::"),
            full[module_len..].join("."),
        ))
    }

    // ---- types

    /// The type `self` has inside `within`: the innermost part that names a type. In Rust the
    /// type can be declared in another file than its `impl`.
    fn self_type(&self, file: FileId, within: Option<&str>) -> Option<Ty> {
        scopes(within).find_map(|q| {
            if self
                .table
                .qualified(file, q)
                .is_some_and(|f| f.kind.is_type_like())
            {
                return Some(Ty::Repo(file, q.to_string()));
            }
            let last = q.rsplit('.').next().unwrap_or(q);
            if !last.starts_with(|c: char| c.is_uppercase()) {
                return None;
            }
            self.type_named(file, None, last)
        })
    }

    fn type_named(&self, file: FileId, within: Option<&str>, name: &str) -> Option<Ty> {
        for q in scopes(within) {
            let qn = format!("{q}.{name}");
            if self
                .table
                .qualified(file, &qn)
                .is_some_and(|f| f.kind.is_type_like())
            {
                return Some(Ty::Repo(file, qn));
            }
        }
        if let Some(f) = self.table.local(file, name)
            && f.kind.is_type_like()
        {
            return Some(Ty::Repo(file, f.name));
        }
        let names = self.names(file)?;
        match names.binds.get(name) {
            Some(Binding::File(t, n)) => {
                let lookup = if n == "default" || n == "*" { name } else { n };
                self.table
                    .find_symbol(*t, lookup, 0)
                    .filter(|f| f.kind.is_type_like())
                    .map(|f| Ty::Repo(f.file, f.name))
            }
            Some(Binding::External(m, n)) => Some(Ty::External(m.clone(), n.clone())),
            None => names
                .globs
                .iter()
                .filter(|g| **g != file)
                .find_map(|g| self.table.find_symbol(*g, name, 0))
                .filter(|f| f.kind.is_type_like())
                .map(|f| Ty::Repo(f.file, f.name)),
        }
    }

    /// The one type a type text names, through references, smart pointers and optional
    /// unions. Collections, functions and real unions name none.
    fn named(&self, text: &str, file: FileId, within: Option<&str>, depth: u32) -> Option<Ty> {
        if depth > 6 || text.contains('…') {
            return None;
        }
        let t = strip_refs(text);
        // `Props["store"]`: a member of another type.
        if let Some(base) = t.strip_suffix("\"]")
            && let Some((base, key)) = base.rsplit_once("[\"")
        {
            if let Some(body) = base.strip_prefix('{').and_then(|b| b.strip_suffix('}')) {
                let member = split_top(&body.replace(';', ","))
                    .into_iter()
                    .find_map(|m| {
                        let (n, ty) = m.split_once(':')?;
                        (n.trim()
                            .trim_end_matches('?')
                            .trim_start_matches("readonly ")
                            == key)
                            .then(|| ty.trim().to_string())
                    })?;
                return self.named(&member, file, within, depth + 1);
            }
            let ty = self.named(base, file, within, depth + 1)?;
            return match self.member(&Val::Instance(ty), key, depth + 1)? {
                Val::Of {
                    text, file, within, ..
                } => self.named(&text, file, within.as_deref(), depth + 1),
                Val::Instance(t) => Some(t),
                _ => None,
            };
        }
        let parts = split_union(t);
        if parts.len() > 1 {
            let mut real = parts
                .iter()
                .filter(|p| !matches!(**p, "null" | "undefined" | "None"));
            let one = real.next()?;
            return match real.next() {
                None => self.named(one, file, within, depth + 1),
                Some(_) => None,
            };
        }
        if t.ends_with(']') && !t.starts_with("Optional[") && !t.contains("[") {
            return None;
        }
        let (head, args) = generic(t);
        let last = head.rsplit(['.', ':']).next().unwrap_or(head);
        if matches!(
            last,
            "Arc"
                | "Rc"
                | "Box"
                | "Cow"
                | "MutexGuard"
                | "RwLockReadGuard"
                | "RwLockWriteGuard"
                | "Ref"
                | "RefMut"
                | "Readonly"
                | "Required"
                | "Partial"
                | "NonNullable"
                | "Optional"
                | "Annotated"
                | "Final"
                | "ClassVar"
        ) && !args.is_empty()
        {
            let inner = args.iter().find(|a| !a.starts_with('\''))?;
            return self.named(inner, file, within, depth + 1);
        }
        // Wrappers of other packages that deref to what they hold: `tauri::State<'_, T>`.
        if has(DEREF_OUTSIDE, last)
            && !args.is_empty()
            && self.is_rust()
            && !matches!(self.type_named(file, within, last), Some(Ty::Repo(..)))
        {
            let inner = args.iter().find(|a| !a.starts_with('\''))?;
            return self.named(inner, file, within, depth + 1);
        }
        if t.ends_with("[]") || !head.chars().all(|c| is_word(c) || matches!(c, '.' | ':')) {
            return None;
        }
        if head == "Self" || head == "this" {
            return self.self_type(file, within);
        }
        if head.contains("::") || head.contains('.') {
            let cx = Cx {
                file,
                within,
                line: 0,
                before: 0,
                steps: depth,
            };
            let v = if head.contains("::") {
                self.path(head, cx)?
            } else {
                let (ns, name) = head.rsplit_once('.')?;
                let v = self.name(ns, cx)?;
                self.member(&v, name, 0)?
            };
            return match v {
                Val::Class(t) => Some(t),
                Val::External(m, n) => Some(Ty::External(m, n)),
                _ => None,
            };
        }
        self.type_named(file, within, head)
    }

    fn base_types(&self, file: FileId, ty: &str) -> Vec<Ty> {
        let Some(names) = self.names(file) else {
            return Vec::new();
        };
        let within = ty.rsplit_once('.').map(|x| x.0);
        names
            .extends
            .get(ty)
            .into_iter()
            .flatten()
            .filter_map(|b| self.named(b, file, within, 1))
            .collect()
    }

    /// `v.name`: a method, a field, a member of a module.
    fn member(&self, v: &Val, name: &str, depth: u32) -> Option<Val> {
        if depth > 5 {
            return None;
        }
        match v {
            Val::Of {
                text,
                file,
                within,
                made_by,
                ..
            } => {
                let ty = self.named(text, *file, within.as_deref(), depth);
                if matches!(ty, Some(Ty::External(..)))
                    && self.inner_has(text, *file, within.as_deref(), name)
                {
                    return None;
                }
                if let Some(ty) = ty
                    && let Some(m) = self.member(&Val::Instance(ty), name, depth + 1)
                {
                    return Some(m);
                }
                // A function declared inside the factory that made the value.
                let (f, maker) = made_by.as_ref()?;
                self.table
                    .qualified(*f, &format!("{maker}.{name}"))
                    .filter(|s| s.kind.is_callable())
                    .map(Val::Func)
            }
            Val::Instance(Ty::Repo(file, ty)) | Val::Class(Ty::Repo(file, ty)) => {
                if let Some(m) = self.method(*file, ty, name) {
                    return Some(Val::Func(m));
                }
                let names = self.names(*file)?;
                if let Some(t) = names.fields.get(&format!("{ty}.{name}")) {
                    if t.is_empty() {
                        // A function written inside a constant object: the constant holds it.
                        return self
                            .table
                            .qualified(*file, ty)
                            .filter(|f| !f.kind.is_type_like())
                            .map(Val::Func);
                    }
                    return self.written(t, *file, Some(ty), depth, None);
                }
                // An enum's variant is a value of the enum.
                if matches!(v, Val::Class(_))
                    && name.starts_with(|c: char| c.is_uppercase())
                    && self
                        .table
                        .qualified(*file, ty)
                        .is_some_and(|f| f.kind == SymbolKind::Enum)
                {
                    return Some(Val::Instance(Ty::Repo(*file, ty.clone())));
                }
                self.base_types(*file, ty)
                    .into_iter()
                    .find_map(|b| self.member(&Val::Instance(b), name, depth + 1))
            }
            Val::Module(f) => {
                if let Some(s) = self.table.find_symbol(*f, name, 0) {
                    return if s.kind.is_type_like() {
                        Some(Val::Class(Ty::Repo(s.file, s.name)))
                    } else if s.kind.is_callable() {
                        Some(Val::Func(s))
                    } else {
                        self.module_var(s.file, &s.name, depth)
                            .or(Some(Val::Func(s)))
                    };
                }
                None
            }
            Val::External(m, n)
            | Val::Instance(Ty::External(m, n))
            | Val::Class(Ty::External(m, n)) => Some(Val::External(
                m.clone(),
                if n == "*" {
                    name.to_string()
                } else {
                    format!("{n}.{name}")
                },
            )),
            Val::Func(_) | Val::Loading(_) => None,
        }
    }

    fn field(&self, v: &Val, name: &str) -> Option<Val> {
        let ty = match v {
            Val::Of {
                text, file, within, ..
            } => self.named(text, *file, within.as_deref(), 0)?,
            Val::Instance(t) => t.clone(),
            _ => return None,
        };
        let Ty::Repo(file, ty) = ty else { return None };
        let names = self.names(file)?;
        let t = names.fields.get(&format!("{ty}.{name}"))?;
        self.written(t, file, Some(&ty), 0, None)
    }

    /// A method of a type: in the type's file, or (Rust) in an `impl` in another file that
    /// imports the same type.
    fn method(&self, file: FileId, ty: &str, name: &str) -> Option<Found> {
        let qn = format!("{ty}.{name}");
        if let Some(f) = self.table.qualified(file, &qn) {
            return Some(f).filter(|f| f.kind.is_callable());
        }
        if self.names(file)?.lang != Language::Rust {
            return None;
        }
        let bare = ty.rsplit('.').next().unwrap_or(ty);
        let want = Ty::Repo(file, ty.to_string());
        self.table
            .impls(&format!("{bare}.{name}"))
            .into_iter()
            .find(|f| f.file != file && self.type_named(f.file, None, bare).as_ref() == Some(&want))
    }

    /// What calling `v` gives. `args` is the text between the parentheses, read at `cx`.
    fn call(&self, v: Val, args: &str, cx: Cx) -> Option<Val> {
        let steps = cx.steps;
        match v {
            Val::Func(f) => {
                let names = self.names(f.file)?;
                let text = names.returns.get(&f.name).cloned().unwrap_or_default();
                let env = names
                    .generics
                    .get(&f.name)
                    .and_then(|g| self.bind_generics(g, args, cx));
                // No declared type, one returned expression: `() => import("./x.js")`.
                if text.starts_with('=')
                    && let Some(v) = self.written(&text, f.file, Some(&f.name), steps, None)
                {
                    return Some(v);
                }
                let text = if text.starts_with('=') {
                    String::new()
                } else {
                    text
                };
                Some(Val::Of {
                    text,
                    file: f.file,
                    within: Some(f.name.clone()),
                    made_by: Some((f.file, f.name)),
                    env,
                })
            }
            Val::Class(t) => Some(Val::Instance(t)),
            Val::External(m, n) if self.scope.lang == Language::Rust => {
                let mut segs = n.rsplit('.');
                let (f, ty) = (segs.next().unwrap_or(""), segs.next().unwrap_or(""));
                // A container gives back what was put in, and that is not known here.
                if has(GENERIC_STD, ty) || has(GENERIC_STD, f) || m.ends_with("::mem") {
                    return None;
                }
                // `Command::new()` is a `Command`.
                let makes = ty.starts_with(|c: char| c.is_uppercase())
                    && (matches!(f, "new" | "default" | "builder")
                        || f.starts_with("new_")
                        || f.starts_with("with_")
                        || f.starts_with("from_"));
                if makes {
                    let ty = n[..n.len() - f.len() - 1].to_string();
                    return Some(Val::Instance(Ty::External(m, ty)));
                }
                Some(Val::External(m, n))
            }
            Val::External(..) => Some(v),
            _ => None,
        }
    }

    /// The values a call gives the type parameters of the callee: `T` in
    /// `fn blocking<T>(f: impl FnOnce() -> Result<T>) -> CmdResult<T>` is what the closure
    /// passed as `f` ends with.
    fn bind_generics(&self, generics: &[(String, usize, String)], args: &str, cx: Cx) -> Env {
        let args = split_top(args);
        let mut env: Vec<(String, Val)> = Vec::new();
        for (param, index, pattern) in generics {
            if env.iter().any(|e| &e.0 == param) {
                continue;
            }
            let Some(arg) = args.get(*index).map(|a| a.trim()) else {
                continue;
            };
            let (arg, pattern) = match arg.strip_prefix("|| ") {
                // A closure: the pattern is what the function type gives back.
                Some(tail) => match pattern.split_once("->") {
                    Some((_, gives)) => (tail, gives.trim()),
                    None => continue,
                },
                None => (arg, pattern.as_str()),
            };
            let deeper = Cx {
                steps: cx.steps + 1,
                ..cx
            };
            if let Some(v) = self.eval(arg, deeper)
                && let Some(v) = unify(pattern, self.settle(v), param, 0)
            {
                env.push((param.clone(), v));
            }
        }
        (!env.is_empty()).then(|| Arc::new(env))
    }

    /// A value whose type is a type parameter is the value the call bound to it.
    fn settle(&self, mut v: Val) -> Val {
        for _ in 0..4 {
            let Val::Of {
                text,
                env: Some(env),
                ..
            } = &v
            else {
                break;
            };
            let name = peel(text);
            match env.iter().find(|e| e.0 == name) {
                Some((_, bound)) => v = bound.clone(),
                None => break,
            }
        }
        v
    }

    /// The type text names an outside type that holds a type of the repo, and that type has
    /// a member `name` (`Shared<Engine>` and `Engine::open`): a wrapper can deref to what it
    /// holds, so whose `name` is called is not known. Standard containers never deref.
    fn inner_has(&self, text: &str, file: FileId, within: Option<&str>, name: &str) -> bool {
        if !self.is_rust() {
            return false;
        }
        let (head, args) = generic(strip_refs(text));
        let last = head.rsplit(['.', ':']).next().unwrap_or(head);
        !has(CONTAINERS, last)
            && args.iter().any(|a| match self.named(a, file, within, 3) {
                Some(t @ Ty::Repo(..)) => self.member(&Val::Instance(t), name, 3).is_some(),
                _ => false,
            })
    }

    // ---- expressions

    fn eval(&self, expr: &str, cx: Cx) -> Option<Val> {
        if cx.steps > MAX_STEPS || expr.contains('…') {
            return None;
        }
        let deeper = Cx {
            steps: cx.steps + 1,
            ..cx
        };
        let mut s = expr.trim();
        if s.ends_with("::") {
            return self.path(s, cx);
        }
        loop {
            let t = s.trim_start_matches(['&', '*']).trim_start();
            let t = t.strip_prefix("mut ").unwrap_or(t);
            if t.len() == s.len() {
                break;
            }
            s = t;
        }
        if let Some(e) = s.strip_prefix("await ") {
            return self
                .eval(e, deeper)
                .map(|v| self.settle(through(v, "await")));
        }
        let is_new = s.starts_with("new ");
        let s = s.strip_prefix("new ").unwrap_or(s);
        let (mut v, mut rest) = if s.starts_with('(') {
            let end = close(s)?;
            (self.eval(&s[1..end], deeper)?, &s[end + 1..])
        } else if let Some(spec) = s.strip_prefix("import(\"") {
            let (spec, rest) = spec.split_once("\")")?;
            let file = *self.names(cx.file)?.loads.get(spec)?;
            (Val::Loading(file), rest)
        } else {
            match self.dotted_module(s, cx.file) {
                Some(found) => found,
                None => {
                    let (head, rest) = split_head(s);
                    let v = self.head(&head, cx)?;
                    // `from_str::<Config>(…)`: the caller chose what an outside function gives.
                    let chosen = s[..s.len() - rest.len()].contains("::<");
                    if chosen && matches!(v, Val::External(..)) && self.is_rust() {
                        return None;
                    }
                    (v, rest)
                }
            }
        };
        if is_new {
            let Val::Class(t) = v else { return None };
            v = Val::Instance(t);
            rest = match rest.trim_start() {
                r if r.starts_with('(') => &r[close(r)? + 1..],
                r => r,
            };
        }
        let mut steps = 0;
        loop {
            rest = rest.trim_start();
            steps += 1;
            if steps > 3 * MAX_STEPS {
                return None;
            }
            let Some(c) = rest.chars().next() else {
                return Some(v);
            };
            match c {
                '(' => {
                    let end = close(rest)?;
                    v = self.settle(self.call(v, &rest[1..end], cx)?);
                    rest = &rest[end + 1..];
                }
                '!' => rest = &rest[1..],
                '?' if !rest.starts_with("?.") => {
                    v = self.settle(through(v, "?"));
                    rest = &rest[1..];
                }
                '.' | '?' => {
                    let r = rest.trim_start_matches(['?', '.']).trim_start();
                    let end = r.find(|c: char| !is_word(c)).unwrap_or(r.len());
                    let (name, after) = r.split_at(end);
                    if name.is_empty() {
                        return None;
                    }
                    if name == "await" {
                        v = self.settle(through(v, name));
                        rest = after;
                        continue;
                    }
                    // Generic arguments of a call: `.get::<T>()`.
                    let (after, chosen) = match after.strip_prefix("::") {
                        Some(g) if g.starts_with('<') => (&g[close(g)? + 1..], true),
                        _ => (after, false),
                    };
                    let is_call = after.trim_start().starts_with('(');
                    // `lock()` on a `Mutex<T>` is the standard one, wherever `Mutex` is from.
                    if is_call
                        && self.is_container(&v)
                        && let Some(inner) = std_method(v.clone(), name)
                    {
                        v = self.settle(inner);
                        let a = after.trim_start();
                        rest = &a[close(a)? + 1..];
                        continue;
                    }
                    // A type can have a field and a method of the same name.
                    let field = if is_call { None } else { self.field(&v, name) };
                    if let Some(m) = field.or_else(|| self.member(&v, name, 0)) {
                        if chosen && matches!(m, Val::External(..)) && self.is_rust() {
                            return None;
                        }
                        v = self.settle(m);
                        rest = after;
                    } else if is_call {
                        v = std_method(v, name)?;
                        let a = after.trim_start();
                        rest = &a[close(a)? + 1..];
                    } else {
                        return None;
                    }
                }
                _ => return None,
            }
        }
    }

    /// `pkg.mod` at the start of an expression, after Python's `import pkg.mod`.
    fn dotted_module<'s>(&self, expr: &'s str, file: FileId) -> Option<(Val, &'s str)> {
        let names = self.names(file).filter(|n| n.lang == Language::Python)?;
        let end = expr
            .find(|c: char| !is_word(c) && c != '.')
            .unwrap_or(expr.len());
        let mut path = &expr[..end];
        while path.contains('.') {
            match names.binds.get(path) {
                Some(Binding::File(f, _)) => return Some((Val::Module(*f), &expr[path.len()..])),
                Some(Binding::External(..)) => {
                    let v = Val::External(path.to_string(), "*".into());
                    return Some((v, &expr[path.len()..]));
                }
                None => path = path.rsplit_once('.')?.0,
            }
        }
        None
    }

    /// The name an expression starts with.
    fn head(&self, head: &str, cx: Cx) -> Option<Val> {
        match head {
            "" => return None,
            "this" | "self" => {
                return self.self_type(cx.file, cx.within).map(Val::Instance);
            }
            "Self" | "cls" => return self.self_type(cx.file, cx.within).map(Val::Class),
            "super" => {
                let Ty::Repo(f, t) = self.self_type(cx.file, cx.within)? else {
                    return None;
                };
                return self.base_types(f, &t).into_iter().next().map(Val::Class);
            }
            _ => {}
        }
        if head.contains("::") {
            return self.path(head, cx);
        }
        if cx.file == self.scope.id
            && cx.before > 0
            && let Some((i, t)) = self.scope.var(head, cx.within, cx.line, cx.before)
        {
            let owner = t.owner.as_deref();
            return self.written(&t.ty, cx.file, owner, cx.steps, Some((t.line, i)));
        }
        self.name(head, cx)
            .or_else(|| self.module_var(cx.file, head, cx.steps + 1))
    }
}

// ---- text

/// The name an `=expression` type starts with.
fn head_of(ty: &str) -> Option<&str> {
    let e = ty.strip_prefix('=')?;
    let e = e.trim_start_matches(['(', '&', '*']);
    let e = e.strip_prefix("await ").unwrap_or(e);
    let end = e.find(|c: char| !is_word(c)).unwrap_or(e.len());
    Some(&e[..end])
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '$' | '#')
}

fn is_name(s: &str) -> bool {
    !s.is_empty() && s.chars().all(is_word)
}

/// `path` is the file of module `name`.
fn is_module(path: &str, name: &str) -> bool {
    let (dir, file) = path.rsplit_once('/').unwrap_or(("", path));
    let stem = file.split('.').next().unwrap_or(file);
    stem == name
        || (matches!(stem, "mod" | "__init__" | "lib" | "main")
            && dir.rsplit('/').next() == Some(name))
}

/// The leading name or path (`a::b::C`, generic arguments left out), and the rest.
fn split_head(s: &str) -> (String, &str) {
    let mut head = String::new();
    let mut rest = s;
    loop {
        let end = rest.find(|c: char| !is_word(c)).unwrap_or(rest.len());
        head.push_str(&rest[..end]);
        rest = &rest[end..];
        let Some(r) = rest.strip_prefix("::") else {
            return (head, rest);
        };
        if r.starts_with('<') {
            match close(r) {
                Some(e) => rest = &r[e + 1..],
                None => return (String::new(), rest),
            }
            if !rest.starts_with("::") {
                return (head, rest);
            }
            continue;
        }
        head.push_str("::");
        rest = r;
    }
}

/// Byte index of the bracket that closes the one `s` starts with.
fn close(s: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut prev = ' ';
    for (i, c) in s.char_indices() {
        if let Some(q) = quote {
            if c == q && prev != '\\' {
                quote = None;
            }
            prev = if prev == '\\' && c == '\\' { ' ' } else { c };
            continue;
        }
        match c {
            '"' | '`' => quote = Some(c),
            // A Rust lifetime or char is short; a string in quotes closes later.
            '\'' if s[i + 1..].contains('\'') => quote = Some(c),
            '(' | '[' | '{' => depth += 1,
            '<' if s.starts_with('<') => depth += 1,
            '>' if s.starts_with('<') && prev != '-' && prev != '=' => depth -= 1,
            ')' | ']' | '}' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some(i);
        }
        prev = c;
    }
    None
}

fn strip_refs(t: &str) -> &str {
    let mut t = t.trim();
    loop {
        let before = t.len();
        t = t
            .trim_start_matches(['&', '*', '"'])
            .trim_end_matches('"')
            .trim();
        if t.starts_with('\'')
            && let Some((life, rest)) = t.split_once(' ')
            && !life[1..].contains('\'')
        {
            t = rest;
        }
        t = t.trim_matches('\'');
        for p in ["mut ", "dyn ", "impl ", "readonly ", "const "] {
            t = t.strip_prefix(p).unwrap_or(t);
        }
        if t.starts_with('(') && close(t) == Some(t.len() - 1) && !t.contains("=>") {
            t = &t[1..t.len() - 1];
        }
        t = t.split(" + ").next().unwrap_or(t).trim();
        if t.len() == before {
            return t;
        }
    }
}

/// Parts of a union, at the top level only. A function type is one part.
fn split_union(t: &str) -> Vec<&str> {
    if !t.contains('|') || t.contains("=>") {
        return vec![t];
    }
    let mut parts = Vec::new();
    let (mut depth, mut last) = (0i32, 0);
    for (i, c) in t.char_indices() {
        match c {
            '<' | '(' | '[' | '{' => depth += 1,
            '>' | ')' | ']' | '}' => depth -= 1,
            '|' if depth == 0 => {
                parts.push(t[last..i].trim());
                last = i + 1;
            }
            _ => {}
        }
    }
    parts.push(t[last..].trim());
    parts.retain(|p| !p.is_empty());
    parts
}

/// `Arc<Engine>` or `Optional[Engine]` as the head and its arguments.
fn generic(t: &str) -> (&str, Vec<String>) {
    match t.find(['<', '[']) {
        Some(i) if t.ends_with(['>', ']']) => {
            let head = t[..i].trim().trim_end_matches("::");
            (head, split_top(&t[i + 1..t.len() - 1]))
        }
        _ => (t, Vec::new()),
    }
}

/// `await` and `?` on a value: what is inside the `Promise`, `Result` or `Option`.
fn through(v: Val, op: &str) -> Val {
    if let (Val::Loading(f), "await") = (&v, op) {
        return Val::Module(*f);
    }
    let Val::Of {
        text,
        file,
        within,
        made_by,
        env,
    } = v
    else {
        return v;
    };
    let inner = {
        let (head, args) = generic(strip_refs(&text));
        let last = head.rsplit(['.', ':']).next().unwrap_or(head);
        let opens = match op {
            "await" => matches!(last, "Promise" | "PromiseLike" | "Awaitable" | "Coroutine"),
            // Aliases too: `CmdResult<T>`.
            _ => last == "Option" || last.ends_with("Result"),
        };
        if opens { args.into_iter().next() } else { None }
    };
    Val::Of {
        text: inner.unwrap_or(text),
        file,
        within,
        made_by,
        env,
    }
}

/// Methods of standard types that keep or unwrap the type inside.
fn std_method(v: Val, name: &str) -> Option<Val> {
    let Val::Of {
        text,
        file,
        within,
        made_by,
        env,
    } = v
    else {
        // A value of a repo type: only the methods every type can derive.
        return matches!(name, "clone" | "as_ref" | "as_mut" | "to_owned" | "borrow").then_some(v);
    };
    let (head, args) = generic(strip_refs(&text));
    let last = head.rsplit(['.', ':']).next().unwrap_or(head);
    let first = args.first().cloned();
    let array = strip_refs(&text).strip_suffix("[]").map(str::to_string);
    let next = match (last, name) {
        (
            "Option" | "Result",
            "unwrap" | "expect" | "unwrap_or" | "unwrap_or_else" | "unwrap_or_default",
        ) => first?,
        (
            "Option" | "Result",
            "as_ref" | "as_mut" | "as_deref" | "as_deref_mut" | "cloned" | "copied" | "take" | "ok"
            | "ok_or" | "ok_or_else" | "map_err" | "context" | "with_context" | "or_else"
            | "filter",
        ) => format!("Option<{}>", first?),
        (
            "Mutex" | "RwLock" | "RefCell",
            "lock" | "read" | "write" | "borrow" | "borrow_mut" | "get_mut",
        ) => first?,
        ("OnceLock" | "OnceCell" | "LazyLock", "get") => format!("Option<{}>", first?),
        ("OnceLock" | "OnceCell", "get_or_init") => first?,
        ("Vec" | "VecDeque", "first" | "last" | "pop" | "get" | "pop_front" | "pop_back") => {
            format!("Option<{}>", first?)
        }
        ("HashMap" | "BTreeMap", "get" | "get_mut" | "remove") => {
            format!("Option<{}>", args.get(1)?)
        }
        ("Map" | "ReadonlyMap" | "WeakMap", "get") => args.get(1)?.clone(),
        (_, "find" | "at" | "pop" | "shift") if array.is_some() => array?,
        ("Option" | "Result" | "Vec" | "HashMap", "clone" | "to_owned") => text,
        ("Option" | "Result" | "Vec" | "HashMap" | "Promise", _) => return None,
        (_, "clone" | "as_ref" | "as_mut" | "unwrap" | "expect" | "to_owned" | "borrow") => text,
        _ => return None,
    };
    Some(Val::Of {
        text: next,
        file,
        within,
        made_by,
        env,
    })
}

/// Standard types and functions that hold or pass on a value of a type the caller chose.
const GENERIC_STD: &[&str] = &[
    "Arc", "Rc", "Box", "Cow", "Cell", "RefCell", "Mutex", "RwLock", "Option", "Result", "Some",
    "Ok", "Err", "Vec", "VecDeque", "HashMap", "HashSet", "BTreeMap", "BTreeSet", "OnceLock",
    "OnceCell", "LazyLock", "Lazy", "Pin", "Weak", "Default", "From", "Into", "Iterator",
];

/// Types that deref to what they hold, beside those `named` always opens.
const DEREF_OUTSIDE: &[&str] = &[
    "State",
    "Data",
    "Lazy",
    "LazyLock",
    "Pin",
    "ManuallyDrop",
    "Extension",
    "Json",
];

/// Types whose own methods `std_method` knows.
const CONTAINERS: &[&str] = &[
    "Option", "Result", "Mutex", "RwLock", "RefCell", "OnceLock", "OnceCell", "LazyLock", "Vec",
    "VecDeque", "HashMap", "BTreeMap",
];

fn has(list: &[&str], x: &str) -> bool {
    list.contains(&x)
}

/// The name a type text comes down to through references and smart pointers.
fn peel(text: &str) -> &str {
    let mut t = strip_refs(text);
    for _ in 0..6 {
        let Some(open) = t.find('<').filter(|_| t.ends_with('>')) else {
            break;
        };
        let head = t[..open].trim_end_matches("::");
        let last = head.rsplit(['.', ':']).next().unwrap_or(head);
        if !matches!(
            last,
            "Arc"
                | "Rc"
                | "Box"
                | "Cow"
                | "MutexGuard"
                | "RwLockReadGuard"
                | "RwLockWriteGuard"
                | "Ref"
                | "RefMut"
        ) {
            break;
        }
        let inner = &t[open + 1..t.len() - 1];
        // A lifetime comes first: `Cow<'a, T>`.
        let inner = match inner.split_once(',') {
            Some((l, rest)) if l.trim_start().starts_with('\'') => rest,
            _ => inner,
        };
        t = strip_refs(inner);
    }
    t
}

/// The value a type parameter stands for, when a value of type `pattern` is `v`:
/// `Result<T>` against a value of type `Result<Arc<Engine>>` gives a value of type
/// `Arc<Engine>`.
fn unify(pattern: &str, v: Val, param: &str, depth: u32) -> Option<Val> {
    let p = strip_refs(pattern);
    if p == param {
        return Some(v);
    }
    if depth > 4 {
        return None;
    }
    let Val::Of {
        text,
        file,
        within,
        made_by,
        env,
    } = v
    else {
        return None;
    };
    let (ph, pa) = generic(p);
    let (vh, va) = generic(strip_refs(&text));
    let last = |h: &str| h.rsplit(['.', ':']).next().unwrap_or(h).to_string();
    let (ph, vh) = (last(ph), last(vh));
    // Aliases of `Result` keep the value first: `CmdResult<T>`.
    if ph != vh && !(ph.ends_with("Result") && vh.ends_with("Result")) {
        return None;
    }
    let word = |t: &str| t.split(|c: char| !is_word(c)).any(|w| w == param);
    let at = pa.iter().position(|a| word(a))?;
    let inner = Val::Of {
        text: va.get(at)?.clone(),
        file,
        within,
        made_by,
        env,
    };
    unify(&pa[at], inner, param, depth + 1)
}

/// The name a type text starts with, to show for a call that leads nowhere.
fn type_label(text: &str) -> Option<String> {
    let t = strip_refs(text);
    if split_union(t).len() > 1 || t.contains("=>") || t.contains("\"]") {
        return None;
    }
    if t.ends_with("[]") {
        return Some("Array".into());
    }
    let (head, _) = generic(t);
    let last = head.rsplit(['.', ':']).next().unwrap_or(head);
    (is_name(last) && last.len() > 1).then(|| last.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_heads_and_brackets() {
        assert_eq!(split_head("a.b()"), ("a".into(), ".b()"));
        assert_eq!(split_head("a::B::<T>::new(x)"), ("a::B::new".into(), "(x)"));
        assert_eq!(split_head("f::<T>(x)"), ("f".into(), "(x)"));
        assert_eq!(close("(a, \")\", b).c"), Some(10));
        assert_eq!(close("<A<B>, fn() -> C>()"), Some(16));
    }

    #[test]
    fn reads_type_texts() {
        assert_eq!(strip_refs("&'a mut Store<T>"), "Store<T>");
        assert_eq!(strip_refs("&(dyn Provider + Send)"), "Provider");
        assert_eq!(generic("Arc<Engine>"), ("Arc", vec!["Engine".to_string()]));
        assert_eq!(split_union("Foo<A | B> | null"), ["Foo<A | B>", "null"]);
        assert_eq!(type_label("Vec<String>").as_deref(), Some("Vec"));
        assert_eq!(type_label("(a: Foo) => void"), None);
    }
}
