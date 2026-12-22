//! What a call reaches: one resolver for the edge table and for stories.
//!
//! A call is a name and the text of its receiver (`self.index.read().get`). The receiver is
//! read as a chain of names, fields and calls, and each step is looked up in what the
//! extractors recorded: declared types of parameters, fields and variables, return types,
//! base classes, imports. A step that leads nowhere ends the search: nothing is matched by
//! bare name across the repo.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use iso_core::{
    CallFact, Confidence, FileFacts, FileId, ImportKind, Language, SymbolFact, SymbolId,
    SymbolKind, TypeFact, TypeFactKind,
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
}

impl Names {
    pub(crate) fn new(
        path: &str,
        lang: Language,
        types: &[TypeFact],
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
        };
        for i in imports {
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
        let names = Arc::new(Names::new(path, lang, &facts.types, imports));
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
    },
    Instance(Ty),
    /// The type itself: static methods, constructors.
    Class(Ty),
    Module(FileId),
    Func(Found),
    External(String, String),
}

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
            return match self.function(name, cx) {
                Some(v) => self.callee(v, None),
                None => unknown,
            };
        };
        let Some(v) = self.eval(recv, cx) else {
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
            } => {
                let ty = self.named(&text, file, within.as_deref(), 0);
                match ty {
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
        let v = self
            .name(name, cx)
            .filter(|v| matches!(v, Val::Func(_) | Val::Class(_) | Val::External(..)));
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
            } => {
                let ty = self.named(text, *file, within.as_deref(), depth);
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
            Val::Func(_) => None,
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

    fn call(&self, v: Val) -> Option<Val> {
        match v {
            Val::Func(f) => {
                let names = self.names(f.file)?;
                let text = names.returns.get(&f.name).cloned().unwrap_or_default();
                Some(Val::Of {
                    text,
                    file: f.file,
                    within: Some(f.name.clone()),
                    made_by: Some((f.file, f.name)),
                })
            }
            Val::Class(t) => Some(Val::Instance(t)),
            Val::External(..) => Some(v),
            _ => None,
        }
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
            return self.eval(e, deeper).map(|v| through(v, "await"));
        }
        let is_new = s.starts_with("new ");
        let s = s.strip_prefix("new ").unwrap_or(s);
        let (mut v, mut rest) = if s.starts_with('(') {
            let end = close(s)?;
            (self.eval(&s[1..end], deeper)?, &s[end + 1..])
        } else {
            match self.dotted_module(s, cx.file) {
                Some(found) => found,
                None => {
                    let (head, rest) = split_head(s);
                    (self.head(&head, cx)?, rest)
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
                    v = self.call(v)?;
                    rest = &rest[close(rest)? + 1..];
                }
                '!' => rest = &rest[1..],
                '?' if !rest.starts_with("?.") => {
                    v = through(v, "?");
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
                        v = through(v, name);
                        rest = after;
                        continue;
                    }
                    // Generic arguments of a call: `.get::<T>()`.
                    let after = match after.strip_prefix("::") {
                        Some(g) if g.starts_with('<') => &g[close(g)? + 1..],
                        _ => after,
                    };
                    let is_call = after.trim_start().starts_with('(');
                    // A type can have a field and a method of the same name.
                    let field = if is_call { None } else { self.field(&v, name) };
                    if let Some(m) = field.or_else(|| self.member(&v, name, 0)) {
                        v = m;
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
    let Val::Of {
        text,
        file,
        within,
        made_by,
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
    }
}

/// Methods of standard types that keep or unwrap the type inside.
fn std_method(v: Val, name: &str) -> Option<Val> {
    let Val::Of {
        text,
        file,
        within,
        made_by,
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
        ("Option" | "Result" | "Vec" | "HashMap" | "Promise", _) => return None,
        (_, "clone" | "as_ref" | "as_mut" | "unwrap" | "expect" | "to_owned" | "borrow") => text,
        _ => return None,
    };
    Some(Val::Of {
        text: next,
        file,
        within,
        made_by,
    })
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
