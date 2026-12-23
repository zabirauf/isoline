# Isoline contracts

Frozen at the end of phase 0. Change them only through the lead: an agent that needs a change
stops and reports the exact change it needs.

The build brief is `docs/handoff/plan/implementation-plan.md`. This file records what phase 0
actually froze, including the places where it refines the plan.

## Repo layout

```text
crates/
  iso-core      shared types only, no IO                       (lead)
  iso-index     SQLite schema, migrations, typed queries       (lead)
  iso-walk      walk, content hash, Merkle tree, watcher       (lead)
  iso-parse     parser pool, extractors, call-flow walker      (see ownership below)
  iso-resolve   import resolution, one module per language     (see ownership below)
  iso-graph     layers, cycles, clusters, impact               (lead)
  iso-cache     versioned content-addressed store              (lead)
  iso-jobs      priority background queue                      (lead)
  iso-ai        Provider trait, skeletons, budget, passes      (workstream I)
  iso-git       git and gh through their command lines         (lead)
  iso-engine    wires the crates into operations               (lead)
  iso-cli       headless commands                              (lead)
sidecar/copilot Go: Copilot SDK behind JSON-RPC on stdio       (workstream F)
app/src-tauri   Tauri commands, thin wrappers over iso-engine  (lead)
app/ui          React + TypeScript + Vite, Monaco              (workstream E)
fixtures/<lang>/<case>/   source files + expected/*.json
tools/analyze   the prototype's analyze.js, generic copy, for TS goldens
eval/           repos.toml, results/<round>.json, reports
```

`iso-engine` is an addition to the plan: `iso-cli` and `app/src-tauri` both call it, so the
app and the headless tool can never disagree.

## File ownership

| Workstream | Owns |
| --- | --- |
| Lead | everything not listed below; `iso-parse/src/lib.rs`, `iso-parse/src/lang/mod.rs`, `iso-parse/src/util.rs` (agents may append helpers at the end of `util.rs`), `iso-resolve/src/lib.rs` |
| B + H. TS/JS and call flow | `iso-parse/src/lang/ts.rs`, `iso-parse/src/lang/js.rs`, `iso-parse/src/flow/**`, `iso-parse/queries/{typescript,javascript}/**`, `iso-resolve/src/js.rs`, `fixtures/ts/**`, `fixtures/js/**`, `tools/analyze/**`, `iso-parse/tests/ts_*.rs`, `iso-parse/tests/js_*.rs`, `iso-parse/tests/flow_*.rs`, `iso-resolve/tests/js_*.rs` |
| C + D + N. Python, Rust, HTML, CSS, generic | `iso-parse/src/lang/{python,rust,html,css,generic}.rs`, `iso-parse/queries/{python,rust,html,css,go,java,csharp}/**`, `iso-resolve/src/{python,rust,html}.rs`, `fixtures/{python,rust,html,css,go,java,csharp,text}/**`, `iso-parse/tests/{python,rust,html,css,generic}_*.rs`, `iso-resolve/tests/{python,rust,html}_*.rs` |
| E. UI | `app/ui/**` except `app/ui/src/ipc/bindings/**` (generated) |
| F + I. Sidecar and AI | `sidecar/copilot/**`, `crates/iso-ai/**` (the `Provider` trait and its request/response types are frozen) |

Each agent works in its own git worktree and branch. Done means: `cargo fmt --check`,
`cargo clippy --all-targets -- -D warnings` and `cargo test` pass for the crates touched, and the
agent's golden files match.

## 1. Core types (`iso-core`)

- `FileId(u64)` = hash64 of the repo-relative path with `/` separators.
  `SymbolId(u64)` = hash64 of path + qualified name + kind. Both serialize as 16-char hex
  strings on the wire, because JavaScript numbers cannot hold a u64.
- `Language` (26 values) with `tier()`, `monaco_id()`, `detect(path, first_line)`.
- `Tier`: `full` (TS, TSX, JS, JSX, Python, Rust, HTML, CSS), `outline` (Go, Java, C#),
  `text` (everything else).
- `FileFacts { symbols, imports, calls, refs, has_errors }`. `refs` is an addition to the
  plan: references from a symbol's body to file-level names (imports and local
  declarations), with a `type_position` flag. The cards' "Imports used" and "type-only"
  chips and `TypeUse` edges come from it.
- `SymbolFact.qualified_name` is unique per file and kind: `Class.method`, `outer.inner`.
- `Confidence { exact, heuristic, inferred }`, `EdgeKind { import, call, typeuse, command }`,
  `Target { symbol, external, unresolved }`, `Edge`.
- `FileFacts.commands: CommandFact[]`: Tauri command handlers a file defines
  (`#[tauri::command] fn name`) and command names it sends (`invoke("name")`, also through a
  local arrow wrapper). A `command` edge joins a sender to the one handler of that name; with
  no handler, or two, there is no link and the row stays unresolved with
  `to_external = "tauri\0name"`, so a handler added later links it. The index `meta` key
  `command_senders` lists the files to revisit.
- A JavaScript file wins over the declaration file beside it (`x.mjs` over `x.d.mts`) when an
  import is resolved; `import type` still gets the declarations.
- Lines are 1-based everywhere.

### Call flow

`FlowItem` and `FlowUnit` serialize to exactly the JSON shape of the prototype's
`analyze.js`, so golden files compare with `serde_json::Value` equality:

```json
{"t":"call","label":"foo","target":{"kind":"fn","id":"foo"},"line":3,"await":false,"optional":false,"argOf":null,"inner":[]}
{"t":"block","kind":"cond","kw":"if","label":"(x)","line":4,"children":[]}
{"t":"exit","kind":"return","label":"x","line":5,"early":false}
{"id":"f","owner":"f","method":null,"start":1,"end":9,"async":false,"params":["a"],"tree":[]}
```

Flow targets carry the prototype's kinds (`fn`, `ext`, `method`, `local`, `param`, `builtin`,
`other`) rather than the plan's `Target` enum, because the view colors steps by those kinds.

**Golden rule for TS:** `fixtures/ts/**/expected/flows.json` is produced by
`node tools/analyze/analyze.js <file>`. That copy differs from the prototype's analyzer by one
deleted line: the prototype hard-coded `harness.runAttempt` and `harness.classify` as external
calls for its one input file. The prototype's original output is kept as
`fixtures/ts/lifecycle/expected/flows.prototype.json`; the only differences are those two
targets (`ext` in the prototype, `method` in the generic golden).

## 2. Extractor interface (`iso-parse`)

```rust
pub trait Extractor: Send + Sync {
    fn language(&self) -> Language;
    fn extract(&self, path: &Path, source: &str, tree: &tree_sitter::Tree) -> FileFacts;
    fn flow_units(&self, path: &Path, source: &str, tree: &tree_sitter::Tree) -> Vec<FlowUnit>; // default: empty
}
pub fn grammar(lang) -> Option<tree_sitter::Language>;
pub fn parse(lang, source, old_tree) -> Option<Tree>;   // per-thread parser pool
pub fn extractor(lang) -> Option<&'static dyn Extractor>;
pub fn extract_file(path, lang, source) -> FileFacts;
pub fn flow_units(path, lang, source) -> Vec<FlowUnit>;
```

The plan's per-symbol `flow(source, tree, symbol)` became per-file `flow_units`, because unit
discovery (methods on a controller object a factory returns) needs the whole file. It still
runs on demand when a file is opened, and its result is cached by content hash.

Extractor conventions:

- `exported`: TS/JS `export`, Python public module-level names (no leading `_`, or listed in
  `__all__`), Rust `pub`, CSS/HTML always false.
- `signature`: declaration head up to the body, whitespace collapsed, at most 200 chars.
- `doc`: JSDoc / docstring / `///` text without markers.
- `calls[].caller` and `refs[].from`: qualified name of the innermost enclosing
  function or method, or `None` at top level.
- Callables (function cards) are `function` and `method` symbols. Arrow functions and
  function expressions bound to a top-level `const` are `function` symbols.

## 3. Index schema (`iso-index`)

`crates/iso-index/migrations/0001_init.sql` is the schema: `files`, `tree_nodes`, `symbols`,
`imports`, `edges`, `modules`, `file_modules`, `derived`, `jobs`, `meta`. `ai_cache` lives in
a database shared by all repos (`migrations/ai_cache.sql`). Additions to the plan:
`files.lines`, `files.facts_hash`, `files.exports_hash` (early cutoff), `files.status`,
`imports.external`, `imports.unresolved`, `edges.from_file`, `modules.dir`.

Databases live under the app data folder: `<data>/repos/<hash of root>/index.sqlite` and
`<data>/ai_cache.sqlite`. `ISOLINE_DATA_DIR` overrides `<data>` (tests and eval use it).

## 4. IPC commands (`app/src-tauri`)

Payload types are in `crates/iso-core/src/ipc.rs`; TypeScript bindings are generated into
`app/ui/src/ipc/bindings/` by `cargo test -p iso-core`. Field names are camelCase.

| Command | Args | Returns | Events |
| --- | --- | --- | --- |
| `open_repo` | `path` | `RepoSummary`; starts background indexing | `index_progress: IndexProgress`, `index_done: RepoSummary` |
| `get_tree` | | `TreeNode` (root) | |
| `get_file_view` | `path` | `FileView` | Cards plus the file's neighbourhood: `purpose` (its own comment and facts from the code), `used_by` (each used symbol, by folder, code before tests), `links` (calls between its functions) and `depends_on`. Call counts and `links` are the story engine's calls. |
| `get_flow` | `path`, `unit` | `FlowUnit` | Kept for the CLI (`iso-cli flow`); the UI draws a function's calls with `get_story`. |
| `get_source` | `path`, `start?`, `end?` | `SourceSlice` | |
| `get_impact` | `symbol` (hex id), `transitive` | `Impact` | |
| `get_module_map` | | `ModuleMap` | |
| `get_tree_packed` | | `TreePacked` | The tree of `get_tree` in parallel arrays (a sixth of the size); the UI loads this one. |
| `get_architecture` | | `Architecture \| null` | The last repo pass: overview, layers and major flows. Never calls a model. |
| `search` | `query`, `limit?` | `SearchHit[]` | Up to four words, matched across name and path. Ranked by how well the name fits, then by use; tests, fixtures, examples and generated code come last. `Owner.method` and `Owner::method` find that method. |
| `ai_status` / `ai_sign_in` / `ai_sign_out` | | `AiStatus` | |
| `ai_estimate` | `scope`, `path?` | `AiEstimate` | |
| `ai_run` | `scope`, `path?`, `budgetUsd` | `AiRunHandle` | `ai_progress: AiProgress`, `summary_ready: { path }`, `ai_job_done: { jobId, stored, failed, reason, costUsd, error }` once per run (`failed`: items without a usable answer, `reason`: the first cause). Scope `architecture` skips file summaries: cluster and repo passes only. |
| `ai_texts` | `paths` (at most 80) | `AiFileTexts[]` | Stored text about these files and their functions. Reads the cache only, never calls a model. |
| `ai_coverage` | | `AiCoverage` | How many files and folder groups have stored text, and whether the overview does. |
| `ai_enable` | `enabled` | `AiStatus` | |
| `ai_review` | `comparison` (as `compare` returned it) | `ReviewState` | The cached review of the change, else its estimate. Never calls a model. |
| `ai_review_run` | `comparison`, `budgetUsd` | `ChangeReview` | One request (the review model) with the change's facts and as much of the diff as fits 40k tokens; cached by prompt hash. |
| `ai_config` | | `AiConfig` | Each task's model (summaries, modules, architecture, review) and system prompt with its default, and the models to choose from. Lists the account's models when signed in; sends no code. |
| `ai_set_config` | `update: AiConfigUpdate` | `AiConfig` | Saves models, prompts (null: the default) and Economy to `<data>/ai_settings.json`, for every repo. |
| `ai_requests` | | `AiRequestRow[]` | Model requests of this session, newest first (in memory, at most 300). |
| `ai_request` | `id` | `AiRequestDetail \| null` | One request with its system message, prompt and answer. |
| `ai_requests_clear` | | `null` | Empties the request log. |
| `term_native` | | `bool` | True on macOS and Windows: output is parsed natively (libghostty-vt in `iso-term`) and arrives as frames. False on Linux: raw bytes for ghostty-web. |
| `term_open` | `cwd` (null: home), `cols`, `rows`, `cellW`, `cellH` (device px), `theme`, `onData: Channel` | `{ id, shell, cwd }` | Starts the user's shell on a PTY (`$SHELL -l`; PowerShell on Windows). `onData` gets JSON frames (rows that changed, at most 60/s, each after the previous one's `ack`) or raw bytes. |
| `term_input` | `id`, `input` | `null` | Native terminals: `key`, `text`, `paste`, `mouse`, `wheel`, `select`, `selectAll`, `scroll`, `clear`, `resize`, `theme`, `focus`, `refresh`, `ack` (`iso_term::engine::Input`). Keys, paste and mouse are encoded with Ghostty's encoders. |
| `term_copy` | `id` | `string \| null` | The selection as text. |
| `term_write` / `term_resize` | `id`, `data` / `cols`, `rows` | `null` | Raw input and PTY resize, for the ghostty-web path. |
| `term_close` | `id` | `null` | Stops the shell. `term_exit { id, code }` follows, as it does when the shell exits by itself. |
| `get_jobs` | | `JobsState` | `job_progress: JobsState` |
| `rename_module` | `id`, `name?`, `color?` | `ModuleInfo` | |
| `recent_repos` | | `string[]` | |
| `git_status` | | `GitStatus` (`isRepo: false` outside git) | `git_changed: GitStatus` |
| `git_refs` | | `GitRefs` | |
| `git_switch` | `name`, `create` | `GitStatus`; reindexes the files that differ | `git_changed`, `files_changed`, `tree_changed`, `index_done` |
| `git_fetch` | | `GitStatus` | `git_changed` |
| `git_prs` | `query`, `prState` (`open`, `closed`, `merged` or `all`) | `PullRequests` (`available: false` and a `message` without `gh`). `query` is a GitHub search, or a number or link, which finds that one in any state | |
| `compare` | `base`, `head`, `threeDot`, `pr?` | `Comparison` | `packages`: packages that changed files start or stop importing, with how many unchanged files import them. |
| `compare_file` | `base`, `head`, `path`, `oldPath?` | `FileDiffText` | |
| `get_scope` | `path` ("" for the repo), `show?` (part ids) | `ScopeView` | One folder as boxes in rows, users on top, with the links between them. Chains of single folders are skipped, so `ScopeView.path` can be deeper than `path`. With more parts than fit, boxes go to the highest scoring (size, place between the other parts, share of what runs from the entry points); a file where a program starts and anything in `show` always get one. The others are in `rest` (at most 40 names, most important first) with totals, and `rest_links`. `ScopeBox.doc_from` names the file a description came from. |
| `get_scope_link` | `path`, `from`, `to` (box ids) | `LinkEvidence[]` | The imports and calls behind one link. `LinkEvidence.kind` and `ScopeLink.other` carry links that are neither: `command`, and `cross-language` for a call from one language family into another. |
| `get_entry_points` | `path`, `limit?` (12) | `EntryPoint[]` | Where a reader can start, under one folder. `EntryKind` `used` marks a public function listed because code outside the folder calls it most, for folders with fewer than three real starts. |
| `get_story` | `path`, `unit`, `depth?` (2) | `Story` | One function's calls in order, followed across files. The sequence, data-flow and architecture drawings all come from it. |
| `find_paths` | `from`, `to`, `limit?` (5) | `PathSearch` | How one place reaches another through calls and commands, the most telling route first: small helpers with many callers are passed through last, and each path has its own end. `PathStep.callers` is set from 15 callers up. With no path, `trail` says how far the search got each way and lists reached functions whose calls it could not follow (`TrailStop`, `TrailCall`, `TrailLead`). |
| `change_story` | `comparison` (as `compare` returned it) | `ChangeStory` | The change as chapters in reading order. |
| `diagrams` | | `Diagram[]` | Saved diagrams of this repo. |
| `diagram_save` / `diagram_delete` | `diagram` / `id` | `Diagram[]` | The list after the change. |

`tree_changed` (no payload) fires when the set of files changes: right after the first walk
lists a new repo's files as pending, long before parsing ends, and when files are added or
deleted. The UI refetches `get_tree` on it.

`compare` takes any revision git understands for `base` and `head`; `head` may be `worktree`
for uncommitted changes, and `pr` (a pull request number, through `gh`) replaces both. With
`threeDot` the base side is the merge base of the two, as a pull request shows it. Nothing is
checked out: both sides are read with `git cat-file --batch` and parsed with the index's
extractors. `compare_file` takes the resolved `Comparison.base.sha` and `head.sha`.

None of the map, story, path and chapter commands calls a model: every box and arrow comes from
the index. What a view leaves out (tests, built-ins, calls with no known target) is counted in
its payload, and the UI shows the count. A story lists *possible* calls read from the source, not
a recorded run. Each `StoryItem` call has an `importance` of 0 to 100, scored when the story is
told (what the callee reaches, how far away it is, awaited, returned, last hand-off, against
being a small helper with many callers); the UI shows the highest and folds the rest. Its
`confidence` is `inferred` when the call goes through an interface or a trait, and `via` is
`command` when the callee is reached by name across a process boundary. `Diagram.state` is the UI's own JSON (depth, grouping, folds, names, notes); the
engine stores it without reading it, in `diagrams.json` next to the repo's index. The design
behind these commands is in `docs/DESIGN.md`.

`get_flow` takes a path and a unit id (`fn`, `Class.method`, `factory.method`) rather than a
`SymbolId`, because controller methods are units but not symbols.

## 5. Cache keys and job kinds

`iso_core::cache`: `derived_key(kind, content_hash, version)` for `facts`, `flow`, `graph`;
`ai_key(content_hash, prompt_version, model, kind)` for the AI cache. When a task has a
prompt the user wrote, `iso-ai` appends `~p<prompt hash>` to the content hash of that task's
kinds, so its answers never mix with the default prompt's. `EXTRACTOR_VERSION`
and `FLOW_WALKER_VERSION` invalidate only their own rows.

`iso_core::jobs`: `JobKind { parse, resolve, graph, precise, ai_leaf, ai_cluster, ai_repo }`,
`Priority { VisibleFile, Neighbors, ExpandedOrRecent, Repo, Precise, Ai }`.

## 6. Sidecar protocol (`sidecar/copilot` ↔ `iso-ai`)

Newline-delimited JSON-RPC 2.0 on the sidecar's stdin/stdout; logs go to stderr. Every reply
that used a model carries token counts. Methods:

| Method | Params | Result |
| --- | --- | --- |
| `status` | `{}` | `{ signedIn, user?, mock, version }` |
| `signIn` | `{ clientId? }` | `{ userCode, verificationUri, expiresIn }` (device flow starts) |
| `signInPoll` | `{}` | `{ signedIn, user? }` |
| `signOut` | `{}` | `{ signedIn: false }` |
| `listModels` | `{}` | `{ models: ModelInfo[] }` |
| `complete` | `CompletionRequest` | `Completion` |
| `shutdown` | `{}` | `{}` |

`--mock` (or `ISOLINE_SIDECAR_MOCK=1`) answers every method without a network call, with
deterministic text and token counts of `ceil(chars / 4)`. All built-in SDK tools are
excluded and the system message is replaced in live mode, so the model never reads the repo.

## Rules that apply to everyone

- No model calls in tests. No network outside the sidecar.
- The UI never parses code; it receives ready-to-render data.
- Golden files are written first, by hand or by the reference analyzer, and never
  regenerated just to make a test pass.
