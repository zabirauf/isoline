//! The file page's payload: calls between a file's functions as stories have them, who uses
//! the file, what it depends on and what it says it is for.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;

use iso_core::ipc::{DepKind, FileView, StoryItem, UseKind};
use iso_engine::Engine;

struct Repo {
    _dir: tempfile::TempDir,
    _data: tempfile::TempDir,
    e: Arc<Engine>,
}

fn engine(files: &[(&str, &str)]) -> Repo {
    let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    for (p, text) in files {
        write(dir.path(), p, text);
    }
    let e = Engine::open_with_data(dir.path(), data.path()).unwrap();
    e.index().unwrap();
    Repo {
        _dir: dir,
        _data: data,
        e,
    }
}

fn write(root: &Path, p: &str, text: &str) {
    let f = root.join(p);
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    std::fs::write(f, text).unwrap();
}

/// Names of this file's functions a story reaches one call deep.
fn told_here(e: &Arc<Engine>, path: &str, unit: &str) -> BTreeSet<String> {
    fn walk(items: &[StoryItem], path: &str, out: &mut BTreeSet<String>) {
        for it in items {
            match it {
                StoryItem::Call {
                    target: Some(t), ..
                } if t.path == path => {
                    out.insert(t.name.clone());
                }
                StoryItem::Block { children, .. } => walk(children, path, out),
                _ => {}
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(&e.story(path, unit, 1).unwrap().items, path, &mut out);
    out
}

/// Every card's calls are the calls of its story, and layers follow from them.
fn agrees_with_stories(e: &Arc<Engine>, v: &FileView) {
    for f in &v.functions {
        let Some(unit) = &f.unit else { continue };
        let mut want = told_here(e, &v.path, unit);
        want.remove(&f.qualified_name);
        let got: BTreeSet<String> = f.calls.iter().cloned().collect();
        assert_eq!(got, want, "calls of {} in {}", f.name, v.path);
        let story = f.story.as_ref().expect("a card with a unit has counts");
        assert_eq!(story.here as usize, got.len());
        for c in &f.calls {
            let callee = v.functions.iter().find(|x| &x.name == c).unwrap();
            assert!(callee.called_by.contains(&f.name));
            assert!(f.level >= callee.level, "{} sits above {}", f.name, c);
        }
    }
    for l in &v.links {
        let from = v.functions.iter().find(|f| f.name == l.from).unwrap();
        assert!(from.calls.contains(&l.to));
        assert!(
            l.line >= from.start && l.line <= from.end,
            "the line of a call is inside its caller"
        );
    }
}

const RUST_STORY: &str = "//! Stories: what a function calls, in order.\n\
//!\n\
//! More about it.\n\n\
use crate::util;\n\n\
pub struct Teller { depth: u32 }\n\
pub struct Engine;\n\n\
impl Engine {\n\
\x20   /// The story of one unit.\n\
\x20   pub fn story(&self, depth: u32) -> u32 {\n\
\x20       let t = Teller { depth };\n\
\x20       let cx = t.file();\n\
\x20       if cx == 0 {\n\
\x20           return 0;\n\
\x20       }\n\
\x20       t.tell(cx)\n\
\x20   }\n\
}\n\n\
impl Teller {\n\
\x20   fn file(&self) -> u32 { util::load(self.depth) }\n\
\x20   fn tell(&self, n: u32) -> u32 { self.body(n) + self.file() }\n\
\x20   fn body(&self, n: u32) -> u32 { n }\n\
}\n\n\
fn unused_helper() -> u32 { 1 }\n\n\
#[cfg(test)]\n\
mod tests {\n\
\x20   use super::*;\n\
\x20   #[test]\n\
\x20   fn tells() { assert_eq!(Engine.story(1), 2); }\n\
}\n";

#[test]
fn an_entry_that_calls_through_locals_is_not_a_leaf() {
    let r = engine(&[
        (
            "crates/a/Cargo.toml",
            "[package]\nname = \"a\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        ),
        (
            "crates/a/src/lib.rs",
            "mod story;\nmod util;\npub use story::Engine;\n",
        ),
        ("crates/a/src/story.rs", RUST_STORY),
        ("crates/a/src/util.rs", "pub fn load(d: u32) -> u32 { d }\n"),
        (
            "crates/a/src/cli.rs",
            "use crate::story::Engine;\n\npub fn main() {\n    let e = Engine;\n    println!(\"{}\", e.story(2));\n}\n",
        ),
        (
            "crates/a/tests/it.rs",
            "use a::Engine;\n\n#[test]\nfn it() {\n    assert_eq!(Engine.story(1), 2);\n}\n",
        ),
    ]);
    let v = r.e.file_view("crates/a/src/story.rs").unwrap();
    agrees_with_stories(&r.e, &v);

    // The story of `Engine.story` reaches `Teller.file` and `Teller.tell`: so does its card.
    let story = v
        .functions
        .iter()
        .find(|f| f.name == "Engine.story")
        .unwrap();
    let told = told_here(&r.e, &v.path, "Engine.story");
    assert!(
        told.contains("Teller.file") && told.contains("Teller.tell"),
        "{told:?}"
    );
    assert!(
        story.level > 0,
        "an entry that calls into the file is not a leaf"
    );
    assert_eq!(
        v.layers,
        v.functions.iter().map(|f| f.level).max().unwrap() + 1
    );
    let tell = v
        .functions
        .iter()
        .find(|f| f.name == "Teller.tell")
        .unwrap();
    assert!(story.level > tell.level);

    // Tests are marked, so the page can keep them out of the way.
    assert!(
        v.functions
            .iter()
            .find(|f| f.name == "tests.tells")
            .unwrap()
            .test
    );
    assert!(!story.test);

    assert_eq!(
        v.purpose
            .as_ref()
            .map(|p| (p.text.as_str(), p.doc, p.start)),
        Some(("Stories: what a function calls, in order.", true, 1))
    );
}

#[test]
fn uses_name_the_calling_line_with_code_before_tests() {
    let r = engine(&[
        (
            "src/lib/api.ts",
            "// The public API of the library.\n\nexport function handle(n: number) {\n  return n * 2;\n}\n\nexport function spare() {}\n\nexport interface Options { deep: boolean }\n",
        ),
        (
            "src/app/main.ts",
            "import { handle } from \"../lib/api\";\n\nfunction prepare() {\n  return 1;\n}\n\nexport function main() {\n  const n = prepare();\n  return handle(n);\n}\n",
        ),
        (
            "src/app/other.ts",
            "import { handle, type Options } from \"../lib/api\";\n\nexport function other(o: Options) {\n  return handle(o.deep ? 1 : 2);\n}\n",
        ),
        (
            "src/lib/api.test.ts",
            "import { handle } from \"./api\";\n\nfunction check() {\n  handle(1);\n}\ncheck();\n",
        ),
        (
            "src/ns.ts",
            "import * as api from \"./lib/api\";\n\nexport const all = api;\n",
        ),
    ]);
    let v = r.e.file_view("src/lib/api.ts").unwrap();
    let u = &v.used_by;
    assert_eq!((u.files, u.test_files), (3, 1));

    let handle = u.symbols.iter().find(|s| s.name == "handle").unwrap();
    assert_eq!((handle.files, handle.test_files, handle.callers), (2, 1, 3));
    // Folders of code first, tests last.
    let tests: Vec<bool> = handle.groups.iter().map(|g| g.test).collect();
    assert_eq!(tests, vec![false, true]);
    assert_eq!(handle.groups[0].folder, "src/app");
    // The line is where the call is, not where the caller starts.
    let main = handle.groups[0]
        .refs
        .iter()
        .find(|x| x.path == "src/app/main.ts")
        .unwrap();
    assert_eq!(
        (main.by.as_deref(), main.line, main.kind),
        (Some("main"), 9, UseKind::Call)
    );
    let test = &handle.groups[1].refs[0];
    assert_eq!(
        (test.path.as_str(), test.by.as_deref(), test.line),
        ("src/lib/api.test.ts", Some("check"), 4)
    );
    // The card counts the same callers.
    let card = v.functions.iter().find(|f| f.name == "handle").unwrap();
    assert_eq!(card.external_callers, handle.callers);

    // A type is used by the file that names it.
    let options = u.symbols.iter().find(|s| s.name == "Options").unwrap();
    assert_eq!(options.files, 1);
    assert_eq!(options.groups[0].refs[0].path, "src/app/other.ts");
    assert_ne!(options.groups[0].refs[0].kind, UseKind::Call);

    // An import of everything is a use of the file itself; an export nobody uses is listed last.
    let whole = u.whole.as_ref().unwrap();
    assert_eq!(whole.groups[0].refs[0].path, "src/ns.ts");
    let spare = u.symbols.last().unwrap();
    assert_eq!(
        (spare.name.as_str(), spare.files, spare.test_files),
        ("spare", 0, 0)
    );
    // Most used first.
    assert_eq!(u.symbols[0].name, "handle");

    assert_eq!(
        v.purpose.as_ref().map(|p| (p.text.as_str(), p.doc)),
        Some(("The public API of the library.", false))
    );
}

#[test]
fn dependencies_are_grouped_by_folder_with_the_files_own_first() {
    let r = engine(&[
        (
            "src/app/main.ts",
            "import { readFileSync } from \"node:fs\";\nimport { handle } from \"../lib/api\";\nimport type { Options } from \"../lib/types\";\nimport { near } from \"./near\";\nimport { gone } from \"./gone\";\n\nexport function main(o: Options) {\n  near();\n  return handle(readFileSync(\"x\", \"utf8\").length);\n}\n",
        ),
        ("src/app/near.ts", "export function near() {}\n"),
        (
            "src/lib/api.ts",
            "export function handle(n: number) { return n; }\n",
        ),
        (
            "src/lib/types.ts",
            "export interface Options { deep: boolean }\n",
        ),
    ]);
    let v = r.e.file_view("src/app/main.ts").unwrap();
    agrees_with_stories(&r.e, &v);
    let d = &v.depends_on;
    let shape: Vec<(&str, DepKind, Vec<&str>)> = d
        .iter()
        .map(|g| {
            (
                g.folder.as_str(),
                g.kind,
                g.items.iter().map(|i| i.name.as_str()).collect(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        vec![
            ("src/app", DepKind::Repo, vec!["near.ts"]),
            ("src/lib", DepKind::Repo, vec!["api.ts", "types.ts"]),
            ("", DepKind::Package, vec!["fs"]),
            ("", DepKind::Unresolved, vec!["./gone"]),
        ]
    );
    let api = &d[1].items[0];
    assert_eq!(
        (api.path.as_deref(), api.names.as_slice(), api.line),
        (Some("src/lib/api.ts"), &["handle".to_string()][..], 2)
    );
    assert!(!api.type_only && !api.by_call);
    assert!(d[1].items[1].type_only);
    // Calls into a dependency come from the stories of this file's functions.
    let main_story = r.e.story("src/app/main.ts", "main", 1).unwrap();
    assert_eq!(api.calls > 0, main_story.resolved > 0);
}

#[test]
fn a_method_reached_without_an_import_is_a_dependency_by_call() {
    let r = engine(&[
        (
            "crates/a/Cargo.toml",
            "[package]\nname = \"a\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        ),
        (
            "crates/a/src/lib.rs",
            "mod one;\nmod two;\npub struct Engine;\n",
        ),
        (
            "crates/a/src/one.rs",
            "use crate::Engine;\n\nimpl Engine {\n    pub fn first(&self) -> u32 { self.second() }\n}\n",
        ),
        (
            "crates/a/src/two.rs",
            "use crate::Engine;\n\nimpl Engine {\n    pub fn second(&self) -> u32 { 2 }\n}\n",
        ),
    ]);
    let v = r.e.file_view("crates/a/src/one.rs").unwrap();
    let reached = r
        .e
        .story("crates/a/src/one.rs", "Engine.first", 1)
        .unwrap()
        .items
        .iter()
        .any(|it| matches!(it, StoryItem::Call { target: Some(t), .. } if t.path == "crates/a/src/two.rs"));
    let two = v
        .depends_on
        .iter()
        .flat_map(|g| &g.items)
        .find(|i| i.path.as_deref() == Some("crates/a/src/two.rs"));
    // Whatever the story reaches, the page lists; nothing else puts `two.rs` here.
    assert_eq!(two.is_some(), reached);
    if let Some(two) = two {
        assert!(two.by_call && two.calls == 1 && two.line == 4);
        assert_eq!(two.names, vec!["Engine.second".to_string()]);
    }
    // And `two.rs` is used by `one.rs`, at the line of the call.
    let used = r.e.file_view("crates/a/src/two.rs").unwrap().used_by;
    let second = used.symbols.iter().find(|s| s.name == "Engine.second");
    if reached {
        let x = &second.unwrap().groups[0].refs[0];
        assert_eq!(
            (x.path.as_str(), x.by.as_deref(), x.line),
            ("crates/a/src/one.rs", Some("Engine.first"), 4)
        );
    }
}

#[test]
fn files_without_call_flow_still_have_a_neighbourhood() {
    let r = engine(&[
        (
            "go/relay/relay.go",
            "// Package relay forwards events.\npackage relay\n\nimport \"fmt\"\n\nfunc Send() {\n\tfmt.Println(\"x\")\n}\n",
        ),
        (
            "web/app.ts",
            "import data from \"./data.json\";\n\nexport function size() {\n  return data.length;\n}\n",
        ),
        ("web/data.json", "[1, 2, 3]\n"),
        ("solo.ts", "export function solo() {\n  return 1;\n}\n"),
    ]);
    let go = r.e.file_view("go/relay/relay.go").unwrap();
    assert!(go.links.is_empty() && go.functions.iter().all(|f| f.story.is_none()));
    assert_eq!(
        go.purpose.as_ref().map(|p| (p.text.as_str(), p.doc)),
        Some(("Package relay forwards events.", true))
    );

    let json = r.e.file_view("web/data.json").unwrap();
    assert!(json.purpose.is_none() && json.depends_on.is_empty());
    assert_eq!(json.used_by.files, 1);
    let whole = json
        .used_by
        .symbols
        .iter()
        .chain(json.used_by.whole.iter())
        .next()
        .unwrap();
    assert_eq!(whole.groups[0].refs[0].path, "web/app.ts");
    assert_eq!(whole.groups[0].refs[0].line, 1);

    // A file nothing uses and that uses nothing says so with empty lists, not with an error.
    let solo = r.e.file_view("solo.ts").unwrap();
    assert_eq!((solo.used_by.files, solo.used_by.test_files), (0, 0));
    assert!(solo.depends_on.is_empty() && solo.links.is_empty() && solo.purpose.is_none());
    assert_eq!(
        solo.used_by
            .symbols
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        vec!["solo"]
    );
    assert_eq!(solo.functions[0].story.as_ref().map(|s| s.here), Some(0));
}
