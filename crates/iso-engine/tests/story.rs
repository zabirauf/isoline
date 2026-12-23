//! What calls reach, stories, and paths between functions, on small repos.

use std::path::Path;
use std::sync::Arc;

use iso_core::ipc::{Story, StoryItem, StoryResolution};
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

/// Call edges as `file#from -> file#to`, sorted. External ones are left out.
fn edges(e: &Engine) -> Vec<String> {
    e.index.read(|c| {
        let mut st = c.prepare(
            "SELECT f1.path || '#' || s1.qualified_name || ' -> ' || f2.path || '#' || s2.qualified_name
             FROM edges e JOIN symbols s1 ON s1.id = e.from_symbol JOIN files f1 ON f1.id = s1.file_id
             JOIN symbols s2 ON s2.id = e.to_symbol JOIN files f2 ON f2.id = s2.file_id
             WHERE e.kind = 'call' ORDER BY 1",
        )?;
        let v = st.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(v)
    })
    .unwrap()
}

#[test]
fn ts_methods_on_typed_receivers() {
    let r = engine(&[
        (
            "src/store.ts",
            "export class Base { flush() {} }\n\
             export class Store extends Base { save(x: string) {} load() { return 1 } }\n\
             export function save() {}\n\
             export function makeStore(): Store { return new Store() }\n",
        ),
        (
            "src/index.ts",
            "export { Store as Db, makeStore } from './store'\n",
        ),
        (
            "src/use.ts",
            "import { Db, makeStore } from './index'\n\
             import { save } from './store'\n\
             export interface Deps { store: Db }\n\
             export function param(s: Db) { s.save('a') }\n\
             export function optional(s?: Db | null) { s?.flush() }\n\
             export function dep({ store }: Deps) { store.load() }\n\
             export function field(deps: Deps) { deps.store.load() }\n\
             export function local() { const s = new Db(); s.load() }\n\
             export function made() { const s = makeStore(); s.load() }\n\
             export class Page { constructor(private store: Db) {} open() { this.store.save('x') } }\n\
             export function unknown(s: any, m: Map<string, Db>) { s.save('a'); m.save() }\n\
             export function shadow(s: Db) { const f = (s: string) => s.load(); return f }\n\
             export function direct() { save() }\n",
        ),
    ]);
    let got: Vec<String> = edges(&r.e)
        .into_iter()
        .filter(|l| l.starts_with("src/use.ts"))
        .collect();
    assert_eq!(
        got,
        [
            "src/use.ts#Page.open -> src/store.ts#Store.save",
            "src/use.ts#dep -> src/store.ts#Store.load",
            "src/use.ts#direct -> src/store.ts#save",
            "src/use.ts#field -> src/store.ts#Store.load",
            "src/use.ts#local -> src/store.ts#Store",
            "src/use.ts#local -> src/store.ts#Store.load",
            "src/use.ts#made -> src/store.ts#Store.load",
            "src/use.ts#made -> src/store.ts#makeStore",
            "src/use.ts#optional -> src/store.ts#Base.flush",
            "src/use.ts#param -> src/store.ts#Store.save",
        ]
    );
}

#[test]
fn ts_constants_that_stand_for_functions() {
    let r = engine(&[
        (
            "src/i18n.ts",
            "function translate(k: string) { return k }\nexport const t = translate\n\
             export const api = { translate, go: async () => {}, run() {} }\n",
        ),
        (
            "src/use.ts",
            "import { t, api } from './i18n'\nimport * as ns from './i18n'\n\
             export function e() { return ns.t('x') }\n\
             export function a() { return t('x') }\n\
             export function b() { return api.translate('x') }\n\
             export function c() { api.go(); api.run() }\nexport function d() { api.nope() }\n",
        ),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "src/i18n.ts#t -> src/i18n.ts#translate",
            "src/use.ts#a -> src/i18n.ts#t",
            "src/use.ts#b -> src/i18n.ts#translate",
            "src/use.ts#c -> src/i18n.ts#api",
            "src/use.ts#e -> src/i18n.ts#t",
        ]
    );
}

#[test]
fn ts_names_from_an_awaited_import() {
    let r = engine(&[
        (
            "src/lock.ts",
            "export async function acquire() {}\nexport function open() {}\n",
        ),
        ("src/door.ts", "export function open() {}\n"),
        (
            "src/use.ts",
            "export async function named() { const { acquire } = await import('./lock.js'); await acquire() }\n\
             export async function renamed() { const { acquire: a } = await import('./lock.js'); a() }\n\
             export async function whole() { const m = await import('./lock.js'); m.acquire() }\n\
             export async function one() { const { open } = await import('./lock.js'); open() }\n\
             export async function other() { const { open } = await import('./door.js'); open() }\n\
             export function promise() { const p = import('./lock.js'); p.acquire() }\n",
        ),
    ]);
    // `open` is two functions, each from the module its own function loads; a promise has no
    // `acquire`.
    assert_eq!(
        edges(&r.e),
        [
            "src/use.ts#named -> src/lock.ts#acquire",
            "src/use.ts#one -> src/lock.ts#open",
            "src/use.ts#other -> src/door.ts#open",
            "src/use.ts#renamed -> src/lock.ts#acquire",
            "src/use.ts#whole -> src/lock.ts#acquire",
        ]
    );
}

#[test]
fn rust_paths_without_use_and_methods_in_other_files() {
    let r = engine(&[
        ("Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
        (
            "crates/my-core/Cargo.toml",
            "[package]\nname = \"my-core\"\n",
        ),
        (
            "crates/my-core/src/lib.rs",
            "pub mod deep;\npub struct Engine { pub index: Index }\npub struct Index;\n\
             impl Index { pub fn read(&self) {} }\nimpl Engine { fn index(&self) {} }\npub fn boot() -> Engine { todo!() }\n",
        ),
        (
            "crates/my-core/src/deep.rs",
            "use crate::Engine;\npub struct Tool;\nimpl Tool { pub fn make() -> Tool { Tool } pub fn go(&self) {} }\n\
             impl Engine { pub fn run(&self) { self.index.read(); self::local(); super::boot(); } }\n\
             fn local() {}\npub fn find() { crate::boot(); }\n",
        ),
        ("crates/app/Cargo.toml", "[package]\nname = \"app\"\n"),
        (
            "crates/app/src/main.rs",
            "mod other;\nfn find() {}\n\
             fn main() { my_core::deep::find(); my_core::deep::Tool::make().go(); my_core::boot().run(); }\n\
             fn missing() { my_core::nothing(); serde::deep::find(); my_core::deep::nope::find(); }\n\
             mod tests { fn t() { super::find(); } }\n",
        ),
        (
            "crates/app/src/other.rs",
            "use std::sync::Arc;\nuse my_core::Engine;\nstruct S { eng: Arc<Engine> }\n\
             impl S { fn a(&self) { self.eng.run(); } }\n\
             fn b(e: &Arc<Engine>, v: Vec<Engine>) { e.clone().run(); v.run(); }\n",
        ),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "crates/app/src/main.rs#main -> crates/my-core/src/deep.rs#Engine.run",
            "crates/app/src/main.rs#main -> crates/my-core/src/deep.rs#Tool.go",
            "crates/app/src/main.rs#main -> crates/my-core/src/deep.rs#Tool.make",
            "crates/app/src/main.rs#main -> crates/my-core/src/deep.rs#find",
            "crates/app/src/main.rs#main -> crates/my-core/src/lib.rs#boot",
            "crates/app/src/main.rs#tests.t -> crates/app/src/main.rs#find",
            "crates/app/src/other.rs#S.a -> crates/my-core/src/deep.rs#Engine.run",
            "crates/app/src/other.rs#b -> crates/my-core/src/deep.rs#Engine.run",
            "crates/my-core/src/deep.rs#Engine.run -> crates/my-core/src/deep.rs#local",
            "crates/my-core/src/deep.rs#Engine.run -> crates/my-core/src/lib.rs#Index.read",
            "crates/my-core/src/deep.rs#Engine.run -> crates/my-core/src/lib.rs#boot",
            "crates/my-core/src/deep.rs#find -> crates/my-core/src/lib.rs#boot",
        ]
    );
}

#[test]
fn python_dotted_modules_and_typed_receivers() {
    let r = engine(&[
        ("pkg/__init__.py", ""),
        ("pkg/sub/__init__.py", ""),
        (
            "pkg/sub/mod.py",
            "class Store:\n    def save(self):\n        pass\n\ndef f():\n    return Store()\n",
        ),
        (
            "main.py",
            "import pkg.sub.mod\nimport pkg.sub.mod as m\nfrom pkg.sub import mod\n\
             from pkg.sub.mod import Store\nimport os.path\n\n\
             def dotted():\n    pkg.sub.mod.f()\n    pkg.sub.other.f()\n    os.path.join('a')\n\n\
             def alias():\n    m.f()\n\ndef module():\n    mod.f()\n\n\
             def typed(s: Store):\n    s.save()\n\n\
             class Page:\n    def __init__(self, store: Store):\n        self.store = store\n\n\
             \x20   def open(self):\n        self.store.save()\n",
        ),
    ]);
    let got: Vec<String> = edges(&r.e)
        .into_iter()
        .filter(|l| l.starts_with("main.py"))
        .collect();
    assert_eq!(
        got,
        [
            "main.py#Page.open -> pkg/sub/mod.py#Store.save",
            "main.py#alias -> pkg/sub/mod.py#f",
            "main.py#dotted -> pkg/sub/mod.py#f",
            "main.py#module -> pkg/sub/mod.py#f",
            "main.py#typed -> pkg/sub/mod.py#Store.save",
        ]
    );
}

#[test]
fn an_edit_of_a_type_reaches_its_callers() {
    let lib = "mod run;\nmod user;\nmod far;\npub struct Engine;\n";
    let user = "use crate::Engine;\npub(crate) fn go(e: &Engine) { e.run(); e.stop(); }\n";
    let r = engine(&[
        ("Cargo.toml", "[package]\nname = \"x\"\n"),
        ("src/lib.rs", lib),
        (
            "src/run.rs",
            "use crate::Engine;\nimpl Engine { pub fn run(&self) {} }\n",
        ),
        ("src/user.rs", user),
        ("src/far.rs", "fn f() { crate::user::go(todo!()); }\n"),
    ]);
    assert_eq!(
        edges(&r.e),
        [
            "src/far.rs#f -> src/user.rs#go",
            "src/user.rs#go -> src/run.rs#Engine.run",
        ]
    );
    // `stop` instead of `run`, in a file that no caller imports.
    write(
        r.dir.path(),
        "src/run.rs",
        "use crate::Engine;\n\nimpl Engine { pub fn stop(&self) {} }\n",
    );
    write(
        r.dir.path(),
        "src/user.rs",
        &user.replace("fn go(", "fn went("),
    );
    r.e.index().unwrap();
    assert_eq!(edges(&r.e), ["src/user.rs#went -> src/run.rs#Engine.stop"]);
}

/// One line per item, indented: calls as `id label -> target`, then marks.
fn lines(items: &[StoryItem], depth: usize, out: &mut Vec<String>) {
    let pad = "  ".repeat(depth);
    for i in items {
        match i {
            StoryItem::Call {
                id,
                label,
                resolution,
                target,
                external,
                children,
                more,
                recursive,
                ..
            } => {
                let to = match (resolution, target) {
                    (StoryResolution::Repo, Some(t)) => format!("{}#{}", t.path, t.name),
                    (r, _) => format!("{r:?}({})", external.as_deref().unwrap_or("")),
                };
                let marks = [(*more, " more"), (*recursive, " recursive")];
                let marks: String = marks.iter().filter(|m| m.0).map(|m| m.1).collect();
                out.push(format!("{pad}{id} {label} -> {to}{marks}"));
                lines(children, depth + 1, out);
            }
            StoryItem::Block {
                kw,
                label,
                children,
                ..
            } => {
                out.push(format!("{pad}[{kw}] {label}").trim_end().to_string());
                lines(children, depth + 1, out);
            }
            StoryItem::Exit { kind, label, .. } => {
                out.push(format!("{pad}<{kind:?}> {label}"));
            }
        }
    }
}

fn told(e: &Arc<Engine>, path: &str, unit: &str, depth: u32) -> (Story, Vec<String>) {
    let s = e.story(path, unit, depth).unwrap();
    let mut v = Vec::new();
    lines(&s.items, 0, &mut v);
    (s, v)
}

fn count(items: &[StoryItem]) -> usize {
    items
        .iter()
        .map(|i| match i {
            StoryItem::Call { children, .. } => 1 + count(children),
            StoryItem::Block { children, .. } => count(children),
            StoryItem::Exit { .. } => 0,
        })
        .sum()
}

#[test]
fn ts_story_across_files() {
    let r = engine(&[
        (
            "src/store.ts",
            "import { writeFile } from 'node:fs/promises'\nimport { join } from 'node:path'\n\
             export class Store {\n  constructor(private dir: string) { check(dir) }\n\
             \x20 async save(id: string) { await writeFile(join(this.dir, id), JSON.stringify(id)) }\n}\n\
             function check(d: string) { if (!d) throw new Error('no dir') }\n",
        ),
        ("src/index.ts", "export * from './store'\n"),
        (
            "src/run.ts",
            "import { Store } from './index'\nexport interface Job { start(): void }\n\
             /** Runs a job. And more. */\n\
             export async function run(job: Job, ids: string[], done: () => void) {\n\
             \x20 if (!ids.length) return\n\
             \x20 const store = new Store('x')\n\
             \x20 console.log('go')\n\
             \x20 job.start()\n\
             \x20 if (ids.includes('a')) { ids.push('b') } else { done() }\n\
             \x20 for (const id of ids.map((i) => i.trim())) { await store.save(id) }\n\
             \x20 ids.forEach((id) => { mystery(id) })\n\
             \x20 return run(job, ids, done)\n}\n",
        ),
    ]);
    let (s, got) = told(&r.e, "src/run.ts", "run", 2);
    assert_eq!(
        got,
        [
            "0 new Store -> src/store.ts#Store",
            "  0.0 check -> src/store.ts#check",
            "1 job.start -> Unknown(Job)",
            "[unless] (ids.includes('a'))",
            "  2.0 done -> Unknown()",
            "[loop] for (const id of ids.map((i) => i.trim()))",
            "  3.0 store.save -> src/store.ts#Store.save",
            "    3.0.0 writeFile -> External(fs)",
            "[loop] each item of .forEach()",
            "  4.0 mystery -> Unknown()",
            "5 run -> src/run.ts#run recursive",
            "<Return> run(job, ids, done)",
        ]
    );
    assert_eq!(
        (s.resolved, s.external, s.unknown, s.truncated),
        (4, 1, 3, false)
    );
    assert!(s.hidden >= 6, "{}", s.hidden);
    assert_eq!(s.root.doc.as_deref(), Some("Runs a job."));
    assert_eq!(s.root.params.len(), 3);
    // One level: what the callees do is left out and said to be there.
    let (_, got) = told(&r.e, "src/run.ts", "run", 1);
    assert_eq!(got[0], "0 new Store -> src/store.ts#Store more");
    // The story of the target continues the ids of the call.
    let (_, got) = told(&r.e, "src/store.ts", "Store.save", 1);
    assert_eq!(got, ["0 writeFile -> External(fs)"]);
    // A callee without calls is told only for its throw.
    let (_, got) = told(&r.e, "src/store.ts", "Store", 2);
    assert_eq!(
        got,
        [
            "0 check -> src/store.ts#check",
            "  [if] (!d)",
            "    <Throw> new Error('no dir')"
        ]
    );
    assert!(r.e.story("src/run.ts", "nope", 1).is_err());
}

#[test]
fn rust_story_follows_full_paths_and_leaves_out_noise() {
    let r = engine(&[
        ("Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
        (
            "crates/my-core/Cargo.toml",
            "[package]\nname = \"my-core\"\n",
        ),
        (
            "crates/my-core/src/lib.rs",
            "pub struct Db;\nimpl Db { pub fn put(&self, k: &str) { std::fs::write(k, k).unwrap(); } }\n\
             pub fn open() -> anyhow::Result<Db> { Ok(Db) }\n",
        ),
        ("crates/app/Cargo.toml", "[package]\nname = \"app\"\n"),
        (
            "crates/app/src/main.rs",
            "enum E { A(u32) }\nstruct App { db: my_core::Db }\n\
             impl App {\n    fn go(&self, names: Vec<String>) -> anyhow::Result<()> {\n\
             \x20       let db = my_core::open()?;\n\
             \x20       if names.is_empty() { anyhow::bail!(\"none\") }\n\
             \x20       for n in names.iter().map(|n| n.trim()) { self.db.put(n); }\n\
             \x20       db.put(&format!(\"{}\", names.len()));\n\
             \x20       let _ = E::A(1);\n        Ok(())\n    }\n}\n",
        ),
    ]);
    let (_, got) = told(&r.e, "crates/app/src/main.rs", "App.go", 3);
    assert_eq!(
        got,
        [
            "0 my_core::open -> crates/my-core/src/lib.rs#open",
            "[if] names.is_empty()",
            "  <Throw> anyhow::bail!(\"none\")",
            "[loop] for n in names.iter().map(|n| n.trim())",
            "  2.0 self.db.put -> crates/my-core/src/lib.rs#Db.put",
            "    2.0.0 std::fs::write -> External(std::fs)",
            "3 db.put -> crates/my-core/src/lib.rs#Db.put",
            "  3.0 std::fs::write -> External(std::fs)",
            "<Return> Ok(())",
        ]
    );
}

#[test]
fn python_story() {
    let r = engine(&[
        ("pkg/__init__.py", ""),
        (
            "pkg/store.py",
            "import subprocess\n\nclass Store:\n    def __init__(self, path):\n        self.load(path)\n\n\
             \x20   def load(self, path):\n        subprocess.run(['x', path])\n",
        ),
        (
            "main.py",
            "import json\nimport pkg.store\n\ndef go(items: list):\n    s = pkg.store.Store('a')\n\
             \x20   if not items:\n        raise ValueError('none')\n\
             \x20   for i in sorted(items):\n        print(json.dumps(i))\n        s.load(i.strip())\n",
        ),
    ]);
    let (_, got) = told(&r.e, "main.py", "go", 3);
    assert_eq!(
        got,
        [
            "0 pkg.store.Store -> pkg/store.py#Store",
            "  0.0 self.load -> pkg/store.py#Store.load",
            "    0.0.0 subprocess.run -> External(subprocess)",
            "[if] not items",
            "  <Throw> ValueError('none')",
            "[loop] for i in sorted(items)",
            "  2.0 s.load -> pkg/store.py#Store.load",
            "    2.0.0 subprocess.run -> External(subprocess)",
        ]
    );
}

#[test]
fn a_story_stops_at_its_size_limit_and_says_so() {
    // `first` calls 300 functions, 20 others a few each: the small ones are told, not `first`.
    let mut text = String::from("export function leaf() {}\n");
    let calls = "  leaf()\n".repeat(395);
    text += &format!("export function first() {{\n{calls}}}\n");
    for i in 0..20 {
        text += &format!("export function f{i}() {{ leaf(); leaf() }}\n");
    }
    let all: String = (0..20).map(|i| format!("  f{i}()\n")).collect();
    text += &format!("export function main() {{\n  first()\n{all}}}\n");
    let r = engine(&[("src/a.ts", &text)]);
    let (s, got) = told(&r.e, "src/a.ts", "main", 4);
    assert!(s.truncated);
    assert_eq!(got[0], "0 first -> src/a.ts#first more");
    assert_eq!(count(&s.items), 21 + 40);
    assert_eq!(got.last().unwrap(), "  20.1 leaf -> src/a.ts#leaf");
}

fn paths(e: &Arc<Engine>, from: &str, to: &str, limit: usize) -> Vec<String> {
    e.find_paths(from, to, limit)
        .unwrap()
        .paths
        .iter()
        .map(|p| {
            let steps = p.steps.iter();
            let steps: Vec<String> = steps
                .map(|s| format!("{}:{}", s.target.name, s.call_line))
                .collect();
            steps.join(" > ")
        })
        .collect()
}

#[test]
fn paths_between_functions_files_and_folders() {
    let r = engine(&[
        (
            "ui/page.ts",
            "import { load, fast } from '../api/load'\n\
             export function page() { load(); fast() }\n\
             export function other() { fast() }\n",
        ),
        (
            "api/load.ts",
            "import { Db } from '../db/db'\n\
             export function load() { step() }\n\
             function step() { const d = new Db(); d.read() }\n\
             export function fast() { new Db().read() }\n",
        ),
        (
            "db/db.ts",
            "export class Db { constructor() { connect() } read() { connect() } }\n\
             export function connect() {}\n",
        ),
        (
            "api/load.test.ts",
            "import { page } from '../ui/page'\nexport function check() { page() }\n",
        ),
    ]);
    let e = &r.e;
    // Shortest first, then other ways that share no function in between.
    assert_eq!(
        paths(e, "ui/page.ts#page", "db/db.ts#Db.read", 5),
        [
            "page:0 > fast:2 > Db.read:4",
            "page:0 > load:2 > step:2 > Db.read:3"
        ]
    );
    assert_eq!(
        paths(e, "ui/page.ts#page", "db/db.ts#Db.read", 1),
        ["page:0 > fast:2 > Db.read:4"]
    );
    // Folders and files: any function in them. A class stands for its methods.
    let got = paths(e, "ui", "db/db.ts#Db", 1);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].matches(" > ").count(), 2, "{got:?}");
    assert!(got[0].contains(" > fast:"), "{got:?}");
    assert!(got[0].contains(" > Db"), "{got:?}");
    assert_eq!(paths(e, "ui/page.ts", "api", 1).len(), 1);
    // No path the other way, and tests are not a way unless they are asked for.
    assert!(paths(e, "db", "ui", 5).is_empty());
    assert!(paths(e, "api", "ui", 5).is_empty());
    assert_eq!(paths(e, "api/load.test.ts", "ui", 5), ["check:0 > page:2"]);
    assert!(e.find_paths("nope.ts", "ui", 5).is_err());
    assert!(e.find_paths("ui/page.ts#nope", "ui", 5).is_err());
    // Nothing to find between a place and itself.
    assert!(paths(e, "ui/page.ts#page", "ui/page.ts#page", 5).is_empty());
}

#[test]
fn paths_inside_a_folder_and_what_visited_counts() {
    let r = engine(&[
        (
            "lib/a.ts",
            "import { low } from './b'\nexport function top() { mid() }\n\
             function mid() { low() }\nexport function alone() {}\n",
        ),
        ("lib/b.ts", "export function low() {}\n"),
        ("app/c.ts", "export function main() {}\n"),
    ]);
    let e = &r.e;
    // A folder and a function in it, both ways round. Out of a folder, a path starts where the
    // folder is entered: `top` is the function nothing else in it calls.
    assert_eq!(
        paths(e, "lib", "lib/b.ts#low", 5),
        ["top:0 > mid:2 > low:3"]
    );
    assert_eq!(paths(e, "lib/a.ts#top", "lib", 1), ["top:0 > mid:2"]);
    // Nothing calls `main`, so the search ends at once. All it looked at is counted: the four
    // functions of the folder, and `main`.
    let s = e.find_paths("lib", "app/c.ts#main", 5).unwrap();
    assert!(s.paths.is_empty() && !s.truncated);
    assert_eq!(s.visited, 5);
    // From one function: those it reaches as well.
    let s = e.find_paths("lib/a.ts#top", "app", 5).unwrap();
    assert!(s.paths.is_empty());
    assert!(s.visited >= 2, "{}", s.visited);
}

#[test]
fn loops_without_a_head_have_a_short_label() {
    let r = engine(&[(
        "src/a.ts",
        "export function go() {}\n\
         export function forever() { for (;;) { go() } }\n\
         export function until(i: number) { for (; i < 3; i++) { go() } }\n\
         export function each() { for (let i = 0; i < 3; i++) { go() } }\n",
    )]);
    let head = |unit| told(&r.e, "src/a.ts", unit, 1).1[0].clone();
    assert_eq!(head("forever"), "[loop] for (;;)");
    assert_eq!(head("until"), "[loop] for (; i < 3; …)");
    assert_eq!(head("each"), "[loop] for (let i = 0; i < 3; …)");
}

/// The importance of every call of a story, by label.
fn scores(items: &[StoryItem], out: &mut Vec<(String, u8, iso_core::Confidence)>) {
    for i in items {
        match i {
            StoryItem::Call {
                label,
                importance,
                confidence,
                children,
                ..
            } => {
                out.push((label.clone(), *importance, *confidence));
                scores(children, out);
            }
            StoryItem::Block { children, .. } => scores(children, out),
            StoryItem::Exit { .. } => {}
        }
    }
}

/// Twenty functions in `other/many.ts` that all call `name` from `from`.
fn many_callers(name: &str, from: &str) -> String {
    let mut s = format!("import {{ {name} }} from '{from}'\n");
    for i in 0..20 {
        s += &format!("export function user{i}() {{ {name}('{i}') }}\n");
    }
    s
}

#[test]
fn a_story_scores_the_calls_that_matter_above_the_rest() {
    let r = engine(&[
        (
            "src/util/text.ts",
            "export function clean(s: string) { return s.trim() }\n",
        ),
        ("other/many.ts", &many_callers("clean", "../src/util/text")),
        (
            "src/core/engine.ts",
            "import { load } from './load'\nimport { save } from './save'\n\
             export async function runAll(x: string) {\n  const a = load(x)\n  check(a)\n  return save(a)\n}\n\
             function check(a: string) { if (!a) throw new Error('empty') }\n",
        ),
        (
            "src/core/load.ts",
            "export function load(x: string) { return parse(read(x)) }\n\
             function read(x: string) { return x }\nfunction parse(x: string) { return x }\n",
        ),
        (
            "src/core/save.ts",
            "export function save(x: string) { return write(x) }\nfunction write(x: string) { return x }\n",
        ),
        (
            "src/main.ts",
            "import { clean } from './util/text'\nimport { runAll } from './core/engine'\n\
             export async function main(argv: string[]) {\n\
             \x20 const a = clean(argv[0])\n\
             \x20 note(a)\n\
             \x20 try {\n    await runAll(pick(a))\n  } catch (e) {\n    report(e)\n  }\n\
             \x20 return finish(a)\n}\n\
             function note(a: string) {}\nfunction pick(a: string) { return a }\n\
             function report(e: unknown) { note(String(e)) }\n\
             function finish(a: string) { return a.length }\n",
        ),
    ]);
    let s = r.e.story("src/main.ts", "main", 1).unwrap();
    let mut got = Vec::new();
    scores(&s.items, &mut got);
    let of = |label: &str| {
        got.iter()
            .find(|g| g.0 == label)
            .unwrap_or_else(|| panic!("{label}: {got:?}"))
            .1
    };
    // The call that reaches the most, in another folder, awaited: far above the rest.
    assert!(of("runAll") >= 50, "{got:?}");
    for small in ["clean", "note", "pick", "report"] {
        assert!(of("runAll") > of(small) + 15, "{small}: {got:?}");
    }
    // A helper that twenty functions call loses against an equal that only this one calls.
    assert!(of("clean") < of("note") + 12, "{got:?}");
    // An argument of another call, and clean-up after an error, count for less than a plain call
    // of the same size; the call the function returns and ends with counts for more.
    assert!(of("pick") < of("note"), "{got:?}");
    assert!(of("report") < of("note"), "{got:?}");
    assert!(of("finish") > of("note") + 15, "{got:?}");
    // The same story two levels deep scores the same calls the same.
    let deep = r.e.story("src/main.ts", "main", 3).unwrap();
    let mut again = Vec::new();
    scores(&deep.items, &mut again);
    for (label, score, _) in &got {
        assert_eq!(
            again.iter().find(|g| g.0 == *label).map(|g| g.1),
            Some(*score),
            "{label}"
        );
    }
}

#[test]
fn only_a_call_through_a_trait_is_doubtful() {
    let r = engine(&[
        ("Cargo.toml", "[package]\nname = \"app\"\n"),
        (
            "src/store.rs",
            "pub trait Store {\n    fn save(&self, id: &str);\n}\n\
             pub struct Disk;\nimpl Disk {\n    pub fn flush(&self) {}\n}\n\
             pub fn open() -> Disk { Disk }\n",
        ),
        (
            "src/lib.rs",
            "mod store;\nuse store::{open, Disk, Store};\n\
             pub fn run(s: &dyn Store, d: &Disk) {\n    s.save(\"a\");\n    d.flush();\n    open();\n}\n",
        ),
    ]);
    let s = r.e.story("src/lib.rs", "run", 1).unwrap();
    let mut got = Vec::new();
    scores(&s.items, &mut got);
    let got: Vec<(&str, iso_core::Confidence)> = got.iter().map(|g| (g.0.as_str(), g.2)).collect();
    eprintln!("{got:?}");
    use iso_core::Confidence::*;
    assert_eq!(
        got,
        [
            ("s.save", Inferred),
            ("d.flush", Heuristic),
            ("open", Heuristic)
        ]
    );
}

fn steps(p: &iso_core::ipc::CallPath) -> String {
    let names: Vec<&str> = p.steps.iter().map(|s| s.target.name.as_str()).collect();
    names.join(" > ")
}

#[test]
fn paths_between_folders_tell_more_than_a_shared_helper() {
    let r = engine(&[
        (
            "lib/fmt.ts",
            "export function fmt(s: string) { return s }\n",
        ),
        ("other/many.ts", &many_callers("fmt", "../lib/fmt")),
        (
            "lib/jobs.ts",
            "export function runJob() {\n  const a = stepA()\n  const b = stepB(a)\n  return stepC(b)\n}\n\
             function stepA() { return 1 }\nfunction stepB(a: number) { return a }\n\
             function stepC(b: number) { return b }\n",
        ),
        (
            "app/handlers.ts",
            "import { fmt } from '../lib/fmt'\nimport { runJob } from '../lib/jobs'\n\
             export function onMessage() { prepare() }\n\
             function prepare() { fmt('a'); dispatch() }\n\
             function dispatch() { runJob() }\n",
        ),
    ]);
    let found = r.e.find_paths("app", "lib", 5).unwrap();
    let got: Vec<String> = found.paths.iter().map(steps).collect();
    // The shortest way from `app` into `lib` is the helper that twenty other functions call. It
    // comes last. Both paths start where `app` is entered, not at its last function.
    assert_eq!(
        got,
        [
            "onMessage > prepare > dispatch > runJob",
            "onMessage > prepare > fmt"
        ]
    );
    let fmt = found.paths[1].steps.last().unwrap();
    assert!(fmt.callers >= 20, "{}", fmt.callers);
    assert!(found.paths[0].steps.iter().all(|s| s.callers < 5));
    assert!(found.trail.is_none());
    // Asked for by name, the helper is an end like any other.
    assert_eq!(
        r.e.find_paths("app", "lib/fmt.ts#fmt", 5)
            .unwrap()
            .paths
            .iter()
            .map(steps)
            .collect::<Vec<_>>(),
        ["onMessage > prepare > fmt"]
    );
    // One path for each end in the folder, not one for each way to the same end.
    let r = engine(&[
        (
            "lib/a.ts",
            "export function big() {\n  const x = one()\n  return two(x)\n}\n\
             function one() { return 1 }\nfunction two(x: number) { return x }\n\
             export function small() { return 1 }\n",
        ),
        (
            "app/b.ts",
            "import { big, small } from '../lib/a'\n\
             export function first() { small(); big() }\nexport function second() { big() }\n",
        ),
    ]);
    let found = r.e.find_paths("app", "lib", 5).unwrap();
    let got: Vec<String> = found.paths.iter().map(steps).collect();
    // The end with more to it first. `second` reaches nothing new, so it starts no path.
    assert_eq!(got, ["first > big", "first > small"]);
}

#[test]
fn without_a_path_the_trail_says_where_it_stops() {
    let r = engine(&[
        (
            "a/start.ts",
            "import { mid } from './mid'\nexport function start() { mid('go') }\n",
        ),
        (
            "a/mid.ts",
            "import { hop } from '../b/target'\n\
             export function mid(name: string) {\n\
             \x20 const table: Record<string, () => void> = { go: hop }\n\
             \x20 return table[name]()\n}\n",
        ),
        (
            "b/target.ts",
            "export function hop() { target() }\nexport function target() {}\n\
             export function alone() {}\n",
        ),
    ]);
    let s =
        r.e.find_paths("a/start.ts#start", "b/target.ts#target", 5)
            .unwrap();
    assert!(s.paths.is_empty());
    let t = s.trail.expect("a trail");
    eprintln!("{t:?}");
    // From the start: `start` and `mid`, one call apart. Back from the target: `hop` calls it,
    // and nothing calls `hop`.
    assert_eq!((t.forward, t.forward_calls, t.backward), (2, 1, 2));
    assert_eq!(
        t.roots.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
        ["hop"]
    );
    // `mid` names `hop` in a table and calls through the table: that is where to look.
    let stop = &t.stops[0];
    assert_eq!(
        (
            stop.target.name.as_str(),
            stop.target.path.as_str(),
            stop.calls
        ),
        ("mid", "a/mid.ts", 1)
    );
    let lead = stop.lead.as_ref().expect("a lead");
    assert_eq!((lead.target.name.as_str(), lead.line), ("hop", 3));
    // A function nothing calls: the trail back ends at once, and says so.
    let s =
        r.e.find_paths("a/start.ts#start", "b/target.ts#alone", 5)
            .unwrap();
    let t = s.trail.expect("a trail");
    assert_eq!(t.backward, 1);
    assert_eq!(
        t.roots.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
        ["alone"]
    );
    assert!(t.stops.iter().all(|s| s.lead.is_none()));
}
