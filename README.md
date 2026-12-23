<p align="center"><img src="docs/brand/logo.svg" width="112" alt="Isoline logo: four contour rings around a peak"></p>

# Isoline

A desktop app for understanding code without reading every line. Open a repo and Isoline shows
what is in it and where to start, one folder at a time. From any function it draws what happens
when it runs, across files, as a sequence, data-flow or architecture diagram. A change opens as
chapters in reading order. The code is always one click away in a Monaco editor.

Structure comes from deterministic parsing: tree-sitter, oxc_resolver and SQLite, all in Rust.
A model is used only to describe files, functions and folders in plain words, through the user's own
GitHub Copilot sign-in, and never before the user turns AI on for a repo.

![The map of openclaw: its top folders, what uses what, and where to start](app/ui/screenshots/openclaw-map-light.png)

## What it does

- **Any repo, any size.** Indexes 14.6M lines (openclaw, 64k files) in about 40 s on a
  laptop, reopens it in about 0.3 s, and opens a file in under 5 ms at the 95th percentile.
  Reindexing after an edit takes about 20 ms and touches only that file. The app stays
  responsive while it indexes: a file opened mid-index is parsed on its own without waiting
  for the index's writes (under 10 ms at the 95th percentile), index threads run below normal
  priority on Windows and Linux, and the file tree reaches the UI in a packed form a fifth the
  size of plain JSON.
- **Map:** one folder as at most 16 boxes, with the parts that use others on top. The boxes go to
  the parts that matter most (size, how much the others lean on them, and how much of what runs
  from the entry points passes through them); the rest is a row of names you can draw or open.
  Click a box to go in, or its `i` for details without going in; click a link to see the lines
  behind it. A link that is not a
  call, such as the commands a Tauri UI sends its backend, is drawn dotted and named. *Start
  here* lists entry points. Tests and other files are left out of the drawing and counted.
- **Flows:** follow a function's calls across files as a **sequence**, **data-flow** or
  **architecture** diagram. Fold, group, hide, reorder, rename and annotate its parts, save it,
  or copy it as Mermaid or SVG. A saved diagram keeps your choices, not the picture, so it follows
  the code. A flow opens on the calls that matter and folds the smaller ones into a counted row;
  *All* shows every call. The calls are read from the source, not recorded from a run: solid
  when followed through an import or a declared type, dashed through an interface or a trait,
  dotted when the target is unknown.
- **Connect two places** (under Flows): how one function, file or folder reaches another, the most telling route first.
  When there is none, the page shows how far the search got and which calls it could not follow.
- **Changes:** what a branch or pull request changes, in chapters: a comparison or pull request cut into parts that belong together, what
  others depend on first and tests beside what they test, each with a small call diagram, its
  diffs, and a count of what you have read.
- **File page:** the map around the file (who uses each thing in it, how its functions call each
  other, what it uses) or its code, beside a list of its functions. A function opens in place with
  what it does, who uses it, its signature, its calls and the way into its flow.
- **A way back:** a trail shows where you are, and Back (button, ⌘[, ⌥←, mouse button) gives each
  place back as you left it: level, selection, scroll and opened calls. A guide of five steps runs
  on your own repo the first time; start it again under **?**.
- **Five languages in full** (TypeScript, JavaScript, Python, Rust, HTML/CSS), an outline tier
  for Go, Java and C# driven only by tree-sitter query files, and a text tier for everything
  else. The tier is shown on every file.
- **Cross-file graph**: imports resolved through tsconfig paths, workspace packages,
  Python package roots and Cargo workspaces; call edges marked exact or heuristic; precise
  indexers (rust-analyzer, scip-typescript, scip-python) upgrade edges when installed.
- **Folder groups and colors**: the source tree is clustered into groups (modules) from directories and the
  import graph, colored, and renamable. Files and folders in the tree carry their module's
  color. The groups are under the repo's name, *About this repo*; selecting one there cuts the file
  tree down to its files. The map puts each import cycle in one column and keeps panning to a bitmap move, so a
  100k-file repo with tens of thousands of module links stays smooth.
- **Find a pull request** of a repo on GitHub from the main search (a title, author, branch, `#12` or a
  link), or among all of them, merged and closed too, in Changes. It needs the GitHub CLI (`gh`), signed in.
- **Any two sides** in Changes: any two revisions, the working tree, or a GitHub pull request,
  in the map's terms (*Impact*): the change by folder group, links between them and packages that appear or go
  (packages new to the repo are marked), deleted or re-signatured functions that unchanged
  files still call, every changed symbol, and a side-by-side diff. With AI on, one request
  writes a review: what the change does, the risks and checks to look at (each one opens the
  diff at its symbol), and a sentence for each changed module.
- **Overview**: with AI on, one run names every folder group and writes the repo's
  overview: what the system does, its layers from entry points to foundations, and the
  major flows of requests and data between modules, shown on *About this repo*, beside
  the first map and under Flows. It reads only the module graph and whatever summaries are cached, so it costs
  cents for a mid-size repo (about $0.70 for openclaw's 637 modules).
- **Gets faster with use**: everything derived is cached by content hash, so a branch switch
  back and forth costs nothing and AI summaries are never paid for twice.

## Install

Download a build for macOS, Windows or Linux (arm64 and x64) from the
[latest release](https://github.com/zabirauf/isoline/releases/latest): a `.dmg` for macOS,
an installer `.exe` or `.msi` for Windows, and an `.AppImage`, `.deb` or `.rpm` for Linux.
Each release also has the `iso-cli` binary for every target and a `SHA256SUMS.txt`. The builds
are not code-signed yet; see the release notes for opening them the first time.

To try what's on `main` without waiting for a release, use the
[nightly](https://github.com/zabirauf/isoline/releases/tag/nightly) pre-release. It is rebuilt
on every push to `main`, keeps the same file names (`Isoline_nightly_aarch64.dmg` and so on),
and is never marked Latest. On macOS or Linux, this installs it, or updates an existing install
in place:

```sh
curl -fsSL https://raw.githubusercontent.com/zabirauf/isoline/main/scripts/install.sh | sh
# --stable for the latest release instead, --cli to add iso-cli to ~/.local/bin
```

With Nix (flakes), build from source (the flake follows `main`):

```sh
nix run github:zabirauf/isoline                 # the desktop app
nix run github:zabirauf/isoline#iso-cli -- --help
nix profile install github:zabirauf/isoline      # or add overlays.default to your config
```

## Layout

| Path | What |
| --- | --- |
| `crates/iso-core` | Shared types, IPC payloads (TypeScript bindings generated into `app/ui/src/ipc/bindings`) |
| `crates/iso-walk` | Gitignore-aware walk, content hashing, Merkle tree, watcher |
| `crates/iso-parse` | tree-sitter parser pool, per-language extractors, the call-flow walker |
| `crates/iso-resolve` | Import resolution per language, SCIP import |
| `crates/iso-index` | SQLite schema and queries |
| `crates/iso-graph` | Layers, cycles, impact, module clustering |
| `crates/iso-cache`, `iso-jobs` | Content-addressed cache with early cutoff; priority queue |
| `crates/iso-ai` | Skeletons, Provider trait, budget, leaf/cluster/repo passes |
| `crates/iso-engine` | The operations behind every command, shared by the app and the CLI |
| `crates/iso-cli` | Every feature headless: `index`, `file`, `flow`, `impact`, `search`, `bench`, `eval`, `serve` |
| `sidecar/copilot` | Go sidecar: Copilot SDK behind JSON-RPC on stdio, with a mock mode |
| `app/src-tauri` | Tauri 2 shell |
| `app/ui` | React + TypeScript + Vite, Monaco behind one `EditorHost` |
| `fixtures/` | Small repos per language with hand-written expected output |
| `eval/` | Validation repo list and results per round |

Why the app works this way is in `docs/DESIGN.md`. What is still wrong and what comes next is in `docs/ROADMAP.md`. Contracts between the parts are in `CONTRACTS.md`. The build brief, design system and
prototype are in `docs/handoff/`. Status against the plan is in `docs/STATUS.md`; validation
results are in `docs/EVAL.md`.

## Build and run

Needs Rust (stable), Node 22+, and Go 1.23+ (Go 1.26 is fetched automatically for the live
Copilot sidecar build).

```sh
# UI dependencies and the Tauri CLI
(cd app/ui && npm ci) && (cd app && npm ci)

# Run the desktop app in development (Vite dev server + Tauri)
cd app && npm run dev

# Build the app (UI, sidecar and a release bundle)
cd app && npm run build

# Open a repo straight from the command line
./target/release/isoline /path/to/repo [path/inside/repo.ts]
```

Headless:

```sh
cargo run --release -p iso-cli -- -r /path/to/repo index          # index, print the report
cargo run --release -p iso-cli -- -r /path/to/repo file src/a.ts  # the file view as JSON
cargo run --release -p iso-cli -- -r /path/to/repo flow src/a.ts  # call flow, analyze.js shape
cargo run --release -p iso-cli -- -r /path/to/repo scope src      # one folder of the map
cargo run --release -p iso-cli -- -r /path/to/repo story src/a.ts run --depth 3
cargo run --release -p iso-cli -- -r /path/to/repo paths src/a.ts#run src/db
cargo run --release -p iso-cli -- -r /path/to/repo chapters main  # a change, in reading order
cargo run --release -p iso-cli -- -r /path/to/repo bench          # the performance targets
cargo run --release -p iso-cli -- eval --round round-3            # the validation loop
cargo run --release -p iso-cli -- serve                           # UI + engine on 127.0.0.1:7777
```

`iso-cli serve` is a development bridge: it serves the built UI and the engine over HTTP on
127.0.0.1 only (open `http://127.0.0.1:7777/?backend=http&repo=/path/to/repo`), which is how
screenshots of real data are taken headlessly (`app/ui/scripts/screenshots-real.mjs`). The
desktop app never uses it. Without either backend, `npm run dev` in `app/ui` runs the UI on
the prototype's mock data.

## Test

```sh
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace                       # unit, golden and acceptance tests
(cd sidecar/copilot && go vet ./... && go test ./...)
(cd app/ui && npm run typecheck && npm test && npm run build)
(cd app/ui && node scripts/screenshots.mjs)  # mock-data screenshots in light and dark
(cd app/ui && node scripts/map-perf.mjs . "?files=100000&modules=1500&fanout=15&index=0")
(cd app/ui && node scripts/index-perf.mjs /path/to/big/repo --cpu 4)  # responsiveness while indexing
```

## AI descriptions

Off by default, per repo. Turning it on starts the sidecar; nothing leaves the machine before
that. Once it is on, a file is summarized when it opens if its estimate is under $0.05 (about
a tenth of a cent is typical; this can be switched off in the AI panel), with progress beside
the file. A folder group, the whole repo or the repo's overview is written from the AI panel, which
shows the estimate first, as does the review of a change in Changes (one request with the change's facts and as much of the diff as fits 40k
tokens, cached per version of the change). Requests go out six at a
time. Every run has a budget it cannot exceed. Model text is written in ASD-STE100
Simplified Technical English: short sentences, the active voice, one meaning for each word. Sign in
with a GitHub account that has a Copilot plan (device flow through Isoline's OAuth app; the
token stays in the OS keychain). Release builds embed the Copilot CLI, whose license ships in
the app as `licenses/github-copilot-cli.txt`. The app remembers the GitHub login name (not the
token) next to its data, so it shows the sign-in without starting the sidecar. `ISOLINE_GITHUB_CLIENT_ID` overrides the OAuth
app.
`ISOLINE_SIDECAR_MOCK=1` runs the full pipeline against the sidecar's deterministic mock.

**AI** in the bar always says what is going on: off, writing 3 of 40, failed, or how many files are
described. Its panel gives the reason of a failure, what is covered and where the text shows.
Stored text appears on the map, in flows, on file pages and in chapters, marked **AI**; showing it never
calls a model. `iso-cli serve --ai mock` (or `--ai fail`) runs all of this without one.

**Settings** (⌘, or Ctrl+,) sets the appearance and the model of each task: file descriptions, folder groups,
the overview and change review. Under Advanced, it shows each task's system prompt and lets
you change it. A changed prompt keeps its own cached answers; resetting it brings the earlier
ones back. The settings apply to every repo (`<data>/ai_settings.json`). Under Costs, "Show the cost and
ask before each AI run" can be turned off: runs then start at once (each still has a budget
of twice its estimate), files are summarized when they open up to a limit, and only a run
estimated over that limit (default $1) asks first.

**Developer panel** (⌘⇧D or Ctrl+Shift+D, or from Settings): every model request of the
session with its system prompt, prompt, answer, tokens, cost and time; every backend call
with its time (also as median, 95th percentile and slowest per command); backend events; and
the app's state as JSON to copy into a bug report.

## Terminal

**Terminal** in the ⋯ menu, or Ctrl+` (also on macOS), opens shells in tabs, docked at the bottom
or on the right side (drag the edge to resize). A new tab starts your shell in the open repo's
folder: `$SHELL` as a login shell on macOS and Linux; PowerShell 7, else Windows PowerShell, on
Windows (ConPTY). Tabs keep running while the panel is hidden.

On macOS and Windows the shell's output is parsed natively by
[libghostty-vt](https://ghostty.org) (Ghostty's terminal core, from its official prebuilt
releases, through the `ghostty-vt` crate) on one thread per tab in `crates/iso-term`. The UI
only draws frames of the rows that changed, on a canvas: at most 60 a second, and never more
than it has drawn (each frame waits for the previous one's acknowledgement). So a command
that floods output never blocks the UI: `cat` of 32 MB keeps the UI at 60 frames a second with
no long tasks, also with the CPU slowed 4×, and a key reaches the screen in about 3 ms (8 ms
during the flood). Keys, paste and mouse go through Ghostty's encoders, so application cursor
keys, bracketed paste, mouse tracking and the Kitty keyboard protocol work as in Ghostty;
selection (double-click a word, triple-click a line) is Ghostty's too. On Linux, until the
build has Zig 0.17 for libghostty-vt, the output goes to
[ghostty-web](https://github.com/coder/ghostty-web) (the same parser as WebAssembly) in the UI.

Building: macOS links the prebuilt library with no extra tools (Nix fetches it ahead, see
`nix/ghostty-vt.nix`). The Windows release is a GNU-ABI archive, so the MSVC targets link with
`rust-lld` (set in `.cargo/config.toml`). `iso-cli serve --terminal` serves terminals over the
HTTP bridge for tests.

| | macOS | Windows and Linux |
|---|---|---|
| New tab | ⌘T | Ctrl+Shift+T |
| Close tab | ⌘W | Ctrl+Shift+W |
| Next / previous tab | ⌘⇧] / ⌘⇧[, or Ctrl+Tab / Ctrl+Shift+Tab | Ctrl+Tab / Ctrl+Shift+Tab, or Ctrl+PageDown / Ctrl+PageUp |
| Go to tab 1 to 9 | ⌘1 … ⌘9 | Alt+1 … Alt+9 |
| Clear | ⌘K | Ctrl+Shift+K |
| Copy / paste / select all | ⌘C / ⌘V / ⌘A | Ctrl+Shift+C / Ctrl+Shift+V (Ctrl+V also pastes) / Ctrl+Shift+A |
| Show, focus or hide the panel | Ctrl+` | Ctrl+` |

Every other Ctrl key goes to the shell (Ctrl+C, Ctrl+W, Ctrl+R and so on).

## License

MIT.
