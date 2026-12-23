//! Calls that go through one step of indirection: a local alias, a wrapper around a dynamic
//! import, a JavaScript file with its types beside it, a Rust local whose type has to be read
//! from what made it, a closure, and a command sent by name to another process. Each case has
//! the shapes that must not be linked next to the ones that must.

use std::path::Path;
use std::sync::Arc;

use iso_core::ipc::{StoryItem, StoryResolution, StoryVia};
use iso_engine::Engine;

struct Repo {
    dir: tempfile::TempDir,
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
        dir,
        _data: data,
        e,
    }
}

fn write(root: &Path, p: &str, text: &str) {
    let f = root.join(p);
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    std::fs::write(f, text).unwrap();
}

/// Edges of one kind as `file#from -> file#to`, sorted. Ones that leave the repo are left out.
fn edges_of(e: &Engine, kind: &str) -> Vec<String> {
    e.index.read(|c| {
        let mut st = c.prepare(
            "SELECT f1.path || '#' || s1.qualified_name || ' -> ' || f2.path || '#' || s2.qualified_name
             FROM edges e JOIN symbols s1 ON s1.id = e.from_symbol JOIN files f1 ON f1.id = s1.file_id
             JOIN symbols s2 ON s2.id = e.to_symbol JOIN files f2 ON f2.id = s2.file_id
             WHERE e.kind = ?1 ORDER BY 1",
        )?;
        let v = st.query_map([kind], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(v)
    })
    .unwrap()
}

fn edges(e: &Engine) -> Vec<String> {
    edges_of(e, "call")
}

/// Calls into packages as `file#from -> package name`, sorted.
fn outside(e: &Engine) -> Vec<String> {
    e.index.read(|c| {
        let mut st = c.prepare(
            "SELECT f1.path || '#' || s1.qualified_name, e.to_external
             FROM edges e JOIN symbols s1 ON s1.id = e.from_symbol JOIN files f1 ON f1.id = s1.file_id
             WHERE e.to_symbol IS NULL ORDER BY 1, 2",
        )?;
        let v = st
            .query_map([], |r| {
                let (from, to): (String, String) = (r.get(0)?, r.get(1)?);
                Ok(format!("{from} -> {}", to.replace('\0', " ")))
            })?
            .collect::<Result<_, _>>()?;
        Ok(v)
    })
    .unwrap()
}

/// Every call of a story as `label -> target`, in order, with what is hidden.
fn told(e: &Arc<Engine>, path: &str, unit: &str, depth: u32) -> (Vec<String>, u32) {
    fn lines(items: &[StoryItem], out: &mut Vec<String>) {
        for i in items {
            match i {
                StoryItem::Call {
                    label,
                    resolution,
                    target,
                    external,
                    via,
                    children,
                    ..
                } => {
                    let to = match (resolution, target) {
                        (StoryResolution::Repo, Some(t)) => format!("{}#{}", t.path, t.name),
                        (r, _) => format!("{r:?}({})", external.as_deref().unwrap_or("")),
                    };
                    let via = match via {
                        Some(StoryVia::Command) => " by command",
                        None => "",
                    };
                    out.push(format!("{label} -> {to}{via}"));
                    lines(children, out);
                }
                StoryItem::Block { children, .. } => lines(children, out),
                StoryItem::Exit { .. } => {}
            }
        }
    }
    let s = e.story(path, unit, depth).unwrap();
    let mut v = Vec::new();
    lines(&s.items, &mut v);
    (v, s.hidden)
}

const TARGET_TS: &str = "export function start(x: number) { return x }\n\
     export function other(x: number) { return x }\n\
     export const api = { go(x: number) { return start(x) } }\n\
     export class Store { save(x: number) { return x } }\n\
     export const store = new Store()\n";

#[test]
fn ts_local_aliases() {
    let r = engine(&[
        ("src/target.ts", TARGET_TS),
        (
            "src/use.ts",
            "import { start, other, api, store } from './target'\n\
             const top = start\n\
             export function plain(x: number) {\n  const run = start\n  return run(x)\n}\n\
             export function cast(x: number) {\n  const run = start as (\n    value: number,\n  ) => number\n  return run(x)\n}\n\
             export function paren(x: number) {\n  const run = (start as unknown as (v: number) => number)\n  return run(x)\n}\n\
             export function member(x: number) {\n  const save = store.save\n  return save(x)\n}\n\
             export function object(x: number) {\n  const go = api.go\n  return go(x)\n}\n\
             export function letOnce(x: number) {\n  let run = start\n  return run(x)\n}\n\
             export function atTop(x: number) {\n  return top(x)\n}\n\
             export function fallback(o: { run?: (x: number) => number }, x: number) {\n  const run = o.run ?? start\n  return run(x)\n}\n\
             export function either(o: { run: (x: number) => number }, x: number) {\n  return (x > 1 ? other : o.run)(x)\n}\n",
        ),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "src/use.ts#atTop -> src/target.ts#start",
            "src/use.ts#cast -> src/target.ts#start",
            "src/use.ts#either -> src/target.ts#other",
            "src/use.ts#fallback -> src/target.ts#start",
            "src/use.ts#letOnce -> src/target.ts#start",
            "src/use.ts#member -> src/target.ts#Store.save",
            "src/use.ts#object -> src/target.ts#api",
            "src/use.ts#paren -> src/target.ts#start",
            "src/use.ts#plain -> src/target.ts#start",
        ]
    );
    // The story follows the alias too, and says nothing is unknown.
    let (calls, _) = told(&r.e, "src/use.ts", "cast", 1);
    assert_eq!(calls, ["run -> src/target.ts#start"]);
}

#[test]
fn ts_aliases_that_are_not_followed() {
    let r = engine(&[
        ("src/target.ts", TARGET_TS),
        (
            "src/use.ts",
            "import { start, other } from './target'\n\
             export function reassigned(x: number) {\n  let run = start\n  if (x > 1) {\n    run = other\n  }\n  return run(x)\n}\n\
             export function counted(x: number) {\n  let other2 = start\n  other2 ??= other\n  return other2(x)\n}\n\
             export function swapped(x: number) {\n  let a = start\n  let b = other\n  ;[a, b] = [b, a]\n  return a(x)\n}\n\
             export function param(start: (x: number) => number, x: number) {\n  return start(x)\n}\n\
             export function arrow(x: number) {\n  return [1].map((other) => other(x))\n}\n\
             export function chosen(x: number) {\n  const run = x > 1 ? start : other\n  return run(x)\n}\n\
             export function both(x: number) {\n  const run = start ?? other\n  return run(x)\n}\n\
             export function made(x: number) {\n  const start = build()\n  return start(x)\n}\n\
             function build() { return (x: number) => x }\n",
        ),
    ]);
    // `made` calls `build`; nothing here calls `start` or `other`.
    assert_eq!(edges(&r.e), ["src/use.ts#made -> src/use.ts#build"]);
    let (calls, _) = told(&r.e, "src/use.ts", "reassigned", 1);
    assert_eq!(calls, ["run -> Unknown()"]);
}

#[test]
fn ts_modules_loaded_through_a_wrapper() {
    let r = engine(&[
        (
            "src/lazy.ts",
            "export function one() {}\nexport function two() {}\nexport function three() {}\n",
        ),
        ("src/door.ts", "export function open() {}\n"),
        (
            "src/use.ts",
            "const load = () => import('./lazy.js')\n\
             async function loadFn() {\n  return await import('./lazy.js')\n}\n\
             const later = () => import('./lazy.js').then((m) => m)\n\
             export async function named() {\n  const { one } = await load()\n  one()\n}\n\
             export async function whole() {\n  const m = await loadFn()\n  m.two()\n}\n\
             export function then() {\n  return import('./lazy.js').then(({ three }) => three())\n}\n\
             export function thenWhole() {\n  return load().then((m) => {\n    m.one()\n  })\n}\n\
             export async function all() {\n  const [{ two }, door] = await Promise.all([\n    import('./lazy.js'),\n    import('./door.js'),\n  ])\n  two()\n  door.open()\n}\n\
             export async function notAwaited() {\n  const m = load()\n  m.one()\n}\n\
             export async function transformed() {\n  const m = await later()\n  m.two()\n}\n",
        ),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "src/use.ts#all -> src/door.ts#open",
            "src/use.ts#all -> src/lazy.ts#two",
            "src/use.ts#named -> src/lazy.ts#one",
            "src/use.ts#named -> src/use.ts#load",
            "src/use.ts#notAwaited -> src/use.ts#load",
            "src/use.ts#then -> src/lazy.ts#three",
            "src/use.ts#thenWhole -> src/lazy.ts#one",
            "src/use.ts#thenWhole -> src/use.ts#load",
            "src/use.ts#transformed -> src/use.ts#later",
            "src/use.ts#whole -> src/lazy.ts#two",
            "src/use.ts#whole -> src/use.ts#loadFn",
        ]
    );
}

#[test]
fn js_files_with_their_types_beside_them() {
    let r = engine(&[
        (
            "recovery.mjs",
            "export { watch } from './lifetime.mjs'\nexport function recover() { return 1 }\n",
        ),
        (
            "recovery.d.mts",
            "export function watch(): void\nexport function recover(): number\nexport type Mode = 'a' | 'b'\n",
        ),
        ("lifetime.mjs", "export function watch() { return 1 }\n"),
        ("lifetime.d.mts", "export function watch(): void\n"),
        ("src/plain.js", "export function plain() { return 1 }\n"),
        ("src/plain.d.ts", "export function plain(): number\n"),
        (
            "src/entry.ts",
            "import { watch, recover } from '../recovery.mjs'\n\
             import { plain } from './plain.js'\n\
             export function main() {\n  watch()\n  recover()\n  plain()\n}\n",
        ),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "src/entry.ts#main -> lifetime.mjs#watch",
            "src/entry.ts#main -> recovery.mjs#recover",
            "src/entry.ts#main -> src/plain.js#plain",
        ]
    );
}

const RUST_ENGINE: &str = "use std::sync::Arc;\n\
     pub struct Engine;\npub struct Index;\n\
     impl Engine {\n\
       pub fn open(path: &str) -> anyhow::Result<Arc<Self>> { todo!() }\n\
       pub fn make() -> Engine { Engine }\n\
       pub fn index(&self) -> anyhow::Result<()> { Ok(()) }\n\
       pub fn start_watch(&self) -> anyhow::Result<()> { Ok(()) }\n\
       pub fn stop_watch(&self) {}\n\
       pub fn set_sink(&self, sink: Option<u8>) {}\n\
       pub fn summary(&self) -> anyhow::Result<u8> { Ok(1) }\n\
       pub fn name(&self) -> u8 { 1 }\n\
     }\n\
     impl Index { pub fn open(path: &str) -> Index { Index } pub fn name(&self) -> u8 { 2 } }\n\
     pub fn find() -> Option<Arc<Engine>> { None }\n";

const RUST_SHELL: &str = "use std::sync::Arc;\n\
use engine::{Engine, Index};\n\
use parking_lot::RwLock;\n\
use tauri::{AppHandle, State};\n\
\n\
pub struct AppState {\n\
    pub(crate) engine: RwLock<Option<Arc<Engine>>>,\n\
}\n\
pub(crate) type CmdResult<T> = Result<T, String>;\n\
pub(crate) fn err(e: impl std::fmt::Display) -> String {\n\
    format!(\"{e:#}\")\n\
}\n\
pub(crate) async fn blocking<T: Send + 'static>(\n\
    f: impl FnOnce() -> anyhow::Result<T> + Send + 'static,\n\
) -> CmdResult<T> {\n\
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?.map_err(err)\n\
}\n\
fn pass<T, F>(f: F) -> T\n\
where\n\
    F: FnOnce() -> T,\n\
{\n\
    f()\n\
}\n\
\n\
#[tauri::command]\n\
async fn open_repo(app: AppHandle, state: State<'_, AppState>, path: String) -> CmdResult<u8> {\n\
    if let Some(old) = state.engine.write().take() {\n\
        old.stop_watch();\n\
        old.set_sink(None);\n\
    }\n\
    let eng = blocking(move || Engine::open(&path)).await?;\n\
    eng.set_sink(Some(1));\n\
    *state.engine.write() = Some(Arc::clone(&eng));\n\
    let bg = Arc::clone(&eng);\n\
    std::thread::Builder::new()\n\
        .name(\"index\".into())\n\
        .spawn(move || {\n\
            if let Err(e) = bg.index() {\n\
                eprintln!(\"index failed: {e:#}\");\n\
            }\n\
            if let Err(e) = bg.start_watch() {\n\
                eprintln!(\"watch failed: {e:#}\");\n\
            }\n\
        })\n\
        .map_err(err)?;\n\
    let e2 = Arc::clone(&eng);\n\
    blocking(move || e2.summary()).await\n\
}\n\
\n\
fn locals(state: &AppState, given: &Arc<Engine>) {\n\
    let made = Engine::make();\n\
    made.name();\n\
    let copy = made.clone();\n\
    copy.stop_watch();\n\
    let boxed = Box::new(Engine::make());\n\
    boxed.index();\n\
    let typed: Arc<Engine> = todo!();\n\
    typed.summary();\n\
    given.start_watch();\n\
    let index = Index::open(\"x\");\n\
    index.name();\n\
    let passed = pass(|| Engine::make());\n\
    passed.set_sink(None);\n\
    if let Some(found) = engine::find() {\n\
        found.name();\n\
    }\n\
    let guard = state.engine.read();\n\
    let held = guard.as_ref().unwrap();\n\
    held.index();\n\
}\n\
\n\
fn not_known(app: AppHandle, s: State<'_, AppState>, other: Shared<Engine>, n: Shared<u8>) {\n\
    let sent = std::mem::take(&mut vec![Engine::make()]);\n\
    sent.name();\n\
    let parsed = serde_json::from_str::<Engine>(\"\").unwrap();\n\
    parsed.index();\n\
    other.summary();\n\
    other.unwrap_inner();\n\
    n.summary();\n\
    app.emit(\"x\", 1);\n\
    s.inner();\n\
    let name = name();\n\
}\n\
fn name() -> u8 { 3 }\n\
pub struct Shared<T>(T);\n";

fn rust_repo() -> Repo {
    engine(&[
        (
            "Cargo.toml",
            "[workspace]\nmembers = [\"crates/*\", \"app\"]\n",
        ),
        ("crates/engine/Cargo.toml", "[package]\nname = \"engine\"\n"),
        ("crates/engine/src/lib.rs", RUST_ENGINE),
        (
            "app/Cargo.toml",
            "[package]\nname = \"app\"\n[dependencies]\ntauri = \"2\"\nparking_lot = \"0.12\"\nserde_json = \"1\"\n",
        ),
        ("app/src/lib.rs", RUST_SHELL),
    ])
}

#[test]
fn rust_methods_on_locals() {
    let r = rust_repo();
    let all = edges(&r.e);
    let of = |f: &str| -> Vec<&str> {
        let from = format!("app/src/lib.rs#{f} -> ");
        all.iter()
            .filter_map(|e| e.strip_prefix(&from))
            .map(|e| e.strip_prefix("crates/engine/src/lib.rs#").unwrap_or(e))
            .collect()
    };
    assert_eq!(
        of("open_repo"),
        [
            "app/src/lib.rs#blocking",
            "Engine.index",
            "Engine.open",
            "Engine.set_sink",
            "Engine.start_watch",
            "Engine.stop_watch",
            "Engine.summary",
        ]
    );
    assert_eq!(
        of("locals"),
        [
            "app/src/lib.rs#pass",
            "Engine.index",
            "Engine.make",
            "Engine.name",
            "Engine.set_sink",
            "Engine.start_watch",
            "Engine.stop_watch",
            "Engine.summary",
            "Index.name",
            "Index.open",
            "find",
        ]
    );
    // `Shared<Engine>` is a type of this repo: nothing says it derefs, so `other.summary()` is
    // not `Engine::summary`. `name()` on the line of `let name` is the function.
    assert_eq!(of("not_known"), ["app/src/lib.rs#name", "Engine.make"]);
}

#[test]
fn rust_calls_are_unknown_rather_than_in_another_package() {
    let r = rust_repo();
    let out = outside(&r.e);
    let of = |f: &str| -> Vec<&str> {
        let from = format!("app/src/lib.rs#{f} -> ");
        out.iter().filter_map(|e| e.strip_prefix(&from)).collect()
    };
    // What a container or a generic function gives back is not claimed for its package:
    // `sent.name()`, `parsed.index()`. A method on a value of an outside type still is.
    assert_eq!(
        of("not_known"),
        [
            "serde_json from_str",
            "std mem.take",
            "tauri AppHandle.emit"
        ]
    );
    // No method of `Engine` is drawn into `tauri`, `std` or `parking_lot`.
    let wrong: Vec<&String> = out
        .iter()
        .filter(|e| {
            ["stop_watch", "set_sink", "index", "start_watch", "summary"]
                .iter()
                .any(|m| e.ends_with(&format!(".{m}")))
        })
        .collect();
    assert_eq!(wrong, Vec::<&String>::new());
}

#[test]
fn rust_closures_in_method_chains_are_told() {
    let r = rust_repo();
    let (calls, _) = told(&r.e, "app/src/lib.rs", "open_repo", 1);
    let want = [
        "old.stop_watch -> crates/engine/src/lib.rs#Engine.stop_watch",
        "old.set_sink -> crates/engine/src/lib.rs#Engine.set_sink",
        "blocking -> app/src/lib.rs#blocking",
        "Engine::open -> crates/engine/src/lib.rs#Engine.open",
        "eng.set_sink -> crates/engine/src/lib.rs#Engine.set_sink",
        "bg.index -> crates/engine/src/lib.rs#Engine.index",
        "bg.start_watch -> crates/engine/src/lib.rs#Engine.start_watch",
        "blocking -> app/src/lib.rs#blocking",
        "e2.summary -> crates/engine/src/lib.rs#Engine.summary",
    ];
    let repo: Vec<&String> = calls.iter().filter(|c| c.contains('#')).collect();
    assert_eq!(repo, want.iter().collect::<Vec<_>>());
    // Nothing of the function is unknown, and no call in it points into `tauri`.
    assert!(!calls.iter().any(|c| c.contains("Unknown")), "{calls:?}");
    assert!(!calls.iter().any(|c| c.contains("(tauri)")), "{calls:?}");
}

const TAURI_RS: &str = "use tauri::command;\n\
     #[tauri::command]\nasync fn open_repo(path: String) -> u8 { load(); 1 }\n\
     #[command]\nfn get_tree() -> u8 { 2 }\n\
     /// Not a command: no attribute.\nfn search() -> u8 { 3 }\n\
     #[tauri::command(rename_all = \"snake_case\")]\nfn twice() -> u8 { 4 }\n\
     fn load() {}\n";

const TAURI_TS: &str = "import { invoke } from '@tauri-apps/api/core'\n\
     export function direct(path: string) {\n  return invoke('open_repo', { path })\n}\n\
     export async function loaded() {\n  const { invoke: send } = await import('@tauri-apps/api/core')\n  return send(`get_tree`)\n}\n\
     export function wrapped() {\n  const call = <T>(cmd: string, args?: unknown) => invoke<T>(cmd, args)\n  return {\n    tree: () => call('get_tree'),\n    open: (path: string) => call('open_repo', { path }),\n    both: () => [call('get_tree'), call('open_repo')],\n  }\n}\n\
     export function notOne(name: string) {\n  invoke(name)\n  invoke('search')\n  invoke('twice')\n  invoke('missing')\n  invoke(`get_${name}`)\n}\n\
     export function otherCall() {\n  const call = (cmd: string) => fetch(cmd)\n  return call('open_repo')\n}\n\
     export function hidden(invoke: (cmd: string) => void) {\n  invoke('open_repo')\n}\n";

fn tauri_repo() -> Repo {
    engine(&[
        ("app/src-tauri/Cargo.toml", "[package]\nname = \"shell\"\n"),
        ("app/src-tauri/src/lib.rs", TAURI_RS),
        (
            "app/src-tauri/src/other.rs",
            "#[tauri::command]\nfn twice() -> u8 { 5 }\n",
        ),
        ("app/ui/src/api.ts", TAURI_TS),
    ])
}

#[test]
fn tauri_commands_link_the_ui_to_their_handlers() {
    let r = tauri_repo();
    assert_eq!(
        edges_of(&r.e, "command"),
        [
            "app/ui/src/api.ts#direct -> app/src-tauri/src/lib.rs#open_repo",
            "app/ui/src/api.ts#loaded -> app/src-tauri/src/lib.rs#get_tree",
            "app/ui/src/api.ts#wrapped -> app/src-tauri/src/lib.rs#get_tree",
            "app/ui/src/api.ts#wrapped -> app/src-tauri/src/lib.rs#open_repo",
        ]
    );
    // A command is not a call: the two are told apart.
    let calls = edges(&r.e);
    assert_eq!(
        calls,
        ["app/src-tauri/src/lib.rs#open_repo -> app/src-tauri/src/lib.rs#load"]
    );
    // `search` has no attribute, `twice` has two handlers, `missing` has none: the name is
    // kept, no handler is claimed.
    let open: Vec<String> = outside(&r.e)
        .into_iter()
        .filter(|e| e.contains(" tauri "))
        .collect();
    assert_eq!(
        open,
        [
            "app/ui/src/api.ts#notOne -> tauri missing",
            "app/ui/src/api.ts#notOne -> tauri search",
            "app/ui/src/api.ts#notOne -> tauri twice",
        ]
    );
    // The story goes on in the handler, and says how it got there.
    let (calls, _) = told(&r.e, "app/ui/src/api.ts", "direct", 2);
    assert_eq!(
        calls,
        [
            "invoke -> app/src-tauri/src/lib.rs#open_repo by command",
            "load -> app/src-tauri/src/lib.rs#load",
        ]
    );
    let (calls, _) = told(&r.e, "app/ui/src/api.ts", "wrapped.open", 1);
    assert_eq!(
        calls,
        ["call -> app/src-tauri/src/lib.rs#open_repo by command"]
    );
    // Two commands on one line: the edges are there, the story does not guess which is which.
    let (calls, _) = told(&r.e, "app/ui/src/api.ts", "wrapped.both", 1);
    assert!(!calls.iter().any(|c| c.contains("by command")), "{calls:?}");
}

#[test]
fn a_new_handler_is_found_without_touching_the_sender() {
    let r = tauri_repo();
    let before = edges_of(&r.e, "command");
    assert!(!before.iter().any(|e| e.contains("#notOne")), "{before:?}");
    write(
        r.dir.path(),
        "app/src-tauri/src/more.rs",
        "#[tauri::command]\nfn missing() -> u8 { 6 }\n",
    );
    r.e.index().unwrap();
    let after = edges_of(&r.e, "command");
    assert!(
        after
            .contains(&"app/ui/src/api.ts#notOne -> app/src-tauri/src/more.rs#missing".to_string()),
        "{after:?}"
    );
    // And lost again with it.
    std::fs::remove_file(r.dir.path().join("app/src-tauri/src/more.rs")).unwrap();
    r.e.index().unwrap();
    assert_eq!(edges_of(&r.e, "command"), before);
}

#[test]
fn python_aliases() {
    let r = engine(&[
        (
            "pkg/work.py",
            "def start(x):\n    return x\n\ndef other(x):\n    return x\n",
        ),
        (
            "pkg/use.py",
            "from .work import start, other\n\n\
             def plain(x):\n    run = start\n    return run(x)\n\n\
             def twice(x):\n    run = start\n    if x:\n        run = other\n    return run(x)\n\n\
             def given(start, x):\n    return start(x)\n",
        ),
    ]);
    assert_eq!(edges(&r.e), ["pkg/use.py#plain -> pkg/work.py#start"]);
}
