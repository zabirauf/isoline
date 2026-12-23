//! The scope map on a small repo: boxes, order, evidence, groups and entry points.

use std::path::Path;
use std::sync::Arc;

use iso_core::ipc::{EntryKind, ScopeBox, ScopeKind, ScopeView};
use iso_engine::Engine;

fn write(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

struct Repo {
    engine: Arc<Engine>,
    src: tempfile::TempDir,
    _data: tempfile::TempDir,
}

fn repo(files: &[(&str, &str)]) -> Repo {
    let src = tempfile::tempdir().unwrap();
    for (path, text) in files {
        write(src.path(), path, text);
    }
    let data = tempfile::tempdir().unwrap();
    let engine = Engine::open_with_data(src.path(), data.path()).unwrap();
    engine.index().unwrap();
    Repo {
        engine,
        src,
        _data: data,
    }
}

const MAIN: &str = "// Starts the shop from the command line.\nimport { handle } from \"./api/handle\";\n\nfunction main() {\n  handle(1);\n}\nmain();\n";
const HANDLE: &str = "import { find } from \"../store/find\";\nimport type { Item } from \"../model/item\";\n\nexport function handle(id: number): Item {\n  return find(id);\n}\n";
const FIND: &str = "import { check } from \"../model/item\";\n\nexport function find(id: number) {\n  return check(id);\n}\n";
const ITEM: &str = "import { find } from \"../store/find\";\n\nexport interface Item { id: number }\nexport function check(id: number): Item {\n  return { id };\n}\nexport const lazy = () => find;\n";

/// main -> api -> store <-> model, with tests and data beside them.
fn shop() -> Repo {
    repo(&[
        (
            "README.md",
            "# Shop\n\n[![CI](a.svg)](b)\n\nA **small** shop for plants. It sells.\n",
        ),
        ("src/main.ts", MAIN),
        ("src/api/handle.ts", HANDLE),
        (
            "src/api/README.md",
            "# api\n\nAnswers requests from the web page.\n",
        ),
        (
            "src/api/handle.test.ts",
            "import { handle } from \"./handle\";\nimport { find } from \"../store/find\";\nfind(handle(1).id);\n",
        ),
        ("src/store/find.ts", FIND),
        (
            "src/store/find2.ts",
            "import { check } from \"../model/item\";\nexport const again = () => check(2);\n",
        ),
        ("src/model/item.ts", ITEM),
        (
            "src/checks.suite.ts",
            "import { it } from \"vitest\";\nimport { handle } from \"./api/handle\";\nit(\"works\", () => handle(1));\n",
        ),
        ("src/data/plants.json", "{}\n"),
        ("tests/all.ts", "import \"../src/main\";\n"),
    ])
}

fn ids(v: &ScopeView) -> Vec<&str> {
    v.boxes.iter().map(|b| b.id.as_str()).collect()
}

fn find<'a>(v: &'a ScopeView, id: &str) -> &'a ScopeBox {
    v.boxes
        .iter()
        .find(|b| b.id == id)
        .unwrap_or_else(|| panic!("no box {id} in {:?}", ids(v)))
}

#[test]
fn users_stand_above_what_they_use() {
    let r = shop();
    // The root holds only `src` once tests and data are left out, so it opens `src`.
    let v = r.engine.scope("").unwrap();
    assert_eq!(v.path, "src");
    assert_eq!(
        ids(&v),
        ["src/main.ts", "src/api", "src/store", "src/model"]
    );
    let rows: Vec<u32> = v.boxes.iter().map(|b| b.row).collect();
    assert!(rows.is_sorted() && rows[0] < rows[3], "{rows:?}");
    assert_eq!(v.doc.as_deref(), Some("A small shop for plants."));
    assert_eq!(find(&v, "src/api").kind, ScopeKind::Folder);
    assert_eq!(
        find(&v, "src/api").doc.as_deref(),
        Some("Answers requests from the web page.")
    );
    assert_eq!(
        find(&v, "src/main.ts").doc.as_deref(),
        Some("Starts the shop from the command line.")
    );
    // One import of four goes back up: model -> store.
    let up: Vec<(&str, &str)> = v
        .links
        .iter()
        .filter(|l| l.upward)
        .map(|l| (l.from.as_str(), l.to.as_str()))
        .collect();
    assert_eq!(up, [("src/model", "src/store")]);
    assert!((v.upward - 0.2).abs() < 0.01, "{}", v.upward);
}

#[test]
fn tests_and_type_imports_make_no_links_but_are_counted() {
    let r = shop();
    let v = r.engine.scope("src").unwrap();
    // `handle.ts` imports only a type from the model; `handle.test.ts` uses the store.
    assert!(
        !v.links
            .iter()
            .any(|l| l.from == "src/api" && l.to == "src/model")
    );
    let l = v
        .links
        .iter()
        .find(|l| l.from == "src/api" && l.to == "src/store")
        .unwrap();
    assert_eq!((l.imports, l.calls), (1, 1));
    // `checks.suite.ts` is a test because it imports vitest.
    assert_eq!((v.test_files, v.other_files), (2, 2));
    assert_eq!(find(&v, "src/api").test_files, 1);
    assert_eq!(find(&v, "src/api").files, 1);
}

#[test]
fn key_symbols_count_users_in_other_parts() {
    let r = shop();
    let v = r.engine.scope("src").unwrap();
    let model = find(&v, "src/model");
    assert_eq!(model.key_symbols[0].name, "check");
    assert_eq!(model.key_symbols[0].used_by, 2);
    assert_eq!(model.fan_in, 2);
    assert_eq!(model.fan_out, 1);
}

#[test]
fn link_evidence_is_the_lines_that_prove_it() {
    let r = shop();
    let e = r.engine.scope_link("src", "src/api", "src/store").unwrap();
    assert_eq!(e.len(), 2, "{e:?}");
    assert_eq!((e[0].call, e[0].line), (false, 1));
    assert_eq!(e[0].names, ["find"]);
    assert_eq!((e[1].call, e[1].line), (true, 5));
    assert!(e.iter().all(|e| e.from_path == "src/api/handle.ts"));
    // A type-only import proves no link.
    assert!(
        r.engine
            .scope_link("src", "src/api", "src/model")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_folder_seen_from_inside() {
    let r = shop();
    let v = r.engine.scope("src/store").unwrap();
    assert!(v.boxes.iter().all(|b| b.kind == ScopeKind::File));
    let out = |v: &[iso_core::ipc::ScopeOutside]| -> Vec<(String, u32)> {
        v.iter().map(|o| (o.path.clone(), o.imports)).collect()
    };
    assert_eq!(
        out(&v.used_by),
        [("src/api".into(), 1), ("src/model".into(), 1)]
    );
    assert_eq!(out(&v.uses), [("src/model".into(), 2)]);
    let names: Vec<&str> = v.crumbs[1..].iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["src", "store"]);
}

#[test]
fn one_file_and_unknown_paths() {
    let r = shop();
    let v = r.engine.scope("src/store/find.ts").unwrap();
    assert_eq!(ids(&v), ["src/store/find.ts"]);
    assert_eq!(v.boxes[0].children, 0);
    assert_eq!(v.boxes[0].key_symbols[0].name, "find");
    assert!(r.engine.scope("src/nothing").is_err());
}

#[test]
fn a_folder_of_tests_shows_its_tests() {
    let r = shop();
    let v = r.engine.scope("tests").unwrap();
    assert_eq!(ids(&v), ["tests/all.ts"]);
    assert_eq!(v.test_files, 0);
    let v = r.engine.scope("src/data").unwrap();
    assert_eq!(ids(&v), ["src/data/plants.json"]);
}

#[test]
fn many_folders_become_boxes_and_a_list_that_opens() {
    let mut files: Vec<(String, String)> = (0..60)
        .map(|i| {
            (
                format!("plugins/p{i:02}/index.ts"),
                "export const x = 1;\n".repeat(60 - i),
            )
        })
        .collect();
    files.push(("app.ts".into(), "import \"./plugins/p00/index\";\n".into()));
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let r = repo(&files);
    let v = r.engine.scope("plugins").unwrap();
    // The twelve largest are drawn. No box stands for the others: they are named, largest
    // first, and counted, the ones not named included.
    assert_eq!(v.boxes.len(), 12);
    assert!(v.boxes.iter().all(|b| b.kind == ScopeKind::Folder));
    assert_eq!(v.rest.len(), 40);
    assert_eq!(v.rest[0].id, "plugins/p12");
    assert_eq!((v.rest[0].files, v.rest[0].lines), (1, 48));
    assert!(v.rest.is_sorted_by(|a, b| a.lines >= b.lines));
    assert_eq!((v.rest_parts, v.rest_files), (48, 48));
    assert_eq!(v.rest_lines, (1..=48).sum::<u32>());
    assert_eq!(v.rest_id.as_deref(), Some("plugins/*"));
    // Every level of the list opens, down to single folders.
    let inside = r.engine.scope("plugins/*").unwrap();
    assert_eq!(inside.path, "plugins/*");
    assert!(inside.rest.is_empty());
    assert_eq!(inside.crumbs.last().unwrap().path, "plugins/*");
    assert_eq!(inside.crumbs.last().unwrap().name, "48 more folders");
    assert_eq!(inside.boxes.iter().map(|b| b.files).sum::<u32>(), 48);
    let run = r.engine.scope(&inside.boxes[0].id).unwrap();
    assert!(run.boxes.iter().all(|b| b.kind == ScopeKind::Folder));
    assert_eq!(
        run.boxes.iter().map(|b| b.files).sum::<u32>(),
        inside.boxes[0].files
    );
}

/// 14 parts that a program runs through, and 6 large ones that nothing uses.
fn wide() -> Repo {
    let mut files: Vec<(String, String)> = Vec::new();
    let mut imports = String::new();
    let mut calls = String::new();
    for i in 0..14 {
        files.push((
            format!("src/step{i:02}/run.ts"),
            format!(
                "import {{ log }} from \"../log\";\nexport function step{i}() {{\n  log();\n}}\n"
            ),
        ));
        imports += &format!("import {{ step{i} }} from \"./step{i:02}/run\";\n");
        calls += &format!("  step{i}();\n");
    }
    for i in 0..6 {
        files.push((
            format!("src/bulk{i}/data.ts"),
            "export const table = [1, 2, 3];\n".repeat(200),
        ));
    }
    files.push((
        "src/entry.ts".into(),
        format!("{imports}function start() {{\n{calls}}}\nstart();\n"),
    ));
    files.push(("src/log.ts".into(), "export function log() {}\n".into()));
    files.push(("src/notes.ts".into(), "export const notes = 1;\n".into()));
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    repo(&files)
}

#[test]
fn boxes_go_to_what_matters_and_the_rest_is_named() {
    let r = wide();
    let v = r.engine.scope("src").unwrap();
    assert_eq!(v.flows, 1);
    // The file where the program starts has a box, small as it is, and says so.
    let entry = find(&v, "src/entry.ts");
    assert!(entry.starts && entry.flows == 1);
    // `log.ts` is one line, but every step uses it and the flow passes it.
    let log = find(&v, "src/log.ts");
    assert_eq!((log.flows, log.starts), (1, false));
    // Twelve boxes by importance and the start file.
    assert_eq!(v.boxes.len(), 13);
    assert_eq!(
        v.boxes
            .iter()
            .filter(|b| b.id.starts_with("src/bulk"))
            .count(),
        6
    );
    // Nothing vanishes: what has no box is named with its size, and the sizes add up.
    assert_eq!(v.rest_parts as usize, v.rest.len());
    assert!(v.rest.iter().any(|p| p.id == "src/notes.ts"));
    assert!(v.rest.iter().all(|p| p.files == 1 && p.lines > 0));
    assert_eq!(v.rest_files as usize, v.rest.len());
    assert_eq!(v.rest_lines, v.rest.iter().map(|p| p.lines).sum::<u32>());
    let drawn = v.boxes.iter().filter(|b| b.id.starts_with("src/step"));
    assert_eq!(drawn.count() + v.rest.len(), 14 + 1);
    // No link is drawn to a part without a box, but the links are known.
    let named: Vec<&str> = v.rest.iter().map(|p| p.id.as_str()).collect();
    assert!(v.links.iter().all(|l| !named.contains(&l.from.as_str())));
    let step = v
        .rest
        .iter()
        .find(|p| p.id.starts_with("src/step"))
        .unwrap();
    assert_eq!(step.flows, 1);
    assert!(
        v.rest_links
            .iter()
            .any(|l| l.from == "src/entry.ts" && l.to == step.id && l.calls == 1)
    );
    assert!(
        v.rest_links
            .iter()
            .any(|l| l.from == step.id && l.to == "src/log.ts")
    );
    // The lines behind such a link are there to read.
    let e = r
        .engine
        .scope_link("src", "src/entry.ts", &step.id)
        .unwrap();
    assert!(e.iter().any(|e| e.call) && e.iter().any(|e| !e.call));
}

#[test]
fn a_part_can_be_asked_onto_the_map() {
    let r = wide();
    let plain = r.engine.scope("src").unwrap();
    let step = plain.rest.iter().find(|p| p.id.starts_with("src/step"));
    let id = step.unwrap().id.clone();
    let v = r
        .engine
        .scope_showing("src", std::slice::from_ref(&id))
        .unwrap();
    assert_eq!(v.boxes.len(), plain.boxes.len() + 1);
    assert_eq!(v.rest_parts, plain.rest_parts - 1);
    assert!(v.rest.iter().all(|p| p.id != id));
    // As a box it has its links drawn, and its place in the order.
    let b = find(&v, &id);
    assert!(b.row > find(&v, "src/entry.ts").row);
    assert!(
        v.links
            .iter()
            .any(|l| l.from == "src/entry.ts" && l.to == id)
    );
    assert!(v.links.iter().any(|l| l.from == id && l.to == "src/log.ts"));
    // Asking changes nothing for the next reader of the plain view, and a path that is not
    // in the folder is ignored.
    assert_eq!(r.engine.scope("src").unwrap(), plain);
    let odd = r.engine.scope_showing("src", &["src/nothing".into()]);
    assert_eq!(odd.unwrap().boxes, plain.boxes);
}

#[test]
fn a_box_says_where_its_sentence_is_from() {
    let r = repo(&[
        (
            "app/package.json",
            "{ \"name\": \"shell\", \"description\": \"Command line of the shell package\" }\n",
        ),
        (
            "app/ui/package.json",
            "{ \"name\": \"ui\", \"description\": \"The windows of the shop\" }\n",
        ),
        (
            "app/ui/src/page.ts",
            "export function page() {}\nexport const a = 1;\nexport const b = 2;\n",
        ),
        (
            "app/ui/src/form.ts",
            "export function form() {}\nexport const c = 1;\nexport const d = 2;\n",
        ),
        (
            "app/core/README.md",
            "# core\n\nKeeps the stock of the shop.\n",
        ),
        (
            "app/core/stock.ts",
            "// Counts what is on the shelves.\n\nexport function count() {}\n",
        ),
        ("app/core/price.ts", "export function price() {}\n"),
        ("lib/tools/a.ts", "export function a() {}\n"),
        ("lib/tools/b.ts", "export function b() {}\n"),
        ("lib/more/c.ts", "export function c() {}\n"),
    ]);
    let v = r.engine.scope("").unwrap();
    // `app/package.json` describes a package that holds none of the code under `app`: the
    // code is in `app/ui`, a package of its own, and in `app/core`. Its sentence is not the
    // folder's. What the folder holds is said instead.
    let app = find(&v, "app");
    assert_eq!((app.doc.as_deref(), app.doc_from.as_deref()), (None, None));
    assert_eq!(app.parts, ["ui", "core"]);
    assert_eq!(find(&v, "lib").parts, ["tools", "more"]);
    let inside = r.engine.scope("app").unwrap();
    assert_eq!(inside.doc, None);
    // A package's own manifest does describe it, and the box says that it is the manifest.
    let ui = find(&inside, "app/ui");
    assert_eq!(ui.doc.as_deref(), Some("The windows of the shop"));
    assert_eq!(ui.doc_from.as_deref(), Some("app/ui/package.json"));
    assert!(ui.parts.is_empty());
    let core = find(&inside, "app/core");
    assert_eq!(core.doc.as_deref(), Some("Keeps the stock of the shop."));
    assert_eq!(core.doc_from.as_deref(), Some("app/core/README.md"));
    let files = r.engine.scope("app/core").unwrap();
    assert_eq!(files.doc_from.as_deref(), Some("app/core/README.md"));
    let stock = find(&files, "app/core/stock.ts");
    assert_eq!(stock.doc_from.as_deref(), Some("app/core/stock.ts"));
    assert_eq!(find(&files, "app/core/price.ts").doc_from, None);
}

/// A web page and the program that answers it, joined by nothing a parser calls a call.
fn two_processes() -> Repo {
    repo(&[
        (
            "ui/api.ts",
            "declare function invoke(name: string): void;\nexport function openRepo() {\n  invoke(\"open_repo\");\n}\n",
        ),
        ("ui/page.ts", "export function page() {}\n"),
        (
            "backend/src/lib.rs",
            "pub fn open_repo() {}\n\npub fn close_repo() {}\n",
        ),
    ])
}

/// Adds an edge of a kind of its own from `openRepo` to `open_repo`, as a parser that knows
/// the framework would.
fn link(r: &Repo, kind: &str) {
    r.engine
        .index
        .write(|tx| {
            let id = |name: &str| -> i64 {
                tx.query_row("SELECT id FROM symbols WHERE name = ?1", [name], |r| {
                    r.get(0)
                })
                .unwrap()
            };
            let file: i64 = tx
                .query_row("SELECT id FROM files WHERE path = 'ui/api.ts'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            tx.execute(
                "INSERT INTO edges (from_symbol, to_symbol, kind, confidence, line, from_file)
                 VALUES (?1, ?2, ?3, 'exact', 3, ?4)",
                iso_index::rusqlite::params![id("openRepo"), id("open_repo"), kind, file],
            )?;
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_link_that_is_not_a_call_is_shown_as_its_own_kind() {
    let r = two_processes();
    // Without such an edge the two parts have no link: the map cannot see one.
    let v = r.engine.scope("").unwrap();
    assert_eq!(ids(&v).len(), 2);
    assert!(v.links.is_empty());
    link(&r, "command");
    let v = r.engine.scope("").unwrap();
    assert_eq!(v.links.len(), 1, "{:?}", v.links);
    let l = &v.links[0];
    assert_eq!((l.from.as_str(), l.to.as_str()), ("ui", "backend"));
    // Not counted as an import or a call: a reader cannot follow it within one program.
    assert_eq!((l.imports, l.calls, l.upward), (0, 0, false));
    assert_eq!(l.other.len(), 1);
    assert_eq!((l.other[0].kind.as_str(), l.other[0].count), ("command", 1));
    // It places the parts as a call would: the sender above the handler.
    assert!(find(&v, "ui").row < find(&v, "backend").row);
    let e = r.engine.scope_link("", "ui", "backend").unwrap();
    assert_eq!(e.len(), 1, "{e:?}");
    assert_eq!(e[0].kind.as_deref(), Some("command"));
    assert_eq!((e[0].from_path.as_str(), e[0].line), ("ui/api.ts", 3));
    assert_eq!(e[0].to_path, "backend/src/lib.rs");
    assert_eq!(e[0].names, ["open_repo"]);
    // Inside the sender, the link shows as a use of the other part.
    let inside = r.engine.scope("ui").unwrap();
    assert_eq!(inside.uses.len(), 1);
    assert_eq!(inside.uses[0].path, "backend");
    // A new engine reads the kind from the file beside the index.
    let file = r.engine.index.path().with_file_name("scope.bin");
    wait_for(&file);
    let again = Engine::open_with_data(r.src.path(), r._data.path()).unwrap();
    assert_eq!(again.scope("").unwrap().links, v.links);
}

#[test]
fn a_plain_call_into_another_language_is_not_drawn_as_a_call() {
    let r = two_processes();
    // However the parser stores a link across the boundary: as a call it would look like a
    // call that can be followed in one program, which it is not.
    link(&r, "call");
    let v = r.engine.scope("").unwrap();
    let l = &v.links[0];
    assert_eq!((l.imports, l.calls), (0, 0));
    assert_eq!(l.other[0].kind, "cross-language");
    let e = r.engine.scope_link("", "ui", "backend").unwrap();
    assert_eq!(e[0].kind.as_deref(), Some("cross-language"));
    assert!(e[0].call);
}

#[test]
fn entry_points_start_with_programs() {
    let r = repo(&[
        ("src/main.ts", MAIN),
        ("src/api/handle.ts", HANDLE),
        ("src/store/find.ts", FIND),
        ("src/model/item.ts", ITEM),
        (
            "src/commands/status.ts",
            "import { find } from \"../store/find\";\nexport function statusCommand() {\n  find(1);\n}\nexport function formatStatusCommand() {\n  return find(1);\n}\n",
        ),
        (
            "src/jobs/nightly.ts",
            "import { find } from \"../store/find\";\n/** Cleans up at night. */\nexport function nightly() {\n  find(1);\n}\n",
        ),
        ("scripts/release.ts", "function main() {}\nmain();\n"),
        ("src/main.test.ts", "function main() {}\n"),
        (
            "server/views.py",
            "from flask import Flask\n\napp = Flask(__name__)\n\n\n@app.route(\"/\")\ndef index():\n    return \"\"\n",
        ),
    ]);
    let e = r.engine.entry_points("", 10).unwrap();
    let got: Vec<(&str, EntryKind)> = e.iter().map(|e| (e.unit.as_str(), e.kind)).collect();
    assert_eq!(
        got,
        [
            ("main", EntryKind::Main),
            ("statusCommand", EntryKind::Command),
            ("index", EntryKind::Handler),
            ("nightly", EntryKind::Export),
        ]
    );
    assert_eq!(e[0].path, "src/main.ts");
    assert_eq!(
        e[0].doc.as_deref(),
        Some("Starts the shop from the command line.")
    );
    // src, src/api, src/store and src/model.
    assert_eq!(e[0].reach, 4);
    assert_eq!(e[3].doc.as_deref(), Some("Cleans up at night."));
    // Nothing in the repo calls it, and no file uses the file it is in.
    assert_eq!(e[3].used_by, 0);
    // Scripts only where there is nothing else.
    let s = r.engine.entry_points("scripts", 10).unwrap();
    assert_eq!(s[0].path, "scripts/release.ts");
    assert_eq!(r.engine.entry_points("", 1).unwrap().len(), 1);
}

#[test]
fn a_component_that_only_renders_is_not_a_start() {
    let r = repo(&[
        (
            "src/main.ts",
            "import { go } from './go';\nexport function main() { go(); }\nmain();\n",
        ),
        ("src/go.ts", "export function go() { return 1; }\n"),
        (
            "ui/index.tsx",
            "import { App } from './App';\nrender(<App />);\n",
        ),
        ("ui/App.tsx", "export function App() { return <main />; }\n"),
    ]);
    let e = r.engine.entry_points("", 10).unwrap();
    assert!(e.iter().any(|e| e.unit == "main"), "{e:?}");
    assert!(e.iter().all(|e| e.unit != "App"), "{e:?}");
}

#[test]
fn a_library_shows_what_others_call_and_does_not_call_it_a_start() {
    let r = repo(&[
        (
            "crates/app/Cargo.toml",
            "[package]\nname = \"app\"\n\n[dependencies]\nstore = { path = \"../store\" }\n",
        ),
        (
            "crates/app/src/main.rs",
            "use store::open;\n\nfn main() {\n    open();\n    store::open();\n}\n",
        ),
        ("crates/store/Cargo.toml", "[package]\nname = \"store\"\n"),
        (
            "crates/store/src/lib.rs",
            "mod disk;\n\n/// Opens the store.\npub fn open() {\n    disk::read();\n}\n\n/// Counts the rows.\npub fn row_count() -> u32 {\n    disk::read();\n    0\n}\n",
        ),
        ("crates/store/src/disk.rs", "pub fn read() {}\n"),
    ]);
    let kinds = |path: &str| -> Vec<(String, EntryKind, u32)> {
        let e = r.engine.entry_points(path, 10).unwrap();
        e.into_iter().map(|e| (e.unit, e.kind, e.used_by)).collect()
    };
    // `row_count` is public and nothing calls it. That does not make it a place to start:
    // the crate's users are in the repo, and they do not use it.
    let store = kinds("crates/store");
    assert_eq!(store, [("open".into(), EntryKind::Used, 1)]);
    // The program comes first where there is one, and what it calls in the library after it.
    let all = kinds("crates");
    assert_eq!(all[0], ("main".into(), EntryKind::Main, 0));
    assert!(all.iter().all(|e| e.0 != "row_count"), "{all:?}");
    // In the whole repo nothing is outside: what the parts call of each other is listed.
    let root = kinds("");
    assert_eq!(root[0].1, EntryKind::Main);
    assert!(
        root.contains(&("open".into(), EntryKind::Used, 1)),
        "{root:?}"
    );
}

#[test]
fn a_crate_used_by_path_alone_is_linked_by_its_manifest() {
    let r = repo(&[
        (
            "crates/app/Cargo.toml",
            "[package]\nname = \"app\"\n\n[dependencies]\ncore = { path = \"../core\" }\n",
        ),
        (
            "crates/app/src/main.rs",
            "fn main() {\n    core::go();\n}\n",
        ),
        (
            "crates/core/Cargo.toml",
            "[package]\nname = \"core\"\ndescription = \"What everything stands on.\"\n",
        ),
        ("crates/core/src/lib.rs", "pub fn go() {}\n"),
    ]);
    let v = r.engine.scope("crates").unwrap();
    assert_eq!(ids(&v), ["crates/app", "crates/core"]);
    assert_eq!(v.links.len(), 1);
    assert_eq!(
        find(&v, "crates/core").doc.as_deref(),
        Some("What everything stands on.")
    );
    let e = r
        .engine
        .scope_link("crates", "crates/app", "crates/core")
        .unwrap();
    assert_eq!(e[0].from_path, "crates/app/Cargo.toml");
    assert_eq!(e[0].line, 5);
}

#[test]
fn an_edit_shows_in_the_next_view() {
    let r = shop();
    assert_eq!(r.engine.scope("src").unwrap().boxes.len(), 4);
    write(
        r.src.path(),
        "src/mail/send.ts",
        "import { find } from \"../store/find\";\nexport const send = () => find(1);\n",
    );
    r.engine
        .index_paths(&["src/mail/send.ts".to_string()])
        .unwrap();
    let v = r.engine.scope("src").unwrap();
    assert!(ids(&v).contains(&"src/mail"));
    assert!(
        v.links
            .iter()
            .any(|l| l.from == "src/mail" && l.to == "src/store")
    );
}

#[test]
fn a_call_without_an_import_is_a_link_and_an_import_is_not_counted_twice() {
    use iso_core::{Confidence, EdgeKind, FileId, SymbolId, SymbolKind};
    let r = repo(&[
        ("src/app/run.ts", "export function run() {}\n"),
        (
            "src/web/page.ts",
            "import { parse } from \"../text\";\nexport function page() {\n  parse();\n}\n",
        ),
        ("src/text/index.ts", "export * from \"./inner/parse\";\n"),
        (
            "src/text/inner/parse.ts",
            "export function parse() {}\nexport function lex() {}\n",
        ),
    ]);
    // `run` calls `parse` and `lex` by path alone, as Rust code can.
    let sym = |path: &str, name: &str| SymbolId::new(path, name, SymbolKind::Function);
    let edge = |to: &str, line| iso_index::EdgeRow {
        from_symbol: sym("src/app/run.ts", "run"),
        to_symbol: Some(sym("src/text/inner/parse.ts", to)),
        to_external: None,
        kind: EdgeKind::Call,
        confidence: Confidence::Heuristic,
        line,
        from_file: FileId::of_path("src/app/run.ts"),
    };
    assert!(r.engine.scope("src").unwrap().links.len() == 1);
    r.engine
        .index
        .write(|tx| {
            iso_index::replace_edges_from_file(
                tx,
                FileId::of_path("src/app/run.ts"),
                &[edge("parse", 4), edge("lex", 5)],
            )
        })
        .unwrap();
    let v = r.engine.scope("src").unwrap();
    let l = v.links.iter().find(|l| l.from == "src/app").unwrap();
    assert_eq!((l.imports, l.calls, l.upward), (0, 2, false));
    assert_eq!(find(&v, "src/app").fan_out, 1);
    assert!(find(&v, "src/app").row < find(&v, "src/text").row);
    let e = r.engine.scope_link("src", "src/app", "src/text").unwrap();
    assert_eq!(e.iter().map(|e| e.line).collect::<Vec<_>>(), [4, 5]);
    assert!(e.iter().all(|e| e.call));
    // `page` imports the barrel and calls through it: one pair of files, not two.
    let l = v.links.iter().find(|l| l.from == "src/web").unwrap();
    assert_eq!((l.imports, l.calls), (1, 1));
    assert_eq!(find(&v, "src/web").fan_out, 1);
}

#[test]
fn outside_parts_are_folders() {
    let r = repo(&[
        ("package.json", "{ \"name\": \"all\" }\n"),
        ("packages/text/package.json", "{ \"name\": \"text\" }\n"),
        ("packages/text/src/parse.ts", "export function parse() {}\n"),
        ("src/log.ts", "export function log() {}\n"),
        (
            "src/web/page.ts",
            "import { parse } from \"../../packages/text/src/parse\";\nimport { log } from \"../log\";\nexport function page() {\n  parse();\n  log();\n}\n",
        ),
        (
            "src/cli.ts",
            "import { page } from \"./web/page\";\npage();\n",
        ),
    ]);
    let v = r.engine.scope("src/web").unwrap();
    let paths = |v: &[iso_core::ipc::ScopeOutside]| -> Vec<String> {
        v.iter().map(|o| o.path.clone()).collect()
    };
    assert_eq!(paths(&v.uses), ["packages/text", "src"]);
    assert_eq!(paths(&v.used_by), ["src"]);
}

#[test]
fn the_program_and_what_it_starts_come_first() {
    let mut files: Vec<(String, String)> = (0..9)
        .map(|i| {
            (
                format!("src/part{i}/run.ts"),
                format!("export function go{i}() {{}}\n"),
            )
        })
        .collect();
    let imports: String = (0..9)
        .map(|i| format!("import {{ go{i} }} from \"../part{i}/run\";\n"))
        .collect();
    let calls: String = (0..9).map(|i| format!("  go{i}();\n")).collect();
    files.extend([
        (
            "package.json".to_string(),
            "{ \"bin\": \"dist/tool.js\" }\n".to_string(),
        ),
        (
            "src/gateway/server.ts".into(),
            format!("{imports}export function startGatewayServer() {{\n{calls}}}\n"),
        ),
        (
            "src/tool.ts".into(),
            "import { startGatewayServer } from \"./gateway/server\";\nasync function launch() {\n  startGatewayServer();\n}\nlaunch();\n".into(),
        ),
        (
            "src/gateway/server.auth.suite.ts".into(),
            format!("{imports}export function registerAuthSuite() {{\n{calls}}}\n"),
        ),
    ]);
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let r = repo(&files);
    let e = r.engine.entry_points("", 10).unwrap();
    let got: Vec<(&str, EntryKind)> = e.iter().map(|e| (e.unit.as_str(), e.kind)).collect();
    assert_eq!(
        got[..2],
        [
            ("launch", EntryKind::Main),
            ("startGatewayServer", EntryKind::Export)
        ]
    );
    // The program calls it, so it is not "exported and never called".
    assert_eq!(e[1].used_by, 1);
    // With so few places to start, the functions that the parts call of each other follow,
    // as what they are.
    assert!(got.len() > 2 && got[2..].iter().all(|g| g.1 == EntryKind::Used));
}

/// The tables are written to their file after the first answer.
fn wait_for(file: &std::path::Path) {
    let start = std::time::Instant::now();
    while !file.exists() {
        assert!(
            start.elapsed().as_secs() < 10,
            "{} is missing",
            file.display()
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn a_new_engine_answers_the_same_from_the_file() {
    let r = shop();
    let views: Vec<ScopeView> = ["", "src/store", "tests"]
        .map(|p| r.engine.scope(p).unwrap())
        .into();
    let starts = r.engine.entry_points("", 5).unwrap();
    let file = r.engine.index.path().with_file_name("scope.bin");
    wait_for(&file);
    let again = || Engine::open_with_data(r.src.path(), r._data.path()).unwrap();
    let e = again();
    for v in &views {
        assert_eq!(&e.scope(&v.path).unwrap().boxes, &v.boxes);
    }
    assert_eq!(e.entry_points("", 5).unwrap(), starts);
    // A damaged file is ignored.
    let mut bytes = std::fs::read(&file).unwrap();
    let n = bytes.len();
    bytes[n / 2] ^= 0xff;
    std::fs::write(&file, &bytes).unwrap();
    assert_eq!(again().scope("").unwrap().boxes, views[0].boxes);
    std::fs::write(&file, &bytes[..20]).unwrap();
    assert_eq!(again().scope("").unwrap().boxes, views[0].boxes);
}

#[test]
fn a_run_that_finds_nothing_keeps_the_answers() {
    let r = shop();
    r.engine.scope("").unwrap();
    let file = r.engine.index.path().with_file_name("scope.bin");
    wait_for(&file);
    // Were the tables read again, the missing file would be written again.
    std::fs::remove_file(&file).unwrap();
    let before = r.engine.index.generation();
    r.engine.index().unwrap();
    r.engine.set_ai_enabled(false).unwrap();
    assert!(r.engine.index.generation() > before);
    r.engine.scope("").unwrap();
    r.engine.entry_points("", 5).unwrap();
    assert!(!file.exists());
}
