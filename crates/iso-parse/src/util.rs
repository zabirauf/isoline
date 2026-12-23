//! Small helpers shared by extractors. Lead-owned; agents may add functions at the end.

use tree_sitter::Node;

/// 1-based start line.
pub fn line(n: Node) -> u32 {
    n.start_position().row as u32 + 1
}

/// 1-based end line.
pub fn end_line(n: Node) -> u32 {
    n.end_position().row as u32 + 1
}

/// Source text of a node.
pub fn text<'a>(n: Node, src: &'a str) -> &'a str {
    &src[n.byte_range()]
}

/// Text with runs of whitespace collapsed to one space, trimmed, cut to `max` chars with "…".
pub fn short(s: &str, max: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > max {
        let mut out: String = collapsed.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    } else {
        collapsed
    }
}

// ---- Helpers added by workstream C + D + N (Python, Rust, HTML, CSS, generic). ----

/// Like [`short`], but only reads as much of `s` as it needs, so clipping a long text costs
/// O(max) instead of O(len). Use it for texts that nest (callees, receivers).
pub fn clip(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut count = 0;
    let mut pending_space = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            pending_space = count > 0;
            continue;
        }
        let needed = if pending_space { 2 } else { 1 };
        if count + needed > max {
            // Drop back to max - 1 chars and add the ellipsis.
            while count > max.saturating_sub(1) {
                out.pop();
                count -= 1;
            }
            out.push('…');
            return out;
        }
        if pending_space {
            out.push(' ');
            count += 1;
            pending_space = false;
        }
        out.push(ch);
        count += 1;
    }
    out
}

/// hash64 of a node's source text, used for `SymbolFact::body_hash`.
pub fn node_hash(n: Node, src: &str) -> u64 {
    iso_core::hash64(text(n, src).as_bytes())
}

/// Declaration head: source from `start` up to `body` (or the end of `n`), whitespace
/// collapsed, trailing `:`, `{` and `;` removed, at most 200 chars.
pub fn head_until(start: usize, n: Node, body: Option<Node>, src: &str) -> String {
    let end = body.map(|b| b.start_byte()).unwrap_or(n.end_byte());
    let raw = src.get(start..end.max(start)).unwrap_or("");
    let trimmed = raw.trim_end().trim_end_matches([':', '{', ';']).trim_end();
    // Multi-line parameter lists collapse to `( a, b, )`; tidy them to `(a, b)`.
    let head = clip(trimmed, 400)
        .replace("( ", "(")
        .replace(", )", ")")
        .replace(",)", ")")
        .replace(" )", ")");
    clip(&head, 200)
}

/// Makes qualified names unique per kind by appending `#2`, `#3`, … to repeats.
#[derive(Default)]
pub struct UniqueNames {
    seen: std::collections::HashSet<(String, iso_core::SymbolKind)>,
}

impl UniqueNames {
    pub fn claim(&mut self, qualified: String, kind: iso_core::SymbolKind) -> String {
        if self.seen.insert((qualified.clone(), kind)) {
            return qualified;
        }
        let mut k = 2;
        loop {
            let candidate = format!("{qualified}#{k}");
            if self.seen.insert((candidate.clone(), kind)) {
                return candidate;
            }
            k += 1;
        }
    }
}

/// Removes common leading indentation (after the first line) and blank edge lines, like
/// Python's `inspect.cleandoc`. Returns `None` for empty text.
pub fn clean_doc(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw.lines().collect();
    let indent = lines
        .iter()
        .skip(1)
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.len() - l.trim_start().len())
        .min()
        .unwrap_or(0);
    let mut out: Vec<&str> = lines
        .iter()
        .enumerate()
        .map(|(i, l)| {
            if i == 0 {
                l.trim()
            } else {
                l.get(indent..).unwrap_or("").trim_end()
            }
        })
        .collect();
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    let first = out.iter().position(|l| !l.is_empty())?;
    Some(out[first..].join("\n"))
}

/// Strips comment markers (`///`, `//!`, `//`, `#`, `/** */`, leading `*`) from comment
/// texts and joins them. Used for doc comments in Rust and tier-2 languages.
pub fn strip_comment_markers<'a>(comments: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let mut lines = Vec::new();
    for c in comments {
        let c = c.trim();
        if let Some(body) = c.strip_prefix("/*") {
            let body = body.trim_start_matches(['*', '!']);
            let body = body.strip_suffix("*/").unwrap_or(body);
            for l in body.lines() {
                let l = l.trim();
                let l = l.strip_prefix('*').unwrap_or(l);
                lines.push(l.strip_prefix(' ').unwrap_or(l).trim_end());
            }
        } else {
            for l in c.lines() {
                let l = l.trim().trim_start_matches(['/', '#']);
                let l = l.strip_prefix('!').unwrap_or(l);
                lines.push(l.strip_prefix(' ').unwrap_or(l).trim_end());
            }
        }
    }
    clean_doc(&lines.join("\n"))
}

// ---- End of workstream C + D + N helpers. ----

// ---------------------------------------------------------------------------------------
// Deep trees (added by workstream B + H).

/// Depth of the deepest node, counted iteratively (no recursion).
pub fn tree_depth(tree: &tree_sitter::Tree) -> usize {
    let mut c = tree.walk();
    let (mut depth, mut max) = (0usize, 0usize);
    loop {
        if c.goto_first_child() {
            depth += 1;
            max = max.max(depth);
            continue;
        }
        loop {
            if c.goto_next_sibling() {
                break;
            }
            if !c.goto_parent() {
                return max;
            }
            depth -= 1;
        }
    }
}

/// Trees up to this depth are visited on the caller's thread. Recursive visitors use a few
/// KiB of stack per tree level in debug builds, and rayon workers and test threads have
/// 2 MiB stacks.
pub const SHALLOW_TREE: usize = 192;

/// Stack bytes reserved per tree level for deep trees (generous for debug builds). The
/// reservation is virtual; only the pages a visitor touches are committed.
const STACK_PER_LEVEL: usize = 16 << 10;

/// Largest stack a deep tree gets. Visitors also cap their own recursion
/// ([`MAX_VISIT_DEPTH`]) so they stay inside it.
const MAX_STACK: usize = 1 << 30;

/// Recursion limit for recursive tree visitors: deeper subtrees are skipped. Matches
/// [`MAX_STACK`] / [`STACK_PER_LEVEL`].
pub const MAX_VISIT_DEPTH: usize = MAX_STACK / STACK_PER_LEVEL;

/// Run `f`, on a scoped thread with a stack sized for `depth` when the tree is deeper than
/// [`SHALLOW_TREE`] (deeply nested callbacks, long `a + b + …` chains in generated code).
pub fn with_stack_for<R: Send>(depth: usize, f: impl FnOnce() -> R + Send) -> R {
    if depth <= SHALLOW_TREE {
        return f();
    }
    let size = (depth.saturating_mul(STACK_PER_LEVEL)).clamp(8 << 20, MAX_STACK);
    std::thread::scope(|s| {
        std::thread::Builder::new()
            .name("iso-parse-deep".into())
            .stack_size(size)
            .spawn_scoped(s, f)
            .expect("spawn deep-tree thread")
            .join()
            .unwrap_or_else(|e| std::panic::resume_unwind(e))
    })
}

// ---- Type facts (see `iso_core::TypeFact`). ----

/// Names in type positions that never lead to code of a repo.
const PLAIN_TYPES: &[&str] = &[
    "Any",
    "Array",
    "ArrayBuffer",
    "Arc",
    "AsyncGenerator",
    "AsyncIterable",
    "Awaitable",
    "Awaited",
    "Boolean",
    "Box",
    "Buffer",
    "Bytes",
    "BTreeMap",
    "BTreeSet",
    "Callable",
    "Cell",
    "Clone",
    "Copy",
    "Cow",
    "Date",
    "Debug",
    "Default",
    "Deserialize",
    "Dict",
    "Display",
    "Drop",
    "Duration",
    "Eq",
    "Err",
    "Error",
    "Exclude",
    "Extract",
    "Fn",
    "FnMut",
    "FnOnce",
    "From",
    "Formatter",
    "FromStr",
    "Function",
    "Future",
    "Generator",
    "Hash",
    "HashMap",
    "HashSet",
    "Instant",
    "Into",
    "Iterable",
    "Iterator",
    "List",
    "Literal",
    "Map",
    "Mutex",
    "NonNullable",
    "None",
    "Number",
    "Object",
    "Ok",
    "Omit",
    "Option",
    "Optional",
    "Ord",
    "OsStr",
    "OsString",
    "Partial",
    "PartialEq",
    "PartialOrd",
    "Path",
    "PathBuf",
    "Pick",
    "Promise",
    "PromiseLike",
    "Rc",
    "Readonly",
    "ReadonlyArray",
    "ReadonlyMap",
    "ReadonlySet",
    "Record",
    "RefCell",
    "RegExp",
    "Required",
    "Result",
    "RwLock",
    "Send",
    "Sequence",
    "Serialize",
    "Set",
    "Sized",
    "Some",
    "String",
    "Sync",
    "Tuple",
    "Type",
    "Uint8Array",
    "Union",
    "Unpin",
    "Vec",
    "VecDeque",
    "WeakMap",
    "WeakSet",
];

/// The type text can name a type declared in a repo: it has a capitalized name that is not a
/// standard one.
pub fn names_a_type(ty: &str) -> bool {
    ty.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
        .any(|w| {
            w.starts_with(|c: char| c.is_uppercase()) && w.len() > 1 && !PLAIN_TYPES.contains(&w)
        })
}

/// Collects type facts while an extractor walks a file.
#[derive(Default)]
pub struct TypeFacts {
    list: Vec<iso_core::TypeFact>,
    /// Names given a type so far: binding one of them again without a type is recorded too.
    typed: std::collections::HashSet<String>,
    /// Facts of `list` that only say a name is bound (see [`TypeFacts::var_or_bound`]).
    loose: std::collections::HashSet<usize>,
}

impl TypeFacts {
    /// A variable. `ty` is a type, `=expression`, or `None` when nothing is known.
    pub fn var(&mut self, owner: Option<String>, name: &str, ty: Option<String>, at: (u32, u32)) {
        // `=require()` is an import and has its own fact.
        if ty.as_deref().is_some_and(|t| t.starts_with("=require()")) {
            return;
        }
        let ty = ty.filter(|t| t.starts_with('=') || names_a_type(t));
        if ty.is_none() && !self.typed.contains(name) {
            return;
        }
        self.push_var(owner, name, ty, at);
    }

    /// [`TypeFacts::var`] for a name bound by itself (`run` in `(run) => …` or
    /// `let run = a ? b : c`, not `{ run }`): with nothing known, the fact still says that
    /// the name is bound here. It is kept when the name is called, so that `(next) => next()`
    /// is not a call of some function `next` of the file.
    pub fn var_or_bound(
        &mut self,
        owner: Option<String>,
        name: &str,
        ty: Option<String>,
        at: (u32, u32),
    ) {
        if ty.as_deref().is_some_and(|t| t.starts_with("=require()")) {
            return;
        }
        let ty = ty.filter(|t| t.starts_with('=') || names_a_type(t));
        if ty.is_none() && !self.typed.contains(name) {
            self.loose.insert(self.list.len());
        }
        self.push_var(owner, name, ty, at);
    }

    fn push_var(&mut self, owner: Option<String>, name: &str, ty: Option<String>, at: (u32, u32)) {
        if ty.is_some() && !self.typed.contains(name) {
            self.typed.insert(name.to_string());
        }
        self.list.push(iso_core::TypeFact {
            kind: iso_core::TypeFactKind::Var,
            owner,
            name: name.to_string(),
            ty: ty.unwrap_or_default(),
            line: at.0,
            end: at.1,
        });
    }

    /// A variable that is known to be bound here to a value nothing is known about. It hides
    /// what the name means outside (`let run = a; … run = b; run()` is not a call of `a`).
    pub fn var_unknown(&mut self, owner: Option<String>, name: &str, at: (u32, u32)) {
        self.typed.insert(name.to_string());
        self.var(owner, name, None, at);
    }

    /// A field, a return type or a base type.
    pub fn member(
        &mut self,
        kind: iso_core::TypeFactKind,
        owner: &str,
        name: &str,
        ty: &str,
        line: u32,
    ) {
        if !ty.is_empty() && !ty.starts_with('=') && !names_a_type(ty) {
            return;
        }
        self.list.push(iso_core::TypeFact {
            kind,
            owner: Some(owner.to_string()),
            name: name.to_string(),
            ty: ty.to_string(),
            line,
            end: 0,
        });
    }

    /// What a generic function returns when that is only a type parameter (`T`, `Option<T>`),
    /// which [`TypeFacts::member`] leaves out because it names no type.
    pub fn returns_parameter(&mut self, owner: &str, ty: &str, line: u32) {
        if names_a_type(ty) {
            return;
        }
        self.list.push(iso_core::TypeFact {
            kind: iso_core::TypeFactKind::Returns,
            owner: Some(owner.to_string()),
            name: String::new(),
            ty: ty.to_string(),
            line,
            end: 0,
        });
    }

    /// A type parameter of `owner` that its parameter number `index` binds (see
    /// [`iso_core::TypeFactKind::Generic`]).
    pub fn generic(&mut self, owner: &str, param: &str, index: usize, ty: &str, line: u32) {
        self.list.push(iso_core::TypeFact {
            kind: iso_core::TypeFactKind::Generic,
            owner: Some(owner.to_string()),
            name: param.to_string(),
            ty: format!("{index}:{ty}"),
            line,
            end: 0,
        });
    }

    /// The type of a parameter or variable recorded last under `name`.
    pub fn last_var(&self, name: &str) -> Option<&str> {
        self.list
            .iter()
            .rev()
            .find(|t| t.kind == iso_core::TypeFactKind::Var && t.name == name)
            .map(|t| t.ty.as_str())
            .filter(|t| !t.is_empty())
    }

    /// The facts worth keeping: variables only when a call, or the type of a kept variable,
    /// goes through them. A call goes through its receiver (`x` in `x.run()`), or through the
    /// variable it calls (`run` in `const run = start; run()`).
    pub fn finish(self, calls: &[iso_core::CallFact]) -> Vec<iso_core::TypeFact> {
        use iso_core::TypeFactKind::Var;
        let mut used: std::collections::HashSet<&str> = calls
            .iter()
            .map(|c| match c.receiver.as_deref() {
                Some(r) => head_name(r),
                None => c.name.as_str(),
            })
            .collect();
        let called: std::collections::HashSet<&str> = calls
            .iter()
            .filter(|c| c.receiver.is_none())
            .map(|c| c.name.as_str())
            .collect();
        let mut keep = vec![false; self.list.len()];
        for (i, t) in self.list.iter().enumerate().rev() {
            keep[i] = if self.loose.contains(&i) {
                t.owner.is_some() && called.contains(t.name.as_str())
            } else {
                t.kind != Var || t.owner.is_none() || used.contains(t.name.as_str())
            };
            if keep[i]
                && let Some(e) = t.ty.strip_prefix('=')
            {
                // Both sides of `=a ?? b`, and the values closures end with:
                // `=blocking(|| engine.open())`.
                used.extend(e.split(" ?? ").map(head_name));
                used.extend(e.split("|| ").skip(1).map(head_name));
            }
        }
        let mut keep = keep.into_iter();
        let mut list = self.list;
        list.retain(|_| keep.next().unwrap_or(false));
        list
    }
}

/// The variable an expression starts with: `a` in `(await a.b()).c`.
pub fn head_name(e: &str) -> &str {
    let mut e = e.trim_start_matches(['(', '&', '*', '!', ' ']);
    for p in ["await ", "mut ", "new "] {
        e = e
            .strip_prefix(p)
            .unwrap_or(e)
            .trim_start_matches(['(', '&', '*', ' ']);
    }
    let end = e
        .find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
        .unwrap_or(e.len());
    &e[..end]
}
