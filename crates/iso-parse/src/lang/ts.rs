//! TypeScript and TSX extractor. Owned by workstream B (see CONTRACTS.md).
//!
//! One implementation serves TS, TSX, JS and JSX (`js.rs` delegates here). It is a single
//! recursive pass over the tree with a small context (enclosing symbol, enclosing callable,
//! type position) plus a pre-pass over the top-level statements that collects file-level
//! bindings for references.

use std::collections::HashSet;
use std::path::Path;
use std::rc::Rc;

use iso_core::{
    CallFact, CommandFact, FileFacts, FlowUnit, ImportFact, ImportKind, ImportedName, Language,
    RefFact, SymbolFact, SymbolKind, TypeFactKind, hash64,
};
use tree_sitter::Node;

use crate::Extractor;
use crate::flow::js::{JsFlow, js_flow, string_value};
use crate::util::{TypeFacts, clip, short};

pub struct TsExtractor {
    pub lang: Language,
}
pub static TS: TsExtractor = TsExtractor {
    lang: Language::TypeScript,
};
pub static TSX: TsExtractor = TsExtractor {
    lang: Language::Tsx,
};

impl Extractor for TsExtractor {
    fn language(&self) -> Language {
        self.lang
    }
    fn extract(&self, path: &Path, source: &str, tree: &tree_sitter::Tree) -> FileFacts {
        extract_facts(self.lang, path, source, tree)
    }
    fn flow_units(&self, _path: &Path, source: &str, tree: &tree_sitter::Tree) -> Vec<FlowUnit> {
        crate::flow::js::flow_units(self.lang, source, tree)
    }
}

/// Facts for one TS/TSX/JS/JSX file.
pub fn extract_facts(
    lang: Language,
    _path: &Path,
    src: &str,
    tree: &tree_sitter::Tree,
) -> FileFacts {
    let Some(jf) = js_flow(lang) else {
        return FileFacts::default();
    };
    crate::util::with_stack_for(crate::util::tree_depth(tree), || facts(jf, src, tree))
}

fn facts(jf: &'static JsFlow, src: &str, tree: &tree_sitter::Tree) -> FileFacts {
    let root = tree.root_node();
    let mut ex = Ex {
        src,
        jf,
        facts: FileFacts {
            has_errors: root.has_error(),
            ..FileFacts::default()
        },
        bindings: HashSet::new(),
        shadow: Vec::new(),
        seen_symbols: HashSet::new(),
        seen_refs: HashSet::new(),
        export_names: Vec::new(),
        private_members: HashSet::new(),
        export_only: HashSet::new(),
        types: TypeFacts::default(),
        reassigned: None,
        invokers: Vec::new(),
        depth: 0,
    };
    ex.collect_bindings(root);
    let cx = Cx {
        top: true,
        ..Cx::default()
    };
    // Error recovery can wrap a run of statements in an ERROR node; the declarations inside are
    // still top-level, so flatten top-level ERROR nodes instead of losing them.
    let mut stack: Vec<tree_sitter::Node> = children(root)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    while let Some(st) = stack.pop() {
        if st.is_error() {
            stack.extend(children(st).collect::<Vec<_>>().into_iter().rev());
            continue;
        }
        ex.visit(st, &cx);
    }
    // `export { a, b as c }`, `export default a` and CommonJS `module.exports = { a }` mark
    // earlier declarations exported, and with a class its public members.
    let names = std::mem::take(&mut ex.export_names);
    let marked: HashSet<String> = ex
        .facts
        .symbols
        .iter()
        .filter(|s| s.parent.is_none() && names.contains(&s.name.as_str()))
        .map(|s| s.qualified_name.clone())
        .collect();
    for s in &mut ex.facts.symbols {
        let member_of_marked = s.kind == SymbolKind::Method
            && s.parent.as_ref().is_some_and(|p| marked.contains(p))
            && !ex.private_members.contains(&s.qualified_name);
        if (s.parent.is_none() && marked.contains(&s.qualified_name)) || member_of_marked {
            s.exported = true;
        }
    }
    ex.facts.types = std::mem::take(&mut ex.types).finish(&ex.facts.calls);
    ex.facts
}

#[derive(Clone, Default)]
struct Cx {
    /// Qualified-name prefix for nested symbols.
    container: Option<Rc<str>>,
    /// Innermost enclosing symbol (refs come from it).
    symbol: Option<Rc<str>>,
    /// Innermost enclosing function or method (calls come from it).
    callable: Option<Rc<str>>,
    /// Statement level of the file or of a namespace body.
    top: bool,
    in_type: bool,
}

impl Cx {
    fn nested(&self) -> Cx {
        Cx {
            top: false,
            ..self.clone()
        }
    }
    fn typed(&self) -> Cx {
        Cx {
            top: false,
            in_type: true,
            ..self.clone()
        }
    }
    fn inside(&self, qn: &Rc<str>, callable: bool) -> Cx {
        Cx {
            container: Some(qn.clone()),
            symbol: Some(qn.clone()),
            callable: if callable {
                Some(qn.clone())
            } else {
                self.callable.clone()
            },
            top: false,
            in_type: false,
        }
    }
}

struct Ex<'s> {
    src: &'s str,
    jf: &'static JsFlow,
    facts: FileFacts,
    /// Names bound at file level: import locals and top-level declarations.
    bindings: HashSet<&'s str>,
    /// Local bindings (parameters, local variables) that hide file-level names.
    shadow: Vec<&'s str>,
    seen_symbols: HashSet<(String, SymbolKind)>,
    seen_refs: HashSet<(Option<Rc<str>>, &'s str, bool)>,
    export_names: Vec<&'s str>,
    /// Class members that stay unexported when their class is exported later.
    private_members: HashSet<String>,
    /// Identifier nodes that only name an export (CommonJS `module.exports = { a }`); they
    /// mark the binding and are not references.
    export_only: HashSet<usize>,
    types: TypeFacts,
    /// Names assigned again after their declaration, anywhere in the file. Read on the first
    /// `let x = f` that needs it.
    reassigned: Option<HashSet<&'s str>>,
    /// Names that send a Tauri command when called with its name: `invoke` loaded inside a
    /// function, and local wrappers of it (`const call = (cmd, args) => invoke(cmd, args)`).
    /// With the index of the binding in `shadow`, or `usize::MAX` at file level.
    invokers: Vec<(&'s str, usize)>,
    /// Current `visit` recursion depth (see [`crate::util::MAX_VISIT_DEPTH`]).
    depth: usize,
}

/// Named, non-comment children.
fn children<'t>(n: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    crate::flow::named(n)
}

fn has_token(n: Node, tok: &str) -> bool {
    let mut c = n.walk();
    n.children(&mut c)
        .any(|ch| !ch.is_named() && ch.kind() == tok)
}

fn is_lambda(n: Node) -> bool {
    matches!(
        n.kind(),
        "arrow_function" | "function_expression" | "function" | "generator_function"
    )
}

fn join(prefix: &Option<Rc<str>>, name: &str) -> String {
    match prefix {
        Some(p) => format!("{p}.{name}"),
        None => name.to_string(),
    }
}

/// A module of Tauri's JavaScript API that exports `invoke`.
fn is_tauri_api(spec: &str) -> bool {
    matches!(
        spec,
        "@tauri-apps/api" | "@tauri-apps/api/core" | "@tauri-apps/api/tauri"
    )
}

/// A type text that is a function type: `(x: T) => U`, `<T>(x: T) => U`, `typeof run`.
fn is_function_type(ty: &str) -> bool {
    let t = ty.trim_start();
    (t.contains("=>") && (t.starts_with('(') || t.starts_with('<'))) || t.starts_with("typeof ")
}

/// JSDoc text without markers.
fn jsdoc(text: &str) -> Option<String> {
    if !text.starts_with("/**") || text == "/**/" {
        return None;
    }
    let inner = text
        .strip_prefix("/**")
        .unwrap_or(text)
        .strip_suffix("*/")
        .unwrap_or(text);
    let lines: Vec<&str> = inner
        .lines()
        .map(|l| {
            let l = l.trim();
            let l = l.strip_prefix('*').unwrap_or(l);
            l.strip_prefix(' ').unwrap_or(l).trim_end()
        })
        .collect();
    let start = lines.iter().position(|l| !l.is_empty())?;
    let end = lines.iter().rposition(|l| !l.is_empty())?;
    Some(lines[start..=end].join("\n"))
}

impl<'s> Ex<'s> {
    fn text(&self, n: Node) -> &'s str {
        &self.src[n.byte_range()]
    }

    fn doc_for(&self, outer: Node) -> Option<String> {
        let mut prev = outer.prev_sibling();
        // Decorators sit between a class member's doc comment and the member.
        while let Some(p) = prev {
            if p.kind() == "decorator" {
                prev = p.prev_sibling();
                continue;
            }
            break;
        }
        let p = prev?;
        if p.kind() != "comment" {
            return None;
        }
        jsdoc(self.text(p))
    }

    /// Declaration text from `outer`'s start up to `body` (or the whole node).
    fn signature(&self, outer: Node, body: Option<Node>) -> String {
        let end = body.map(|b| b.start_byte()).unwrap_or(outer.end_byte());
        let s = &self.src[outer.start_byte()..end.max(outer.start_byte())];
        let s = s.trim_end();
        let s = s.strip_suffix(';').unwrap_or(s);
        short(s, 200)
    }

    #[allow(clippy::too_many_arguments)]
    fn add_symbol(
        &mut self,
        name: &str,
        qn: &str,
        kind: SymbolKind,
        outer: Node,
        signature: String,
        exported: bool,
        func: Option<Node>,
        parent: Option<&Rc<str>>,
    ) -> bool {
        if !self.seen_symbols.insert((qn.to_string(), kind)) {
            return false;
        }
        let (is_async, params) = match func {
            Some(f) => (has_token(f, "async"), self.jf.param_labels(f, self.src)),
            None => (false, Vec::new()),
        };
        self.facts.symbols.push(SymbolFact {
            name: name.to_string(),
            qualified_name: qn.to_string(),
            kind,
            start_line: crate::util::line(outer),
            end_line: crate::util::end_line(outer),
            signature,
            doc: self.doc_for(outer),
            exported,
            is_async,
            params,
            parent: parent.map(|p| p.to_string()),
            body_hash: hash64(self.text(outer).as_bytes()),
        });
        true
    }

    // -------------------------------------------------------------------------------
    // Pre-pass: file-level bindings.

    fn collect_bindings(&mut self, root: Node) {
        for st in children(root) {
            self.collect_stmt_bindings(st);
        }
    }

    fn collect_stmt_bindings(&mut self, st: Node) {
        let decl = match st.kind() {
            "export_statement" => match st.child_by_field_name("declaration") {
                Some(d) => d,
                None => return,
            },
            "ambient_declaration" => match children(st).next() {
                Some(d) => d,
                None => return,
            },
            "expression_statement" => match children(st).next() {
                Some(d) if d.kind() == "internal_module" => d,
                _ => return,
            },
            _ => st,
        };
        match decl.kind() {
            "import_statement" => {
                let mut stack = vec![decl];
                while let Some(n) = stack.pop() {
                    match n.kind() {
                        "import_specifier" => {
                            if let Some(l) = n
                                .child_by_field_name("alias")
                                .or_else(|| n.child_by_field_name("name"))
                            {
                                self.bindings.insert(self.text(l));
                            }
                        }
                        "string" => {}
                        "identifier" => {
                            self.bindings.insert(self.text(n));
                        }
                        _ => stack.extend(children(n)),
                    }
                }
            }
            "lexical_declaration" | "variable_declaration" => {
                for d in children(decl).filter(|d| d.kind() == "variable_declarator") {
                    if let Some(name) = d.child_by_field_name("name") {
                        self.pattern_names(name, &mut |s: &mut Self, n| {
                            s.bindings.insert(n);
                        });
                    }
                }
            }
            "function_declaration"
            | "generator_function_declaration"
            | "function_signature"
            | "class_declaration"
            | "abstract_class_declaration"
            | "interface_declaration"
            | "type_alias_declaration"
            | "enum_declaration"
            | "internal_module" => {
                if let Some(name) = decl.child_by_field_name("name") {
                    let t = self.text(name);
                    let t = t.split('.').next().unwrap_or(t);
                    self.bindings.insert(t);
                }
            }
            _ => {}
        }
    }

    /// Every identifier a binding pattern binds.
    fn pattern_names(&mut self, pat: Node, f: &mut impl FnMut(&mut Self, &'s str)) {
        match pat.kind() {
            "identifier" | "shorthand_property_identifier_pattern" => {
                let t = self.text(pat);
                f(self, t);
            }
            "pair_pattern" => {
                if let Some(v) = pat.child_by_field_name("value") {
                    self.pattern_names(v, f);
                }
            }
            "assignment_pattern" | "object_assignment_pattern" => {
                if let Some(l) = pat.child_by_field_name("left") {
                    self.pattern_names(l, f);
                }
            }
            "object_pattern" | "array_pattern" | "rest_pattern" => {
                for c in children(pat) {
                    self.pattern_names(c, f);
                }
            }
            _ => {}
        }
    }

    fn shadow_pattern(&mut self, pat: Node) {
        self.pattern_names(pat, &mut |s: &mut Self, n| s.shadow.push(n));
    }

    /// Leave a scope: forget the local names bound since `mark`.
    fn unshadow(&mut self, mark: usize) {
        self.shadow.truncate(mark);
        self.invokers.retain(|e| e.1 == usize::MAX || e.1 < mark);
    }

    // -------------------------------------------------------------------------------
    // Tauri commands.

    /// Calling `name` with a command's name sends that command.
    fn is_invoker(&self, name: &str) -> bool {
        let local = self.shadow.iter().rposition(|n| *n == name);
        match self.invokers.iter().rev().find(|e| e.0 == name) {
            // The binding that is an invoker is the one in sight.
            Some(&(_, at)) if at != usize::MAX => local == Some(at),
            Some(_) => local.is_none(),
            None => {
                local.is_none()
                    && self.facts.imports.iter().any(|i| {
                        i.kind == ImportKind::Static
                            && is_tauri_api(&i.specifier)
                            && i.names
                                .iter()
                                .any(|n| n.name == "invoke" && n.local() == name)
                    })
            }
        }
    }

    /// `f` only passes its first parameter on to an invoker: `(cmd, args) => invoke(cmd, args)`.
    fn wraps_invoker(&self, f: Node) -> bool {
        let first = f
            .child_by_field_name("parameter")
            .or_else(|| {
                let p = children(f.child_by_field_name("parameters")?).next()?;
                p.child_by_field_name("pattern").or(Some(p))
            })
            .filter(|p| p.kind() == "identifier");
        let (Some(first), Some(body)) = (first, f.child_by_field_name("body")) else {
            return false;
        };
        let mut e = body;
        if e.kind() == "statement_block" {
            let mut st = children(e);
            match (st.next(), st.next()) {
                (Some(one), None) => match children(one).next() {
                    Some(v)
                        if matches!(one.kind(), "return_statement" | "expression_statement") =>
                    {
                        e = v
                    }
                    _ => return false,
                },
                _ => return false,
            }
        }
        while matches!(e.kind(), "await_expression" | "parenthesized_expression") {
            match children(e).next() {
                Some(v) => e = v,
                None => return false,
            }
        }
        if e.kind() != "call_expression" {
            return false;
        }
        let callee = e.child_by_field_name("function");
        let arg = e
            .child_by_field_name("arguments")
            .and_then(|a| children(a).next());
        // The parameter hides an outer invoker of the same name while the body is read.
        matches!((callee, arg), (Some(c), Some(a))
            if c.kind() == "identifier"
                && a.kind() == "identifier"
                && self.text(a) == self.text(first)
                && self.text(c) != self.text(first)
                && self.is_invoker(self.text(c)))
    }

    /// A declarator that makes its name an invoker: a wrapper, or
    /// `const { invoke } = await import("@tauri-apps/api/core")`. `top`: at file level.
    fn note_invoker(&mut self, d: Node, top: bool) {
        let (Some(name), Some(value)) = (
            d.child_by_field_name("name"),
            d.child_by_field_name("value"),
        ) else {
            return;
        };
        let mut names: Vec<&'s str> = Vec::new();
        if name.kind() == "identifier" && is_lambda(value) && self.wraps_invoker(value) {
            names.push(self.text(name));
        } else if name.kind() == "object_pattern"
            && value.kind() == "await_expression"
            && let Some(call) = children(value).next()
            && call.kind() == "call_expression"
            && call
                .child_by_field_name("function")
                .is_some_and(|f| f.kind() == "import")
            && self.literal_arg(call).is_some_and(is_tauri_api)
        {
            for p in children(name) {
                match p.kind() {
                    "shorthand_property_identifier_pattern" if self.text(p) == "invoke" => {
                        names.push("invoke")
                    }
                    "pair_pattern" => {
                        let key = p.child_by_field_name("key").map(|k| self.text(k));
                        let v = p.child_by_field_name("value");
                        if let (Some("invoke"), Some(v)) =
                            (key, v.filter(|v| v.kind() == "identifier"))
                        {
                            names.push(self.text(v));
                        }
                    }
                    _ => {}
                }
            }
        }
        for n in names {
            let at = if top {
                Some(usize::MAX)
            } else {
                self.shadow.iter().rposition(|x| *x == n)
            };
            if let Some(at) = at {
                self.invokers.push((n, at));
            }
        }
    }

    // -------------------------------------------------------------------------------
    // Main pass.

    fn visit_children(&mut self, n: Node, cx: &Cx) {
        for c in children(n) {
            self.visit(c, cx);
        }
    }

    fn visit(&mut self, n: Node, cx: &Cx) {
        if self.depth >= crate::util::MAX_VISIT_DEPTH {
            return;
        }
        self.depth += 1;
        self.visit_node(n, cx);
        self.depth -= 1;
    }

    fn visit_node(&mut self, n: Node, cx: &Cx) {
        match n.kind() {
            "comment" | "html_comment" | "hash_bang_line" => {}
            "import_statement" => self.import_statement(n),
            "export_statement" => self.export_statement(n, cx),
            "function_declaration"
            | "generator_function_declaration"
            | "class_declaration"
            | "abstract_class_declaration"
            | "interface_declaration"
            | "type_alias_declaration"
            | "enum_declaration"
            | "lexical_declaration"
            | "variable_declaration"
            | "internal_module"
            | "module"
            | "ambient_declaration" => self.declaration(n, n, false, cx),
            "expression_statement" if cx.top => {
                self.commonjs_exports(n);
                for c in children(n) {
                    if c.kind() == "internal_module" {
                        self.declaration(c, n, false, cx);
                    } else {
                        self.visit(c, &cx.nested());
                    }
                }
            }
            "call_expression" | "new_expression" => {
                self.call(n, cx);
                self.visit_children(n, &cx.nested());
            }
            "identifier" | "shorthand_property_identifier" => {
                self.reference(n, cx.in_type, cx);
            }
            "type_identifier" => self.reference(n, true, cx),
            "arrow_function" | "function_expression" | "function" | "generator_function" => {
                self.function_inside(n, &cx.nested());
            }
            "method_definition" => self.function_inside(n, &cx.nested()),
            "variable_declarator" => self.declarator(n, &cx.nested()),
            "catch_clause" => {
                let mark = self.shadow.len();
                if let Some(p) = n.child_by_field_name("parameter") {
                    self.shadow_pattern(p);
                }
                for c in children(n) {
                    if Some(c) != n.child_by_field_name("parameter") {
                        self.visit(c, &cx.nested());
                    }
                }
                self.unshadow(mark);
            }
            "for_in_statement" => {
                let left = n.child_by_field_name("left");
                let declares = n.child_by_field_name("kind").is_some();
                for c in children(n) {
                    if declares && Some(c) == left {
                        self.shadow_pattern(c);
                    } else {
                        self.visit(c, &cx.nested());
                    }
                }
            }
            "type_annotation"
            | "type_arguments"
            | "type_parameters"
            | "implements_clause"
            | "extends_type_clause"
            | "type_predicate_annotation"
            | "asserts_annotation"
            | "opting_type_annotation"
            | "omitting_type_annotation"
            | "adding_type_annotation" => self.visit_children(n, &cx.typed()),
            "type_parameter" => {
                let name = n.child_by_field_name("name");
                for c in children(n) {
                    if Some(c) != name {
                        self.visit(c, &cx.typed());
                    }
                }
            }
            "as_expression" | "satisfies_expression" => {
                for (i, c) in children(n).enumerate() {
                    if i == 0 {
                        self.visit(c, &cx.nested());
                    } else {
                        self.visit(c, &cx.typed());
                    }
                }
            }
            "class" => {
                // Class expression: walk its members like a class body without symbols.
                let name = n.child_by_field_name("name");
                for c in children(n) {
                    if Some(c) != name {
                        self.visit(c, &cx.nested());
                    }
                }
            }
            _ => self.visit_children(n, &cx.nested()),
        }
    }

    fn reference(&mut self, n: Node, type_position: bool, cx: &Cx) {
        let name = self.text(n);
        if !self.bindings.contains(name)
            || self.shadow.contains(&name)
            || self.export_only.contains(&n.id())
        {
            return;
        }
        if self
            .seen_refs
            .insert((cx.symbol.clone(), name, type_position))
        {
            self.facts.refs.push(RefFact {
                from: cx.symbol.as_deref().map(str::to_string),
                name: name.to_string(),
                type_position,
                line: crate::util::line(n),
            });
        }
    }

    /// Parameters, type parameters, return type and body of a function-like node.
    fn function_inside(&mut self, f: Node, cx: &Cx) {
        let mark = self.shadow.len();
        let name = f.child_by_field_name("name");
        // `load().then((value) => …)`: the callback gets what the promise holds.
        let settled = self.then_value(f);
        if let Some(p) = f.child_by_field_name("parameter") {
            self.shadow_pattern(p);
            let at = (crate::util::line(f), crate::util::end_line(f));
            self.bind(p, settled.clone(), cx, at);
        }
        for c in children(f) {
            if Some(c) == name && f.kind() != "method_definition" {
                continue;
            }
            match c.kind() {
                "formal_parameters" => self.parameters(c, cx, settled.as_deref()),
                _ if f.child_by_field_name("parameter") == Some(c) => {}
                _ => self.visit(c, cx),
            }
        }
        self.unshadow(mark);
    }

    /// For the first callback of `promise.then(…)`: `=` and the awaited promise.
    fn then_value(&self, f: Node) -> Option<String> {
        let args = f.parent().filter(|p| p.kind() == "arguments")?;
        if children(args).next() != Some(f) {
            return None;
        }
        let call = args.parent().filter(|c| c.kind() == "call_expression")?;
        let callee = call
            .child_by_field_name("function")
            .filter(|c| c.kind() == "member_expression")?;
        if self.text(callee.child_by_field_name("property")?) != "then" {
            return None;
        }
        let ty = self.value_type(callee.child_by_field_name("object")?)?;
        (ty.starts_with('=') && ty.len() <= 150).then(|| format!("{ty}.await"))
    }

    /// The promises of `await Promise.all([a, b])`, in order.
    fn all_of<'t>(&self, v: Node<'t>) -> Option<Vec<Node<'t>>> {
        let call = (v.kind() == "await_expression")
            .then(|| children(v).next())
            .flatten()
            .filter(|c| c.kind() == "call_expression")?;
        let f = call.child_by_field_name("function")?;
        if self.text(f) != "Promise.all" {
            return None;
        }
        let mut args = children(call.child_by_field_name("arguments")?);
        let list = args.next().filter(|a| a.kind() == "array")?;
        args.next().is_none().then(|| children(list).collect())
    }

    /// Type text of a `type_annotation` (or a bare type), whitespace collapsed.
    fn type_text(&self, t: Node) -> String {
        clip(self.text(t).trim_start_matches(':'), 160)
    }

    /// Type facts for the names a pattern binds. `ty` is the type of the whole value, or `=`
    /// and an expression; a destructured name gets the type of that member.
    fn bind(&mut self, pat: Node, ty: Option<String>, cx: &Cx, at: (u32, u32)) {
        let owner = cx.callable.as_deref().map(str::to_string);
        match pat.kind() {
            "identifier" => self.types.var_or_bound(owner, self.text(pat), ty, at),
            // `[a, { b }]`: nothing is known about the members of a list.
            "array_pattern" => {
                for c in children(pat) {
                    self.bind(c, None, cx, at);
                }
            }
            "rest_pattern" => {
                if let Some(c) = children(pat).next() {
                    self.bind(c, None, cx, at);
                }
            }
            "assignment_pattern" => {
                if let Some(l) = pat.child_by_field_name("left") {
                    self.bind(l, ty, cx, at);
                }
            }
            "object_pattern" => {
                for c in children(pat) {
                    let (key, target) = match c.kind() {
                        "shorthand_property_identifier_pattern" => (Some(c), c),
                        "pair_pattern" => match c.child_by_field_name("value") {
                            Some(v) => (c.child_by_field_name("key"), v),
                            None => continue,
                        },
                        "object_assignment_pattern" => match c.child_by_field_name("left") {
                            Some(l) => (Some(l), l),
                            None => continue,
                        },
                        _ => continue,
                    };
                    let member = ty.as_deref().zip(key).map(|(t, k)| {
                        let k = self.text(k);
                        if t.starts_with('=') {
                            format!("{t}.{k}")
                        } else {
                            format!("{t}[\"{k}\"]")
                        }
                    });
                    if target.kind() == "shorthand_property_identifier_pattern" {
                        let name = self.text(target);
                        self.types.var(owner.clone(), name, member, at);
                    } else {
                        self.bind(target, member, cx, at);
                    }
                }
            }
            _ => {
                let mut names = Vec::new();
                self.pattern_names(pat, &mut |_: &mut Self, n| names.push(n));
                for n in names {
                    self.types.var(owner.clone(), n, None, at);
                }
            }
        }
    }

    /// The type of an initializer: `Foo` for `new Foo()` and `x as Foo`, else `=` and the
    /// expression.
    fn value_type(&self, v: Node) -> Option<String> {
        match v.kind() {
            "new_expression" => {
                let c = v.child_by_field_name("constructor")?;
                return matches!(c.kind(), "identifier" | "member_expression")
                    .then(|| clip(self.text(c), 160));
            }
            "as_expression" | "satisfies_expression" => {
                let t = children(v).nth(1)?;
                let ty = self.type_text(t);
                // A cast that names no type keeps the value: `run as (x: T) => U` is `run`.
                if is_function_type(&ty) || matches!(ty.as_str(), "const" | "unknown" | "any") {
                    return self.value_type(children(v).next()?);
                }
                return Some(ty);
            }
            "parenthesized_expression" => return self.value_type(children(v).next()?),
            // `override ?? start`: one or the other. Each side is kept when it is simple.
            "binary_expression"
                if v.child_by_field_name("operator")
                    .is_some_and(|o| matches!(o.kind(), "??" | "||")) =>
            {
                let side = |n: Option<Node>| -> Option<String> {
                    let mut out = String::new();
                    self.simple(n?, &mut out, 0)?;
                    Some(out)
                };
                let left = side(v.child_by_field_name("left"));
                let right = side(v.child_by_field_name("right"));
                let out = match (left, right) {
                    (Some(l), Some(r)) => format!("={l} ?? {r}"),
                    (None, Some(r)) => format!("=_ ?? {r}"),
                    _ => return None,
                };
                return (out.len() <= 160).then_some(out);
            }
            _ => {}
        }
        let mut out = String::from("=");
        self.simple(v, &mut out, 0)?;
        (out.len() <= 160).then_some(out)
    }

    /// `name` is assigned somewhere in the file after it was declared (`x = …`, `x += …`,
    /// `x++`, `[x, y] = …`, `for (x of …)`). `at` is any node of the file.
    fn is_reassigned(&mut self, at: Node, name: &str) -> bool {
        if self.reassigned.is_none() {
            let mut root = at;
            while let Some(p) = root.parent() {
                root = p;
            }
            let mut set: HashSet<&'s str> = HashSet::new();
            let mut stack = vec![root];
            while let Some(n) = stack.pop() {
                let target = match n.kind() {
                    "assignment_expression" | "augmented_assignment_expression" => {
                        n.child_by_field_name("left")
                    }
                    "update_expression" => n.child_by_field_name("argument"),
                    "for_in_statement" if n.child_by_field_name("kind").is_none() => {
                        n.child_by_field_name("left")
                    }
                    _ => None,
                };
                // Names a pattern binds; `a.b = …` binds none.
                let mut pats: Vec<Node> = target.into_iter().collect();
                while let Some(p) = pats.pop() {
                    match p.kind() {
                        "identifier" | "shorthand_property_identifier_pattern" => {
                            set.insert(self.text(p));
                        }
                        "member_expression" | "subscript_expression" => {}
                        "pair_pattern" => pats.extend(p.child_by_field_name("value")),
                        "assignment_pattern" | "object_assignment_pattern" => {
                            pats.extend(p.child_by_field_name("left"))
                        }
                        _ => pats.extend(children(p)),
                    }
                }
                stack.extend(children(n));
            }
            self.reassigned = Some(set);
        }
        self.reassigned.as_ref().is_some_and(|s| s.contains(name))
    }

    /// An expression of names, members and calls, without arguments.
    fn simple(&self, e: Node, out: &mut String, depth: u32) -> Option<()> {
        if depth > 10 {
            return None;
        }
        match e.kind() {
            "identifier" | "this" => out.push_str(self.text(e)),
            "member_expression" => {
                self.simple(e.child_by_field_name("object")?, out, depth + 1)?;
                out.push('.');
                out.push_str(self.text(e.child_by_field_name("property")?));
            }
            "call_expression" => {
                let f = e.child_by_field_name("function")?;
                if f.kind() == "import" {
                    // `=import("./x.js")`: the module it loads.
                    out.push_str(&self.import_text(e)?[1..]);
                } else {
                    self.simple(f, out, depth + 1)?;
                    out.push_str("()");
                }
            }
            "await_expression" => {
                self.simple(children(e).next()?, out, depth + 1)?;
                out.push_str(".await");
            }
            "parenthesized_expression" | "non_null_expression" => {
                self.simple(children(e).next()?, out, depth + 1)?
            }
            _ => return None,
        }
        Some(())
    }

    /// What a function returns: its declared type, or for a function that only returns one
    /// expression (`const load = () => import("./x.js")`) `=` and that expression.
    fn returns(&mut self, f: Node, qn: &str) {
        if let Some(r) = f.child_by_field_name("return_type") {
            let ty = self.type_text(r);
            let ln = crate::util::line(r);
            self.types.member(TypeFactKind::Returns, qn, "", &ty, ln);
            return;
        }
        let Some(body) = f.child_by_field_name("body") else {
            return;
        };
        let value = if body.kind() == "statement_block" {
            let mut st = children(body);
            match (st.next(), st.next()) {
                (Some(r), None) if r.kind() == "return_statement" => children(r).next(),
                _ => None,
            }
        } else {
            Some(body)
        };
        let Some(value) = value else { return };
        let ty = match self.import_text(value) {
            Some(t) => Some(t),
            // A generator or an async function returns something else than its expression.
            None if has_token(f, "async") || has_token(f, "*") => None,
            None => self
                .value_type(value)
                .filter(|t| t.starts_with('='))
                .filter(|t| !self.binds_param(f, crate::util::head_name(&t[1..]))),
        };
        if let Some(ty) = ty {
            let ln = crate::util::line(value);
            self.types.member(TypeFactKind::Returns, qn, "", &ty, ln);
        }
    }

    /// A parameter of `f` is called `name`.
    fn binds_param(&self, f: Node, name: &str) -> bool {
        let params = f
            .child_by_field_name("parameters")
            .or_else(|| f.child_by_field_name("parameter"));
        let mut stack: Vec<Node> = params.into_iter().collect();
        while let Some(n) = stack.pop() {
            match n.kind() {
                "identifier" | "shorthand_property_identifier_pattern" => {
                    if self.text(n) == name {
                        return true;
                    }
                }
                "type_annotation" => {}
                _ => stack.extend(children(n)),
            }
        }
        false
    }

    /// `=import("./x.js")` for `import("./x.js")`, awaited or not: the module it loads.
    fn import_text(&self, mut e: Node) -> Option<String> {
        while matches!(e.kind(), "await_expression" | "parenthesized_expression") {
            e = children(e).next()?;
        }
        let is_import = e.kind() == "call_expression"
            && e.child_by_field_name("function")
                .is_some_and(|f| f.kind() == "import");
        let spec = is_import.then(|| self.literal_arg(e)).flatten()?;
        (spec.len() <= 140 && !spec.contains(['"', '(', ')']))
            .then(|| format!("=import(\"{spec}\")"))
    }

    /// Fields of an interface body or an object type.
    fn type_members(&mut self, body: Node, qn: &str) {
        for m in children(body).filter(|m| m.kind() == "property_signature") {
            if let (Some(n), Some(t)) =
                (m.child_by_field_name("name"), m.child_by_field_name("type"))
            {
                let (name, ty) = (self.text(n), self.type_text(t));
                let ln = crate::util::line(m);
                self.types.member(TypeFactKind::Field, qn, name, &ty, ln);
            }
        }
    }

    /// `first` is what the first parameter holds when it has no declared type.
    fn parameters(&mut self, list: Node, cx: &Cx, first: Option<&str>) {
        let f = list.parent().unwrap_or(list);
        let at = (crate::util::line(f), crate::util::end_line(f));
        for (i, p) in children(list).enumerate() {
            if let Some(pat) = p.child_by_field_name("pattern") {
                let ty = p
                    .child_by_field_name("type")
                    .map(|t| self.type_text(t))
                    .or_else(|| first.filter(|_| i == 0).map(str::to_string));
                if f.kind() == "method_definition"
                    && children(p).any(|c| c.kind() == "accessibility_modifier")
                    && let (Some(ty), Some((class, _))) =
                        (&ty, cx.callable.as_deref().and_then(|q| q.rsplit_once('.')))
                {
                    let name = self.text(pat);
                    self.types
                        .member(TypeFactKind::Field, class, name, ty, at.0);
                }
                self.bind(pat, ty, cx, at);
            } else {
                self.bind(p, None, cx, at);
            }
            match p.kind() {
                "required_parameter" | "optional_parameter" => {
                    let pat = p.child_by_field_name("pattern");
                    for c in children(p) {
                        if Some(c) == pat {
                            self.shadow_pattern(c);
                        } else {
                            self.visit(c, cx);
                        }
                    }
                }
                "assignment_pattern" => {
                    if let Some(l) = p.child_by_field_name("left") {
                        self.shadow_pattern(l);
                    }
                    if let Some(r) = p.child_by_field_name("right") {
                        self.visit(r, cx);
                    }
                }
                "identifier" | "object_pattern" | "array_pattern" | "rest_pattern" => {
                    self.shadow_pattern(p)
                }
                _ => self.visit(p, cx),
            }
        }
    }

    fn declarator(&mut self, d: Node, cx: &Cx) {
        let name = d.child_by_field_name("name");
        if let Some(n) = name {
            self.variable_type(d, n, cx);
        }
        for c in children(d) {
            if Some(c) == name {
                if !cx.top {
                    self.shadow_pattern(c);
                }
            } else {
                self.visit(c, &cx.nested());
            }
        }
        self.note_invoker(d, cx.top);
    }

    /// `const api = { open, close: shut }` at top level: each member stands for a function
    /// declared or imported elsewhere, or (with no type) one written in place.
    fn object_members(&mut self, owner: &str, mut value: Node) {
        while matches!(
            value.kind(),
            "as_expression" | "satisfies_expression" | "parenthesized_expression"
        ) {
            match children(value).next() {
                Some(v) => value = v,
                None => return,
            }
        }
        if value.kind() != "object" {
            return;
        }
        for p in children(value) {
            let (key, target) = match p.kind() {
                "shorthand_property_identifier" => (p, p),
                "pair" => match (p.child_by_field_name("key"), p.child_by_field_name("value")) {
                    (Some(k), Some(v)) if v.kind() == "identifier" => (k, v),
                    (Some(k), Some(v))
                        if matches!(
                            v.kind(),
                            "arrow_function" | "function_expression" | "generator_function"
                        ) =>
                    {
                        let key = self.text(k);
                        let ln = crate::util::line(p);
                        self.types.member(TypeFactKind::Field, owner, key, "", ln);
                        continue;
                    }
                    _ => continue,
                },
                "method_definition" => {
                    if let Some(k) = p.child_by_field_name("name") {
                        let key = self.text(k);
                        let ln = crate::util::line(p);
                        self.types.member(TypeFactKind::Field, owner, key, "", ln);
                    }
                    continue;
                }
                _ => continue,
            };
            let (key, target) = (self.text(key), self.text(target));
            if target != "undefined" {
                let ty = format!("={target}");
                let ln = crate::util::line(p);
                self.types.member(TypeFactKind::Field, owner, key, &ty, ln);
            }
        }
    }

    fn variable_type(&mut self, d: Node, name: Node, cx: &Cx) {
        if cx.callable.is_none()
            && name.kind() == "identifier"
            && let Some(v) = d.child_by_field_name("value")
        {
            self.object_members(self.text(name), v);
        }
        let ty = match d.child_by_field_name("type") {
            Some(t) => Some(self.type_text(t)),
            None => d
                .child_by_field_name("value")
                .and_then(|v| self.value_type(v)),
        };
        let scope = d.parent().and_then(|p| p.parent()).unwrap_or(d);
        let at = (crate::util::line(d), crate::util::end_line(scope));
        // `const [a, { b }] = await Promise.all([x(), import("./y.js")])`: each name gets its
        // own promise's value.
        if name.kind() == "array_pattern"
            && d.child_by_field_name("type").is_none()
            && let Some(all) = d.child_by_field_name("value").and_then(|v| self.all_of(v))
        {
            for (pat, value) in children(name).zip(all) {
                let ty = self
                    .value_type(value)
                    .filter(|t| t.starts_with('=') && t.len() <= 150)
                    .map(|t| format!("{t}.await"));
                self.bind(pat, ty, cx, at);
            }
            return;
        }
        // `let run = start`: `run` stands for `start` only while nothing assigns it again.
        let is_const = d.parent().is_some_and(|p| {
            p.child_by_field_name("kind")
                .is_some_and(|k| k.kind() == "const")
        });
        if !is_const
            && name.kind() == "identifier"
            && ty
                .as_deref()
                .is_some_and(|t| t.starts_with('=') && !t.contains('('))
            && self.is_reassigned(d, self.text(name))
        {
            let owner = cx.callable.as_deref().map(str::to_string);
            return self.types.var_unknown(owner, self.text(name), at);
        }
        self.bind(name, ty, cx, at);
    }

    fn declaration(&mut self, decl: Node, outer: Node, exported: bool, cx: &Cx) {
        let kind = decl.kind();
        let name_node = decl.child_by_field_name("name");
        match kind {
            "function_declaration" | "generator_function_declaration" => {
                let Some(nn) = name_node else {
                    return self.function_inside(decl, &cx.nested());
                };
                let name = self.text(nn);
                let qn: Rc<str> = Rc::from(join(&cx.container, name));
                let sig = self.signature(outer, decl.child_by_field_name("body"));
                self.add_symbol(
                    name,
                    &qn,
                    SymbolKind::Function,
                    outer,
                    sig,
                    exported,
                    Some(decl),
                    cx.container.as_ref(),
                );
                self.returns(decl, &qn);
                self.function_inside(decl, &cx.inside(&qn, true));
            }
            "class_declaration" | "abstract_class_declaration" if cx.top => {
                let name = name_node.map(|n| self.text(n)).unwrap_or("default");
                self.class(decl, outer, name, exported, cx);
            }
            "interface_declaration" | "type_alias_declaration" | "enum_declaration" if cx.top => {
                let Some(nn) = name_node else {
                    return self.visit_children(decl, &cx.nested());
                };
                let name = self.text(nn);
                let qn: Rc<str> = Rc::from(join(&cx.container, name));
                let (sk, body) = match kind {
                    "interface_declaration" => {
                        (SymbolKind::Interface, decl.child_by_field_name("body"))
                    }
                    "enum_declaration" => (SymbolKind::Enum, decl.child_by_field_name("body")),
                    _ => (SymbolKind::Type, None),
                };
                let sig = self.signature(outer, body);
                self.add_symbol(
                    name,
                    &qn,
                    sk,
                    outer,
                    sig,
                    exported,
                    None,
                    cx.container.as_ref(),
                );
                let members = match sk {
                    SymbolKind::Interface => body,
                    SymbolKind::Type => decl
                        .child_by_field_name("value")
                        .filter(|v| v.kind() == "object_type"),
                    _ => None,
                };
                if let Some(b) = members {
                    self.type_members(b, &qn);
                }
                let inner = if sk == SymbolKind::Enum {
                    cx.inside(&qn, false)
                } else {
                    Cx {
                        in_type: true,
                        ..cx.inside(&qn, false)
                    }
                };
                for c in children(decl) {
                    if Some(c) != name_node {
                        self.visit(c, &inner);
                    }
                }
            }
            "class_declaration"
            | "abstract_class_declaration"
            | "interface_declaration"
            | "type_alias_declaration"
            | "enum_declaration" => {
                let inner = if matches!(kind, "interface_declaration" | "type_alias_declaration") {
                    cx.typed()
                } else {
                    cx.nested()
                };
                for c in children(decl) {
                    if Some(c) != name_node {
                        self.visit(c, &inner);
                    }
                }
            }
            "lexical_declaration" | "variable_declaration" => {
                self.variables(decl, outer, exported, cx)
            }
            "internal_module" | "module" => {
                let body = decl.child_by_field_name("body");
                let named_ns = name_node.filter(|n| n.kind() != "string");
                let inner = match (named_ns, cx.top) {
                    (Some(nn), true) => {
                        let name = self.text(nn);
                        let qn: Rc<str> = Rc::from(join(&cx.container, name));
                        let sig = self.signature(outer, body);
                        self.add_symbol(
                            name,
                            &qn,
                            SymbolKind::Module,
                            outer,
                            sig,
                            exported,
                            None,
                            cx.container.as_ref(),
                        );
                        Cx {
                            top: true,
                            ..cx.inside(&qn, false)
                        }
                    }
                    _ => Cx {
                        top: cx.top,
                        ..cx.nested()
                    },
                };
                if let Some(b) = body {
                    for st in children(b) {
                        self.visit(st, &inner);
                    }
                }
            }
            "ambient_declaration" => {
                for c in children(decl) {
                    match c.kind() {
                        "function_signature" => self.visit_children(c, &cx.nested()),
                        _ => self.visit(c, cx),
                    }
                }
            }
            _ => self.visit(decl, cx),
        }
    }

    fn variables(&mut self, decl: Node, outer: Node, exported: bool, cx: &Cx) {
        let declarators: Vec<Node> = children(decl)
            .filter(|d| d.kind() == "variable_declarator")
            .collect();
        let single = declarators.len() == 1;
        let is_const = decl
            .child_by_field_name("kind")
            .is_some_and(|k| k.kind() == "const");
        for d in declarators {
            let name = d.child_by_field_name("name");
            let value = d.child_by_field_name("value");
            let span = if single { outer } else { d };
            let simple_name = name.filter(|n| n.kind() == "identifier");
            if cx.top
                && let (Some(nn), Some(v)) = (simple_name, value)
                && is_lambda(v)
            {
                let nm = self.text(nn);
                let qn: Rc<str> = Rc::from(join(&cx.container, nm));
                let sig = if single {
                    self.signature(outer, v.child_by_field_name("body"))
                } else {
                    self.signature(d, v.child_by_field_name("body"))
                };
                self.add_symbol(
                    nm,
                    &qn,
                    SymbolKind::Function,
                    span,
                    sig,
                    exported,
                    Some(v),
                    cx.container.as_ref(),
                );
                self.returns(v, &qn);
                if let Some(t) = d.child_by_field_name("type") {
                    self.visit(t, &cx.inside(&qn, false));
                }
                self.function_inside(v, &cx.inside(&qn, true));
                self.note_invoker(d, true);
                continue;
            }
            if cx.top
                && exported
                && let Some(nn) = simple_name
            {
                let nm = self.text(nn);
                let qn: Rc<str> = Rc::from(join(&cx.container, nm));
                let kind = if is_const {
                    SymbolKind::Constant
                } else {
                    SymbolKind::Variable
                };
                let head_end = value.map(|v| v.start_byte()).unwrap_or(d.end_byte());
                let start = if single {
                    outer.start_byte()
                } else {
                    d.start_byte()
                };
                let mut sig = self.src[start..head_end]
                    .trim_end()
                    .trim_end_matches('=')
                    .trim_end()
                    .to_string();
                if let Some(v) = value {
                    let vt = short(self.text(v), 200);
                    if vt.chars().count() <= 60 {
                        sig = format!("{sig} = {vt}");
                    }
                }
                self.add_symbol(
                    nm,
                    &qn,
                    kind,
                    span,
                    short(&sig, 200),
                    exported,
                    None,
                    cx.container.as_ref(),
                );
                self.variable_type(d, nn, cx);
                let inner = cx.inside(&qn, false);
                for c in children(d) {
                    if Some(c) != name {
                        self.visit(c, &inner);
                    }
                }
                continue;
            }
            self.declarator(
                d,
                &Cx {
                    top: cx.top,
                    ..cx.nested()
                },
            );
        }
    }

    fn class(&mut self, decl: Node, outer: Node, name: &str, exported: bool, cx: &Cx) {
        let qn: Rc<str> = Rc::from(join(&cx.container, name));
        let body = decl.child_by_field_name("body");
        let sig = self.signature(outer, body);
        self.add_symbol(
            name,
            &qn,
            SymbolKind::Class,
            outer,
            sig,
            exported,
            None,
            cx.container.as_ref(),
        );
        let ccx = cx.inside(&qn, false);
        let name_node = decl.child_by_field_name("name");
        for c in children(decl) {
            if Some(c) == name_node || Some(c) == body {
                continue;
            }
            if c.kind() == "class_heritage" {
                self.extends(c, &qn);
            }
            self.visit(c, &ccx);
        }
        let Some(body) = body else {
            return;
        };
        for m in children(body) {
            match m.kind() {
                "method_definition" => {
                    let Some(mn) = m.child_by_field_name("name") else {
                        self.visit(m, &ccx);
                        continue;
                    };
                    if mn.kind() == "computed_property_name" {
                        self.visit(mn, &ccx);
                    }
                    let mname = self.text(mn);
                    let mqn: Rc<str> = Rc::from(format!("{qn}.{mname}"));
                    let private = mname.starts_with('#') || self.is_private(m);
                    if private {
                        self.private_members.insert(mqn.to_string());
                    }
                    let sig = self.signature(m, m.child_by_field_name("body"));
                    self.add_symbol(
                        mname,
                        &mqn,
                        SymbolKind::Method,
                        m,
                        sig,
                        exported && !private,
                        Some(m),
                        Some(&qn),
                    );
                    self.returns(m, &mqn);
                    self.function_inside(m, &ccx.inside(&mqn, true));
                }
                "public_field_definition" | "field_definition" => {
                    let value = m.child_by_field_name("value");
                    let fname = m
                        .child_by_field_name("name")
                        .or_else(|| m.child_by_field_name("property"));
                    if let (Some(v), Some(fname)) = (value, fname)
                        && is_lambda(v)
                    {
                        let mname = self.text(fname);
                        let mqn: Rc<str> = Rc::from(format!("{qn}.{mname}"));
                        let private = mname.starts_with('#') || self.is_private(m);
                        if private {
                            self.private_members.insert(mqn.to_string());
                        }
                        let sig = self.signature(m, v.child_by_field_name("body"));
                        self.add_symbol(
                            mname,
                            &mqn,
                            SymbolKind::Method,
                            m,
                            sig,
                            exported && !private,
                            Some(v),
                            Some(&qn),
                        );
                        self.returns(v, &mqn);
                        for c in children(m) {
                            if c == v {
                                self.function_inside(v, &ccx.inside(&mqn, true));
                            } else if Some(c) != Some(fname) {
                                self.visit(c, &ccx);
                            }
                        }
                    } else {
                        let ty = match m.child_by_field_name("type") {
                            Some(t) => Some(self.type_text(t)),
                            None => value.and_then(|v| self.value_type(v)),
                        };
                        if let (Some(n), Some(ty)) = (fname, ty) {
                            let (name, ln) = (self.text(n), crate::util::line(m));
                            self.types.member(TypeFactKind::Field, &qn, name, &ty, ln);
                        }
                        for c in children(m) {
                            if Some(c) != fname
                                || fname.is_some_and(|f| f.kind() == "computed_property_name")
                            {
                                self.visit(c, &ccx);
                            }
                        }
                    }
                }
                _ => self.visit(m, &ccx),
            }
        }
    }

    /// The base class: `extends Base` (TypeScript wraps it in a clause, JavaScript does not).
    fn extends(&mut self, heritage: Node, qn: &str) {
        for c in children(heritage) {
            let base = match c.kind() {
                "extends_clause" => c.child_by_field_name("value"),
                "identifier" | "member_expression" => Some(c),
                _ => None,
            };
            if let Some(b) = base {
                let (ty, ln) = (clip(self.text(b), 160), crate::util::line(b));
                self.types.member(TypeFactKind::Extends, qn, "", &ty, ln);
            }
        }
    }

    /// `module.exports = x`, `module.exports = { a, b: c }`, `exports.a = b` and
    /// `module.exports.a = b` at top level mark the named declarations exported.
    fn commonjs_exports(&mut self, st: Node) {
        let Some(a) = children(st).find(|c| c.kind() == "assignment_expression") else {
            return;
        };
        let (Some(left), Some(right)) = (
            a.child_by_field_name("left"),
            a.child_by_field_name("right"),
        ) else {
            return;
        };
        let target = self.text(left);
        let whole = target == "module.exports";
        let member = left.kind() == "member_expression"
            && left
                .child_by_field_name("object")
                .is_some_and(|o| matches!(self.text(o), "exports" | "module.exports"));
        if !whole && !member {
            return;
        }
        match right.kind() {
            "identifier" => self.export_only(right),
            "object" if whole => {
                for p in children(right) {
                    match p.kind() {
                        "shorthand_property_identifier" => self.export_only(p),
                        "pair" => {
                            if let Some(v) = p
                                .child_by_field_name("value")
                                .filter(|v| v.kind() == "identifier")
                            {
                                self.export_only(v);
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn export_only(&mut self, n: Node) {
        self.export_names.push(self.text(n));
        self.export_only.insert(n.id());
    }

    fn is_private(&self, m: Node) -> bool {
        children(m).any(|c| c.kind() == "accessibility_modifier" && self.text(c) == "private")
    }

    fn export_statement(&mut self, n: Node, cx: &Cx) {
        let type_only = has_token(n, "type");
        if let Some(source) = n.child_by_field_name("source") {
            let mut names = Vec::new();
            for c in children(n) {
                match c.kind() {
                    "export_clause" => {
                        for s in children(c).filter(|s| s.kind() == "export_specifier") {
                            let Some(nm) = s.child_by_field_name("name") else {
                                continue;
                            };
                            let alias = s.child_by_field_name("alias").map(|a| self.text(a));
                            let name = self.text(nm).trim_matches(['"', '\'']).to_string();
                            names.push(ImportedName {
                                alias: alias.filter(|a| *a != name).map(str::to_string),
                                name,
                                type_only: type_only || has_token(s, "type"),
                            });
                        }
                    }
                    "namespace_export" => {
                        let alias = children(c).next().map(|a| self.text(a).to_string());
                        names.push(ImportedName {
                            name: "*".into(),
                            alias,
                            type_only,
                        });
                    }
                    _ => {}
                }
            }
            if names.is_empty() && has_token(n, "*") {
                names.push(ImportedName {
                    name: "*".into(),
                    alias: None,
                    type_only,
                });
            }
            self.facts.imports.push(ImportFact {
                specifier: string_value(source, self.src).to_string(),
                kind: ImportKind::Reexport,
                names,
                type_only,
                line: crate::util::line(n),
            });
            return;
        }
        if let Some(decl) = n.child_by_field_name("declaration") {
            return self.declaration(decl, n, true, cx);
        }
        let is_default = has_token(n, "default");
        for c in children(n) {
            match c.kind() {
                "export_clause" => {
                    for s in children(c).filter(|s| s.kind() == "export_specifier") {
                        // An export clause is not a use: it only marks the binding.
                        if let Some(nm) = s.child_by_field_name("name") {
                            self.export_names.push(self.text(nm));
                        }
                    }
                }
                "identifier" if is_default => self.export_names.push(self.text(c)),
                _ if is_default && is_lambda(c) && cx.top => {
                    let qn: Rc<str> = Rc::from(join(&cx.container, "default"));
                    let sig = self.signature(n, c.child_by_field_name("body"));
                    self.add_symbol(
                        "default",
                        &qn,
                        SymbolKind::Function,
                        n,
                        sig,
                        true,
                        Some(c),
                        cx.container.as_ref(),
                    );
                    self.returns(c, &qn);
                    self.function_inside(c, &cx.inside(&qn, true));
                }
                "class" if is_default && cx.top => {
                    let name = c
                        .child_by_field_name("name")
                        .map(|nn| self.text(nn))
                        .unwrap_or("default");
                    self.class(c, n, name, true, cx);
                }
                _ => self.visit(c, &cx.nested()),
            }
        }
    }

    fn import_statement(&mut self, n: Node) {
        let type_only = has_token(n, "type");
        let mut names = Vec::new();
        let mut kind = ImportKind::Static;
        let mut source = n.child_by_field_name("source");
        for c in children(n) {
            match c.kind() {
                "import_clause" => {
                    for part in children(c) {
                        match part.kind() {
                            "identifier" => names.push(ImportedName {
                                name: "default".into(),
                                alias: Some(self.text(part).to_string()),
                                type_only,
                            }),
                            "namespace_import" => {
                                if let Some(id) = children(part).next() {
                                    names.push(ImportedName {
                                        name: "*".into(),
                                        alias: Some(self.text(id).to_string()),
                                        type_only,
                                    });
                                }
                            }
                            "named_imports" => {
                                for s in children(part).filter(|s| s.kind() == "import_specifier") {
                                    let Some(nm) = s.child_by_field_name("name") else {
                                        continue;
                                    };
                                    let name = self.text(nm).trim_matches(['"', '\'']).to_string();
                                    let alias = s
                                        .child_by_field_name("alias")
                                        .map(|a| self.text(a))
                                        .filter(|a| *a != name)
                                        .map(str::to_string);
                                    names.push(ImportedName {
                                        name,
                                        alias,
                                        type_only: type_only || has_token(s, "type"),
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                }
                "import_require_clause" => {
                    kind = ImportKind::Require;
                    source = c.child_by_field_name("source");
                    if let Some(id) = children(c).find(|x| x.kind() == "identifier") {
                        names.push(ImportedName {
                            name: "*".into(),
                            alias: Some(self.text(id).to_string()),
                            type_only,
                        });
                    }
                }
                _ => {}
            }
        }
        let Some(source) = source else {
            return;
        };
        self.facts.imports.push(ImportFact {
            specifier: string_value(source, self.src).to_string(),
            kind,
            names,
            type_only,
            line: crate::util::line(n),
        });
    }

    /// The single string-literal argument of a call, if that is all it has.
    fn literal_arg(&self, call: Node) -> Option<&'s str> {
        let args = call.child_by_field_name("arguments")?;
        let mut it = children(args);
        let first = it.next()?;
        let ok = match first.kind() {
            "string" => true,
            "template_string" => children(first).all(|c| c.kind() == "string_fragment"),
            _ => false,
        };
        ok.then(|| string_value(first, self.src))
    }

    fn call(&mut self, n: Node, cx: &Cx) {
        let is_new = n.kind() == "new_expression";
        let callee = if is_new {
            n.child_by_field_name("constructor")
        } else {
            n.child_by_field_name("function")
        };
        let Some(callee) = callee else {
            return;
        };
        if !is_new {
            if callee.kind() == "import" {
                if let Some(spec) = self.literal_arg(n) {
                    // Only an awaited import gives the module; without it the name is a promise.
                    let names = n
                        .parent()
                        .filter(|p| p.kind() == "await_expression")
                        .map_or_else(Vec::new, |p| self.module_names(p));
                    self.facts.imports.push(ImportFact {
                        specifier: spec.to_string(),
                        kind: ImportKind::Dynamic,
                        names,
                        type_only: false,
                        line: crate::util::line(n),
                    });
                }
                return;
            }
            if callee.kind() == "identifier"
                && self.text(callee) == "require"
                && !self.shadow.contains(&"require")
                && let Some(spec) = self.literal_arg(n)
            {
                let names = self.module_names(n);
                self.facts.imports.push(ImportFact {
                    specifier: spec.to_string(),
                    kind: ImportKind::Require,
                    names,
                    type_only: false,
                    line: crate::util::line(n),
                });
                return;
            }
        }
        let (name, receiver) = match callee.kind() {
            "identifier" | "super" | "this" => (self.text(callee).to_string(), None),
            "member_expression" => {
                let Some(p) = callee.child_by_field_name("property") else {
                    return;
                };
                let recv = callee
                    .child_by_field_name("object")
                    .map(|o| short(self.text(o), 200));
                (self.text(p).to_string(), recv)
            }
            "subscript_expression" => {
                let Some(idx) = callee
                    .child_by_field_name("index")
                    .filter(|i| i.kind() == "string")
                else {
                    return;
                };
                let recv = callee
                    .child_by_field_name("object")
                    .map(|o| short(self.text(o), 200));
                (string_value(idx, self.src).to_string(), recv)
            }
            // `(routed ? sendRouted : send)(…)` calls one of the two: each is a possible call.
            "parenthesized_expression" if !is_new => {
                let choice = children(callee)
                    .next()
                    .filter(|c| c.kind() == "ternary_expression");
                let sides = choice.into_iter().flat_map(|c| {
                    [
                        c.child_by_field_name("consequence"),
                        c.child_by_field_name("alternative"),
                    ]
                });
                for side in sides.flatten() {
                    let (name, receiver) = match side.kind() {
                        "identifier" => (self.text(side).to_string(), None),
                        "member_expression" => {
                            let (Some(p), Some(o)) = (
                                side.child_by_field_name("property"),
                                side.child_by_field_name("object"),
                            ) else {
                                continue;
                            };
                            (self.text(p).to_string(), Some(short(self.text(o), 200)))
                        }
                        _ => continue,
                    };
                    self.facts.calls.push(CallFact {
                        caller: cx.callable.as_deref().map(str::to_string),
                        callee: short(self.text(side), 200),
                        name,
                        receiver,
                        line: crate::util::line(side),
                    });
                }
                return;
            }
            _ => return,
        };
        let text = short(self.text(callee), 200);
        // `invoke("open_repo", …)`: a command sent by its name.
        if !is_new
            && receiver.is_none()
            && callee.kind() == "identifier"
            && let Some(first) = n
                .child_by_field_name("arguments")
                .and_then(|a| children(a).next())
            && (first.kind() == "string"
                || (first.kind() == "template_string"
                    && children(first).all(|c| c.kind() == "string_fragment")))
            && self.is_invoker(&name)
        {
            self.facts.commands.push(CommandFact {
                name: string_value(first, self.src).to_string(),
                handler: false,
                symbol: cx.callable.as_deref().map(str::to_string),
                via: name.clone(),
                line: crate::util::line(n),
            });
        }
        self.facts.calls.push(CallFact {
            caller: cx.callable.as_deref().map(str::to_string),
            callee: if is_new { format!("new {text}") } else { text },
            name,
            receiver,
            line: crate::util::line(n),
        });
    }

    /// Names bound by `const { a, b: c } = require("x")` / `const x = await import("x")`:
    /// `module` is the expression that gives the module.
    fn module_names(&self, module: Node) -> Vec<ImportedName> {
        let Some(parent) = module
            .parent()
            .filter(|p| p.kind() == "variable_declarator")
        else {
            return Vec::new();
        };
        let Some(pat) = parent.child_by_field_name("name") else {
            return Vec::new();
        };
        match pat.kind() {
            "identifier" => vec![ImportedName {
                name: "*".into(),
                alias: Some(self.text(pat).to_string()),
                type_only: false,
            }],
            "object_pattern" => children(pat)
                .filter_map(|p| match p.kind() {
                    "shorthand_property_identifier_pattern" => Some(ImportedName {
                        name: self.text(p).to_string(),
                        alias: None,
                        type_only: false,
                    }),
                    "pair_pattern" => {
                        let k = p.child_by_field_name("key")?;
                        let v = p.child_by_field_name("value")?;
                        let name = self.text(k).to_string();
                        let alias = Some(self.text(v).to_string()).filter(|a| *a != name);
                        Some(ImportedName {
                            name,
                            alias,
                            type_only: false,
                        })
                    }
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        }
    }
}
