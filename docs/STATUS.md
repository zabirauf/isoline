# Status against the implementation plan

Plan: `docs/handoff/plan/implementation-plan.md`. Evidence for every number below is in
`docs/EVAL.md` and `eval/results/`.

## Workstreams

| Phase | Workstream | State | Acceptance test |
| --- | --- | --- | --- |
| 0 | Contracts | Done | Workspace, `CONTRACTS.md`, generated TypeScript bindings, CI on three systems |
| 1 | A. Walk, tree, index | Done | Reindexing unchanged files hashes and writes nothing; a three-file branch switch reports exactly three (`crates/iso-engine/tests/pipeline.rs`); history replay below |
| 1 | B. TS and JS | Done | Hand-written fact goldens (TS, TSX, CJS); tsconfig aliases, `extends`, barrels and workspace packages resolve in `fixtures/ts/monorepo` (26 cases) |
| 1 | C. Python | Done | Fact goldens; relative imports across packages (20 cases) |
| 1 | D. Rust, HTML, CSS | Done | Fact goldens; `use crate::a::b` and cross-crate uses in a two-crate workspace (24 cases); links (14 cases) |
| 1 | E. UI and Monaco | Done | Prototype views on mock and real data, Monaco behind `EditorHost`, flow-step line highlight, tier badges; 50 UI tests |
| 1 | F. Copilot sidecar | Done, live test pending | JSON-RPC round trips in mock mode; live Copilot SDK build compiles, never run against Copilot |
| 2 | G. Graph | Done | Layers by longest path over SCC condensation, cycles, impact, clustering (`crates/iso-graph`) |
| 2 | H. Call flow | Done | TS output equals `analyze.js` on `lifecycle.ts` (17 of 17 units) and on a fresh 600-file openclaw sample (2,026 of 2,026); Python and Rust match hand-written goldens |
| 2 | I. AI orchestrator | Done | Second run makes zero calls; one body edit makes one leaf request; estimate within 10% |
| 2 | M. Jobs and cache | Done | Body edit recomputes no dependents; export change recomputes only importers; restart redoes no finished file |
| 2 | N. Fallback tiers | Done | Go outline from query files only; unknown extensions open in the text tier |
| 3 | Integrate | Done | Every IPC command wired in Tauri; `iso-cli` exposes every feature; targets hold on a 14.6M-line repo |
| 4 | J. Modules and colors | Done | User renames survive reruns; colors stable; new files join their directory's module |
| 4 | K. Precise indexers | Done | A known wrong heuristic edge is corrected by a SCIP import (`pipeline.rs`); rust-analyzer and scip-typescript runs on real code |
| 4 | L. Scale rendering | Done | Canvas module map at 5,000 modules, slowest frame 2.2 ms in Chromium (not yet measured on WebView2 and WebKitGTK) |
| 5 | V. Validation loop | Three rounds plus history replay | See `docs/EVAL.md` |

Added after the plan, at the product owner's request: typed parameter signatures with
origin colors, definition peek on hover, go to definition with back and forward, links
without underlines, and Glance / Read / Dig detail levels (`docs/ux/progressive-disclosure.md`).

Then, also at the product owner's request:

- **Source tree at once:** the tree paints from the first walk (98 ms on 64,228 files), with
  files pending until parsed, instead of after indexing ends (`tree_changed` event).
- **Branches (`crates/iso-git`):** current branch, ahead/behind and changed files in the app
  bar; switch, create and fetch through the user's own `git`; the index follows a switch by
  reindexing exactly the files that differ. `git status` is cached until git's files or the
  watched tree change (it costs 0.6 s on openclaw).
- **Pull requests:** the main search matches the open ones on this computer (the list is read
  from GitHub at most once a minute) and looks up a number or a link; *Find a pull request* in
  Changes searches GitHub, in any state. Each one is a place of its own for Back and the trail.
  Works with a `gh` that lacks `baseRefOid` (before late 2024).
- **Compare:** any two branches, tags or commits, the working tree, or a pull request (through
  `gh`), without checking anything out. Functions and types added, deleted and modified,
  signature changes, calls added and removed, imports with what they resolve to on each
  side, module dependencies that appear or vanish, and deleted or re-signatured exports that
  unchanged files still call. Isoline's own last 40 commits (329 files) compare in 0.26 s;
  on openclaw (64,228 files) a working-tree change compares in 1.2 s, flagging a
  re-signatured function 1,209 files call and a deleted one 4 still call. Tests:
  `crates/iso-engine/tests/git.rs`, and `crates/iso-git` (a pull request fetched through
  `refs/pull/N/head` from a local remote, with a stand-in `gh`).

**Understanding first (2026-12-22, `docs/DESIGN.md`):** the folder map, stories, paths, saved
diagrams and change chapters. On openclaw (64,228 files) through the browser UI: first map of a
new process 0.26 to 0.35 s once `scope.bin` exists, a deeper folder 60 to 100 ms, a story about
0.1 s. Without `scope.bin` the first map took up to 3.9 s. Resolved call edges went from 381,263 to
405,768 with typed receivers, Rust paths without `use`, and names from `await import(…)`. Tests:
`crates/iso-engine/tests/{scope,story,chapters}.rs`.

**Following and ranking (2026-12-22, `docs/ROADMAP.md`):** after an independent review scored the
app 5 out of 10 for understanding.

- **Calls followed further.** TypeScript local aliases (`const run = fn as T`), `.mjs` files
  over the declaration files beside them, `const load = () => import(…)` wrappers, Rust method
  calls on locals (types from constructors, `Arc::clone`, return types, guards, closures passed
  to generic functions), and Tauri commands from `invoke("name")` to the handler (edge kind
  `command`). A call whose receiver type is unknown is shown as unknown, not as a call into
  another package. `EXTRACTOR_VERSION` is 6, so an index rebuilds once. On openclaw, call edges
  to repo symbols went from 405,768 to 410,493 and a full index takes 48 to 50 s as before. All
  8 calls the review found wrong or missing are right. `extensions/telegram` now reaches
  `executeDispatch` in 14 calls where there was no path. Tests: `tests/calls.rs`.
- **Stories open on what matters.** `runEntryMain` on openclaw shows 9 of its 51 calls at level
  one and folds 42; no arrow is dashed where 38 were.
- **Paths, most telling first,** with a trail when nothing is found; they cross command links.
- **Search by use.** `config` on openclaw leads with `OpenClawConfig`; tests and fixtures come
  last; several words match across name and path; `Engine.index` finds the method. Tests:
  `tests/search.rs`.
- **File page rebuilt** on the story engine's calls, with the neighbourhood in place of the
  dependency map and the call flow. On 8 files (156 functions) the page's calls equal each
  function's story. Detail levels are now List and Cards. Tests: `tests/fileview.rs`.
- **Map boxes by importance,** the rest as names, links of other kinds dotted, and *Start
  here* limited to real starts. `scope.bin` now holds entry points and flows (`FORMAT` 2).
- Timings on openclaw, one CLI process each: a story at depth 3 58 ms, a path search 55 to
  110 ms, a file view 17 ms, search 95 ms. In the browser the first map takes about 0.24 s once
  `scope.bin` exists; the first map after indexing is about 0.2 s slower than before because
  flows are computed first.

**The interface, rebuilt (2026-12-23, `docs/DESIGN.md`, `docs/ux/progressive-disclosure.md`):** after the
product owner found the app hard to dig into, hard to go back in, and unclear about AI.

- **Three places** in the bar: Map, Flows and Changes. A trail with Back, Forward and a list of
  visited places; Back restores level, selection, scroll, zoom and opened calls. One click goes into a
  box. A guide of five steps runs once and can be started again.
- **AI says what it is doing:** one status with coverage, the reason of a failure and where text
  shows; stored descriptions appear on the map, in flows, in Connect and in chapters. New commands:
  `ai_texts` and `ai_coverage`; `ai_job_done` carries `reason`. `iso-cli serve --ai mock|fail` runs
  this without a model.
- **No slower.** Chromium, 10 runs each, median before and after. This repo: first map 91 and 78 ms,
  into a folder 42 and 39 ms, a flow 75 and 75 ms. openclaw: 257 and 256 ms, 56 and 47 ms, 90 and 84 ms.

## Distribution

- **Releases:** `.github/workflows/release.yml` builds the app and `iso-cli` for macOS,
  Windows and Linux on arm64 and x64 (macOS x64 and Windows arm64 are cross-compiled) and
  publishes them with checksums when a `v*` tag is pushed.
- **Nix:** `flake.nix` builds `isoline` (Tauri, from source), `iso-cli` and
  `copilot-sidecar`; `.github/workflows/nix.yml` builds all three on Linux x64, Linux arm64
  and macOS.
- **Demo:** `app/ui/scripts/demo-video.mjs` records the annotated demo against the real
  engine through `iso-cli serve`.
- **Windows:** CI runs the whole test suite on `windows-latest`; this found that
  `std::fs::canonicalize`'s `\\?\` paths broke import resolution, now fixed with `dunce`.

## Decisions that refine the plan

- **One engine crate** (`iso-engine`) behind both the CLI and the app, so they cannot disagree.
- **Flow units per file** rather than per symbol, because controller methods on objects a
  factory returns need the whole file; still computed on demand and cached by content hash.
- **No git-seeded hashes.** A cold index reads every file to parse it anyway, and BLAKE3
  hashes faster than the read. Reopen uses a size and mtime check, then the Merkle tree.
- **tree-sitter stays the parser.** It indexes openclaw at about 20M lines per minute, 20
  times the target, so the Oxc swap the plan held in reserve is not needed. The one grammar
  gap that mattered (`import("x").T` in type positions) is masked before parsing.
- **Remote eval repos are pinned but unapproved** (`eval/repos.toml`); the rounds so far ran
  on local repos.

## What needs a human

These items from the plan:

1. Done: Isoline's GitHub OAuth app (client id `Ov23liMTukjjf5HWlgAg`, device flow) is the
   sidecar's default; `ISOLINE_GITHUB_CLIENT_ID` overrides it.
2. One live sign-in with a Copilot subscription, and a small credit budget for the first
   real AI passes.
3. Confirmation that Copilot's terms allow bulk background analysis from a third-party app.
4. Approval of the remote validation repos in `eval/repos.toml`.
5. Code-signing identities for macOS and Windows before distributing builds. The current
   `Isoline.app` and `.dmg` are unsigned local builds.

## Known gaps

- Rust `#[path]` module attributes and `cfg` are not followed by the Rust resolver.
- Python resolution cannot tell the standard library from third-party packages (both
  external).
- The 15 MB source-tree payload for a 64k-file repo loads in under a second; lazy
  per-directory loading is the next step for larger repos.
- Large-map frame times are measured in Chromium only.
- Live Copilot mode has never run against Copilot.
- The map, story, path and chapter views were checked in Chromium only, not in the desktop app's
  webviews, and not with a screen reader.
- Stories cannot follow calls to React `useCallback` constants or calls on interface-typed
  values past the interface. A story from a UI function therefore stops at the `Backend`
  interface and does not reach the command link; paths do cross it.
- A function value carried in an object field between functions is not followed, nor a loader
  made by a helper (`createLazyPromise(() => import(…))`). On openclaw this is where the trail
  from a channel to `runReplyAgent` still stops, at
  `src/auto-reply/reply/dispatch-from-config.execute.ts:171` and
  `get-reply-run-execute.ts:693`.
- Handlers registered and looked up by a string key are not linked. Tauri `invoke` wrappers
  written as `function` declarations are not recognised, only arrow or function-expression
  constants.
- Callers from other files on the file page come from the index's edges, not from stories, so
  a call only a story resolves (a factory-returned method in another file) is not listed there.
- *Start here* no longer lists an exported function nothing calls when other code uses its
  file, so a handler registered through a table can be missing from it.
- The story score was tuned on openclaw. Parts drawn on the map on request are remembered
  only until the app closes. The command link on the map was checked on this repo only.
- Data flow shows declared parameter and return types, not values traced through the code.
- `app/ui/scripts/demo-video.mjs` and `demo-video-git.mjs` still drive the interface from before
  2026-12-23 and do not run. `screenshots.mjs` was updated and passes. `screenshots-real.mjs`,
  `map-perf.mjs` and `index-perf.mjs` were updated.
- A flow does not follow a React component used in JSX: a component that only renders others has no
  calls to draw. It is left out of the starting points, and when opened from its file the page offers
  other functions of that file instead.
