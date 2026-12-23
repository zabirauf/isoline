//! Search: what is used most comes first, tests and fixtures last, and several words may match
//! across name and path.

use std::sync::Arc;

use iso_core::ipc::SearchKind;
use iso_engine::Engine;

struct Repo {
    _dir: tempfile::TempDir,
    _data: tempfile::TempDir,
    e: Arc<Engine>,
}

fn engine(files: &[(&str, String)]) -> Repo {
    let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    for (p, text) in files {
        let f = dir.path().join(p);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, text).unwrap();
    }
    let e = Engine::open_with_data(dir.path(), data.path()).unwrap();
    e.index().unwrap();
    Repo {
        _dir: dir,
        _data: data,
        e,
    }
}

/// Hits as `name path`, symbols only or files only.
fn found(e: &Engine, q: &str, kind: SearchKind) -> Vec<String> {
    let hits = e.search(q, 30).unwrap();
    let hits = hits.iter().filter(|h| h.kind == kind);
    hits.map(|h| format!("{} {}", h.name, h.path)).collect()
}

fn repo() -> Repo {
    // `AppConfig` is used by six files; `loadConfig` of `src/config` by three, the one of `ui`
    // by one.
    let mut files: Vec<(&str, String)> = vec![
        (
            "src/config/types.ts",
            "export interface AppConfig { port: number }\n".into(),
        ),
        (
            "src/config/io.ts",
            "import type { AppConfig } from './types'\n\
             export function loadConfig(): AppConfig { return { port: 1 } }\n\
             export function reconfigure(c: AppConfig) { return c }\n"
                .into(),
        ),
        (
            "ui/config.ts",
            "export function loadConfig() { return {} }\nexport function show() { loadConfig() }\n"
                .into(),
        ),
        (
            "src/config/io.test.ts",
            "import { loadConfig } from './io'\nexport const config = loadConfig()\n\
             export function main() { loadConfig() }\n"
                .into(),
        ),
        (
            "fixtures/sample/config.ts",
            "export const config = { port: 2 }\nexport function main() {}\n".into(),
        ),
        (
            "src/main.ts",
            "import { loadConfig } from './config/io'\nexport function main() { loadConfig() }\n\
             export function maintain() {}\n"
                .into(),
        ),
        (
            "extensions/telegram/src/turn.ts",
            "export function runTelegramDispatchTurn() { dispatch() }\nfunction dispatch() {}\n\
             export function send() {}\n"
                .into(),
        ),
        (
            "src/other/dispatch.ts",
            "export function dispatchAll() {}\n".into(),
        ),
    ];
    let users = ["a", "b", "c", "d", "e"].map(|n| {
        let text = format!(
            "import type {{ AppConfig }} from '../config/types'\n\
             import {{ loadConfig }} from '../config/io'\n\
             export function use_{n}(c: AppConfig) {{ return {} }}\n",
            if n < "c" { "loadConfig()" } else { "c" }
        );
        (format!("src/use/{n}.ts"), text)
    });
    let users: Vec<(&str, String)> = users.iter().map(|(p, t)| (p.as_str(), t.clone())).collect();
    files.extend(users);
    engine(&files)
}

#[test]
fn what_is_used_most_comes_first_and_tests_and_fixtures_last() {
    let r = repo();
    let e = &r.e;
    // A type that six files use is above two constants named exactly `config` that sit in a
    // test and in a fixture.
    let got = found(e, "config", SearchKind::Symbol);
    assert_eq!(got[0], "AppConfig src/config/types.ts", "{got:?}");
    let at = |name: &str| {
        got.iter()
            .position(|g| g == name)
            .unwrap_or_else(|| panic!("{name}: {got:?}"))
    };
    assert!(at("loadConfig src/config/io.ts") < at("config fixtures/sample/config.ts"));
    assert!(at("loadConfig src/config/io.ts") < at("config src/config/io.test.ts"));
    // The word as a whole part of the name is above the word inside another word.
    assert!(at("loadConfig src/config/io.ts") < at("reconfigure src/config/io.ts"));
    // Two functions with the same name: the one more code calls.
    let got = found(e, "loadConfig", SearchKind::Symbol);
    assert_eq!(
        got[..2],
        ["loadConfig src/config/io.ts", "loadConfig ui/config.ts"]
    );
    // `main`: the program's own before the test's and the fixture's, and before `maintain`.
    let got = found(e, "main", SearchKind::Symbol);
    assert_eq!(got[0], "main src/main.ts", "{got:?}");
    assert_eq!(got.len(), 4, "{got:?}");
    assert!(
        got[2..]
            .iter()
            .all(|g| g.contains("fixtures/") || g.contains(".test.")),
        "{got:?}"
    );
    // Files rank the same way: by importers, tests and fixtures last.
    let got = found(e, "config", SearchKind::File);
    assert_eq!(
        got[got.len() - 2..],
        [
            "config.ts fixtures/sample/config.ts",
            "io.test.ts src/config/io.test.ts"
        ],
        "{got:?}"
    );
}

#[test]
fn several_words_match_across_name_and_path() {
    let r = repo();
    let e = &r.e;
    // Both words in the name, one after the other; then one in the name and one in the path.
    let got = found(e, "telegram dispatch", SearchKind::Symbol);
    assert_eq!(
        got,
        [
            "runTelegramDispatchTurn extensions/telegram/src/turn.ts",
            "dispatch extensions/telegram/src/turn.ts"
        ]
    );
    // The order of the words does not matter, nor their case.
    assert_eq!(found(e, "Dispatch TELEGRAM", SearchKind::Symbol).len(), 2);
    // Every word has to be somewhere.
    assert!(found(e, "telegram nothing", SearchKind::Symbol).is_empty());
    assert_eq!(
        found(e, "config io", SearchKind::File),
        ["io.ts src/config/io.ts", "io.test.ts src/config/io.test.ts"]
    );
    // A path typed from its start, in full or half-way, finds what is under it.
    for q in [
        "extensions/telegram",
        "extensions/tele",
        "extensions/telegram/s",
    ] {
        assert_eq!(
            found(e, q, SearchKind::File),
            ["turn.ts extensions/telegram/src/turn.ts"],
            "{q}"
        );
    }
    // One or two letters: names that start with them, not every name that has them.
    let got = found(e, "ma", SearchKind::Symbol);
    assert!(got.iter().all(|g| g.starts_with("ma")), "{got:?}");
    assert!(e.search("  ", 10).unwrap().is_empty());
    // `%` and `_` are letters like any other.
    assert_eq!(
        found(e, "use_a", SearchKind::Symbol),
        ["use_a src/use/a.ts"]
    );
    assert!(found(e, "use%a", SearchKind::Symbol).is_empty());
}

#[test]
fn a_method_typed_with_its_owner_is_found() {
    let r = engine(&[
        (
            "src/engine.rs",
            "pub struct Engine;\nimpl Engine {\n    pub fn index(&self) {}\n    pub fn open() -> Engine { Engine }\n}\n"
                .into(),
        ),
        (
            "src/other.rs",
            "pub struct Other;\nimpl Other {\n    pub fn index(&self) {}\n}\npub fn index_all() {}\n"
                .into(),
        ),
    ]);
    for q in ["Engine.index", "Engine::index", "engine.index"] {
        let hits = found(&r.e, q, SearchKind::Symbol);
        assert_eq!(
            hits.first().map(String::as_str),
            Some("Engine.index src/engine.rs"),
            "{q}: {hits:?}"
        );
        assert!(
            !hits.iter().any(|h| h.starts_with("Other.")),
            "{q}: {hits:?}"
        );
    }
    // The name alone still finds both.
    let hits = found(&r.e, "index", SearchKind::Symbol);
    assert!(
        hits.iter().any(|h| h.starts_with("Other.index")),
        "{hits:?}"
    );
}
