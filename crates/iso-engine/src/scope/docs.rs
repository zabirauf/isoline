//! One sentence that says what a folder or file is for, from what its authors wrote there.

use iso_core::Language;

use super::classify::Class;
use super::data::Data;
use super::manifests::join;
use super::parts::{Place, skip_chain};
use crate::Engine;

/// Read at most this much of a file: the sentence is at the top or not there.
const HEAD: u64 = 16 * 1024;
const MAX_LEN: usize = 200;

/// Files whose first comment describes their folder, best first.
const MODULE_FILES: &[&str] = &[
    "lib.rs",
    "mod.rs",
    "main.rs",
    "__init__.py",
    "index.ts",
    "index.tsx",
    "index.js",
    "index.mjs",
    "doc.go",
    "main.go",
    "main.ts",
    "main.tsx",
];

/// A sentence, and the file it was read from.
pub(crate) type Doc = (String, String);

impl Engine {
    /// The sentence for a folder: its README, else its module's comment, else its manifest.
    pub(super) fn folder_doc(&self, d: &Data, folder: &str) -> Option<Doc> {
        if let Some(kept) = d.docs.lock().get(folder) {
            return kept.clone();
        }
        let doc = self.find_folder_doc(d, folder);
        d.docs.lock().insert(folder.to_string(), doc.clone());
        doc
    }

    fn find_folder_doc(&self, d: &Data, folder: &str) -> Option<Doc> {
        // The folder, and the ones a view of it skips or that hold its code by convention.
        let mut dirs = vec![folder.to_string()];
        let deepest = skip_chain(d, folder, Class::Code);
        for dir in [join(folder, "src"), deepest] {
            if !dirs.contains(&dir) && !d.folder(&dir).is_empty() {
                dirs.push(dir);
            }
        }
        let head = |path: &str| -> Option<String> {
            d.file(path)?;
            self.head_of(path)
        };
        for dir in &dirs {
            for name in ["README.md", "readme.md", "Readme.md", "README"] {
                let path = join(dir, name);
                if let Some(s) = head(&path).and_then(|t| markdown_sentence(&t)) {
                    return Some((s, path));
                }
            }
        }
        // `scope.rs` beside `scope/`.
        let beside = (!folder.is_empty()).then(|| format!("{folder}.rs"));
        // `media/media.ts` is the main file of `media`.
        let own = folder.rsplit('/').next().unwrap_or("");
        let named = ["ts", "tsx", "js", "mjs", "py"].map(|e| format!("{own}.{e}"));
        let modules = dirs.iter().flat_map(|dir| {
            let names = MODULE_FILES.iter().map(|m| m.to_string());
            names.chain(named.clone()).map(move |m| join(dir, &m))
        });
        for path in beside.into_iter().chain(modules) {
            if let Some(i) = d.file(&path)
                && let Some(s) = self
                    .head_of(&path)
                    .and_then(|t| comment_sentence(&t, d.langs[i]))
            {
                return Some((s, path));
            }
        }
        // A manifest describes its package. Where most of the folder's code is in packages of
        // its own further down (`app/ui`, `app/src-tauri`), that is not the folder.
        if !mostly_nested(d, folder) {
            for name in ["package.json", "Cargo.toml", "pyproject.toml"] {
                let path = join(folder, name);
                if let Some(s) = head(&path).and_then(|t| manifest_sentence(name, &t)) {
                    return Some((s, path));
                }
            }
        }
        // Rules for agents often start by saying what the folder is.
        for name in ["AGENTS.md", "CLAUDE.md"] {
            let path = join(folder, name);
            if let Some(s) = head(&path).and_then(|t| guide_sentence(&t)) {
                return Some((s, path));
            }
        }
        None
    }

    /// The sentence for one file: the comment at its top.
    pub(super) fn file_doc(&self, d: &Data, file: usize) -> Option<Doc> {
        let path = &*d.paths[file];
        if let Some(kept) = d.docs.lock().get(path) {
            return kept.clone();
        }
        let doc = self
            .head_of(path)
            .and_then(|t| comment_sentence(&t, d.langs[file]))
            .map(|s| (s, path.to_string()));
        d.docs.lock().insert(path.to_string(), doc.clone());
        doc
    }

    pub(super) fn place_doc(&self, d: &Data, asked: &str, at: &Place) -> Option<Doc> {
        if at.is_file {
            return self.file_doc(d, at.children[0].files.start);
        }
        if !at.groups.is_empty() {
            return None;
        }
        // The folder asked for may be the outer end of a chain that holds the README.
        let asked = asked.trim_matches('/');
        self.folder_doc(d, asked)
            .or_else(|| self.folder_doc(d, &at.folder))
    }

    fn head_of(&self, path: &str) -> Option<String> {
        use std::io::Read;
        let mut buf = Vec::new();
        std::fs::File::open(self.root.join(path))
            .ok()?
            .take(HEAD)
            .read_to_end(&mut buf)
            .ok()?;
        Some(String::from_utf8_lossy(&buf).into_owned())
    }
}

/// More than half of a folder's code is in packages further down.
fn mostly_nested(d: &Data, folder: &str) -> bool {
    let all = d.visible_lines(&d.folder(folder), Class::Code);
    let prefix = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };
    let mut nested = 0;
    let mut last: Option<&str> = None;
    // Sorted: a package comes before the packages inside it.
    for p in d
        .packages
        .folders
        .iter()
        .filter(|p| p.as_str() != folder && p.starts_with(&prefix))
    {
        if last.is_some_and(|l| p.strip_prefix(l).is_some_and(|r| r.starts_with('/'))) {
            continue;
        }
        nested += d.visible_lines(&d.folder(p), Class::Code);
        last = Some(p);
    }
    nested * 2 > all
}

/// First sentence of the first paragraph of prose in a Markdown text.
pub(super) fn markdown_sentence(text: &str) -> Option<String> {
    let mut fence = false;
    let mut comment = false;
    let mut html = false;
    let mut para = String::new();
    let mut lines = text.lines().peekable();
    if lines.peek().is_some_and(|l| l.trim_end() == "---") {
        lines.next();
        for l in lines.by_ref() {
            if l.trim_end() == "---" {
                break;
            }
        }
    }
    for line in lines.chain([""]) {
        let l = line.trim();
        if l.starts_with("```") || l.starts_with("~~~") {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        if comment || l.starts_with("<!--") {
            comment = !l.contains("-->");
            continue;
        }
        // An HTML block (a logo, a row of badges) runs to the next empty line.
        if html || l.starts_with('<') {
            html = !l.is_empty();
            continue;
        }
        let first = l.chars().next();
        let list = l.starts_with("- ")
            || l.starts_with("* ")
            || l.starts_with("+ ")
            || l.split_once(['.', ')'])
                .is_some_and(|(n, _)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let prose = first.is_some_and(|c| !"#|>=".contains(c)) && !list && !l.starts_with("---");
        if prose {
            if !para.is_empty() {
                para.push(' ');
            }
            para.push_str(l);
            continue;
        }
        if let Some(s) = sentence(&para) {
            return Some(s);
        }
        para.clear();
    }
    None
}

/// First sentence of a guide for agents, if the guide opens with prose that describes the folder.
/// Rules ("Never add…", "Use the…") and lists say nothing to a reader.
fn guide_sentence(text: &str) -> Option<String> {
    const RULES: &[&str] = &[
        "add", "always", "ask", "avoid", "before", "check", "do", "don't", "follow", "if", "keep",
        "make", "must", "never", "on", "only", "prefer", "read", "run", "see", "treat", "use",
        "when", "write",
    ];
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("<!--"))?;
    if first.starts_with(['-', '*', '+', '>']) && !first.starts_with("**") {
        return None;
    }
    let s = markdown_sentence(text)?;
    let low = s.to_ascii_lowercase();
    let mut words = low.split(|c: char| !c.is_alphanumeric() && c != '\'');
    let rule = words.next().is_some_and(|w| RULES.contains(&w))
        || words.any(|w| matches!(w, "never" | "must" | "don't" | "you"))
        || low.contains("do not ")
        || low.contains("this file");
    (!rule && sentence(first).is_some()).then_some(s)
}

/// First sentence of the comment at the top of a source file, when it speaks of the file and
/// not of the first declaration.
pub(super) fn comment_sentence(text: &str, lang: Language) -> Option<String> {
    use Language::*;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines().peekable();
    if lines.peek().is_some_and(|l| l.starts_with("#!")) {
        lines.next();
    }
    let lines: Vec<&str> = lines.collect();
    match lang {
        Rust => {
            let doc: Vec<&str> = lines
                .iter()
                .map(|l| l.trim())
                .skip_while(|l| !l.starts_with("//!") && (l.is_empty() || l.starts_with("//")))
                .map_while(|l| l.strip_prefix("//!"))
                .collect();
            markdown_sentence(&unindent(&doc))
        }
        Python => {
            let start = lines
                .iter()
                .position(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))?;
            let rest = lines[start..].join("\n");
            let rest = rest.trim_start_matches(['r', 'R', 'u', 'U']);
            let quote = ["\"\"\"", "'''"]
                .into_iter()
                .find(|q| rest.starts_with(q))?;
            let body = &rest[3..];
            markdown_sentence(&unindent(
                &body[..body.find(quote).unwrap_or(body.len())]
                    .lines()
                    .collect::<Vec<_>>(),
            ))
        }
        Go => {
            let end = lines.iter().position(|l| l.starts_with("package "))?;
            let start = lines[..end]
                .iter()
                .rposition(|l| !l.starts_with("//"))
                .map_or(0, |i| i + 1);
            let doc: Vec<&str> = lines[start..end]
                .iter()
                .filter_map(|l| l.strip_prefix("//"))
                .collect();
            markdown_sentence(&unindent(&doc))
        }
        TypeScript | Tsx | JavaScript | Jsx => script_comment(&lines),
        _ => None,
    }
}

fn script_comment(lines: &[&str]) -> Option<String> {
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i].trim();
        if l.is_empty() || matches!(l.trim_end_matches(';'), "\"use strict\"" | "'use strict'") {
            i += 1;
            continue;
        }
        let mut doc = Vec::new();
        let block = l.starts_with("/*");
        if block {
            loop {
                let l = lines.get(i)?.trim();
                i += 1;
                let end = l.ends_with("*/");
                let l = l.strip_suffix("*/").unwrap_or(l);
                let l = l
                    .strip_prefix("/**")
                    .or_else(|| l.strip_prefix("/*"))
                    .or_else(|| l.strip_prefix('*'))
                    .unwrap_or(l);
                doc.push(l);
                if end {
                    break;
                }
            }
        } else if l.starts_with("//") {
            while let Some(l) = lines.get(i).and_then(|l| l.trim().strip_prefix("//")) {
                doc.push(l);
                i += 1;
            }
        } else {
            return None;
        }
        let text = unindent(&doc);
        let low = text.to_ascii_lowercase();
        let notice = [
            "copyright",
            "license",
            "spdx-",
            "eslint",
            "oxlint",
            "biome-",
            "prettier",
            "@ts-",
            "generated",
            "do not edit",
            "<reference",
            "istanbul",
            "@vitest",
            "@jsx",
        ]
        .iter()
        .any(|w| low.contains(w));
        if notice {
            continue;
        }
        let about_file = ["@file", "@module", "@packagedocumentation"]
            .iter()
            .any(|t| low.contains(t));
        // A comment that touches a declaration describes that declaration.
        let next = lines.get(i).map_or("", |l| l.trim());
        let declares = [
            "export ",
            "function ",
            "async ",
            "const ",
            "let ",
            "var ",
            "class ",
            "interface ",
            "type ",
            "enum ",
            "declare ",
            "abstract ",
        ]
        .iter()
        .any(|k| next.starts_with(k));
        if declares && !about_file {
            return None;
        }
        let body: Vec<&str> = text
            .lines()
            .map(|l| {
                let t = l.trim_start();
                ["@fileoverview", "@file", "@packageDocumentation"]
                    .iter()
                    .find_map(|tag| t.strip_prefix(tag))
                    .unwrap_or(l)
            })
            .filter(|l| !l.trim_start().starts_with('@'))
            .collect();
        return markdown_sentence(&body.join("\n"));
    }
    None
}

/// Lines of a comment as text: the space after the marker is not indentation.
fn unindent(lines: &[&str]) -> String {
    lines
        .iter()
        .map(|l| l.trim())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn manifest_sentence(name: &str, text: &str) -> Option<String> {
    let found = if name == "package.json" {
        let v: serde_json::Value = serde_json::from_str(text).ok()?;
        v.get("description")?.as_str()?.to_string()
    } else {
        let mut section = "";
        text.lines().find_map(|l| {
            let l = l.trim();
            if l.starts_with('[') {
                section = l;
                return None;
            }
            let v = l
                .strip_prefix("description")?
                .trim_start()
                .strip_prefix('=')?;
            let v = v.trim().strip_prefix('"')?;
            let v = &v[..v.rfind('"')?];
            (matches!(section, "[package]" | "[project]" | "[tool.poetry]") && !v.is_empty())
                .then(|| v.replace("\\\"", "\""))
        })?
    };
    sentence(&found)
}

/// Clean text cut after its first sentence. `None` when it says too little to be worth a line.
pub(super) fn sentence(text: &str) -> Option<String> {
    let t = plain(text);
    let mut end = t.len();
    for (i, c) in t.char_indices() {
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let rest = &t[i + 1..];
        let last = t[..i].rsplit([' ', '(']).next().unwrap_or("");
        let short =
            matches!(last, "e.g" | "i.e" | "vs" | "etc" | "cf" | "approx") || last.len() == 1;
        if rest.is_empty() || (rest.starts_with(' ') && !short) {
            end = i + 1;
            break;
        }
    }
    let mut s = t[..end].trim().trim_end_matches(':').to_string();
    if s.split_whitespace().count() < 3 || !s.chars().next()?.is_alphanumeric() {
        return None;
    }
    if s.chars().count() > MAX_LEN {
        let cut: String = s.chars().take(MAX_LEN - 1).collect();
        let at = cut.rfind(' ').unwrap_or(cut.len());
        s = format!("{}…", cut[..at].trim_end_matches([',', ';', ':']));
    }
    Some(s)
}

/// Markdown without its marks: links keep their text, images and badges go.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut code = false;
    let mut i = 0;
    while let Some(c) = text[i..].chars().next() {
        let rest = &text[i..];
        i += c.len_utf8();
        match c {
            '`' => code = !code,
            _ if code => out.push(c),
            '!' if rest.starts_with("![") => {
                if let Some((_, len)) = link(&rest[1..]) {
                    i += len;
                }
            }
            '[' => match link(rest) {
                Some((label, len)) => {
                    out.push_str(&plain(label));
                    i += len - 1;
                }
                None => out.push(c),
            },
            '*' => {}
            '_' if rest.starts_with("__") => i += 1,
            '<' => match rest.find('>') {
                Some(end)
                    if rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '/') =>
                {
                    // `<https://…>` keeps its address; tags go.
                    if rest[1..].starts_with("http") {
                        out.push_str(&rest[1..end]);
                    }
                    i += end;
                }
                _ => out.push(c),
            },
            _ => out.push(c),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `[label](target)`, `[label][ref]` or `[label]` at the start of `s`: the label and the whole length.
fn link(s: &str) -> Option<(&str, usize)> {
    let mut depth = 0;
    let close = s.char_indices().find_map(|(i, c)| {
        match c {
            '[' => depth += 1,
            ']' => depth -= 1,
            _ => {}
        }
        (depth == 0).then_some(i)
    })?;
    let after = &s[close + 1..];
    let shortcut = Some((&s[1..close], close + 1));
    let Some(next) = after.chars().next() else {
        return shortcut;
    };
    let end = match next {
        '(' => after.find(')')?,
        '[' => after.find(']')?,
        // `[ImportFact]` in Rust docs.
        _ => return shortcut,
    };
    Some((&s[1..close], close + 1 + end + 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readme_with_logo_badges_and_links() {
        let t = "# Shop\n\n<p align=\"center\">\n  <img src=\"a.png\">\n</p>\n\n[![CI](https://x/b.svg)](https://x) ![v](v.svg)\n\n> **Note** moved\n\n**Shop** is a small [store](https://x.y/z) for `plants`, e.g. ferns. It also ships.\n";
        assert_eq!(
            markdown_sentence(t).as_deref(),
            Some("Shop is a small store for plants, e.g. ferns.")
        );
    }

    #[test]
    fn readme_with_nothing_to_say() {
        assert_eq!(markdown_sentence("# Shop\n\n- a list\n- of things\n"), None);
        assert_eq!(markdown_sentence("# Shop\n\nTODO\n"), None);
        assert_eq!(
            markdown_sentence("---\ntitle: a b c d\n---\n# Shop\n"),
            None
        );
        assert_eq!(
            markdown_sentence("```sh\nnpm install the thing\n```\n"),
            None
        );
    }

    #[test]
    fn guides_for_agents() {
        let first = |t: &str| guide_sentence(t);
        assert_eq!(
            first("# Plugins\n\nOwn plugin discovery and loading.\n- Docs:\n").as_deref(),
            Some("Own plugin discovery and loading.")
        );
        assert_eq!(
            first("# UI\n\n- Read the skill first.\n\nThe UI uses Solid.\n"),
            None
        );
        assert!(first("Own agent assembly and run authority.\n").is_some());
        assert_eq!(first("Never add a new framework to this folder.\n"), None);
        assert_eq!(first("Keep this file under 200 lines.\n"), None);
        assert_eq!(first("The UI is small; never add a framework.\n"), None);
    }

    #[test]
    fn module_comments() {
        let rust = "//! The engine: every operation behind a command.\n//!\n//! More.\nuse a;\n";
        assert_eq!(
            comment_sentence(rust, Language::Rust).as_deref(),
            Some("The engine: every operation behind a command.")
        );
        let py = "# -*- coding: utf-8 -*-\n\"\"\"Views for the web shop.\n\nMore.\n\"\"\"\n";
        assert_eq!(
            comment_sentence(py, Language::Python).as_deref(),
            Some("Views for the web shop.")
        );
        let ts = "// Copyright 2026 A. All rights reserved.\n\n// Projects agent events into chat\n// streams. And more.\nimport a from \"a\";\n";
        assert_eq!(
            comment_sentence(ts, Language::TypeScript).as_deref(),
            Some("Projects agent events into chat streams.")
        );
        let go = "// Copyright\n\n// Package shop sells plants to people.\npackage shop\n";
        assert_eq!(
            comment_sentence(go, Language::Go).as_deref(),
            Some("Package shop sells plants to people.")
        );
    }

    #[test]
    fn a_comment_on_the_first_declaration_is_not_about_the_file() {
        let ts = "/** Adds one to a number. */\nexport function add() {}\n";
        assert_eq!(comment_sentence(ts, Language::TypeScript), None);
        let ts =
            "/**\n * @fileoverview Adds numbers for the shop.\n */\nexport function add() {}\n";
        assert_eq!(
            comment_sentence(ts, Language::TypeScript).as_deref(),
            Some("Adds numbers for the shop.")
        );
        assert_eq!(
            comment_sentence(
                "// eslint-disable all of the rules\nfoo();\n",
                Language::JavaScript
            ),
            None
        );
    }

    #[test]
    fn manifests() {
        assert_eq!(
            manifest_sentence("package.json", "{\"description\": \"A plant shop client\"}")
                .as_deref(),
            Some("A plant shop client")
        );
        let toml = "[package]\nname = \"a\"\ndescription = \"Shared types only, no IO.\"\n";
        assert_eq!(
            manifest_sentence("Cargo.toml", toml).as_deref(),
            Some("Shared types only, no IO.")
        );
    }

    #[test]
    fn long_text_is_cut_at_a_word() {
        let s = sentence(&"word ".repeat(100)).unwrap();
        assert!(s.ends_with("word…") && s.chars().count() <= MAX_LEN, "{s}");
    }
}
