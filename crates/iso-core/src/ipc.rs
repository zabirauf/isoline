//! IPC payloads. The UI calls only the commands listed in CONTRACTS.md and receives only
//! these types. TypeScript bindings are generated into `app/ui/src/ipc/bindings` by
//! `cargo test -p iso-core export_bindings`.
//!
//! Field names are camelCase on the wire.

use serde::{Deserialize, Serialize};

use crate::{Confidence, FileId, ImportKind, Language, SymbolId, SymbolKind, Tier};

#[cfg(feature = "ts")]
use ts_rs::TS;

macro_rules! ipc {
    ($($item:item)*) => {
        $(
            #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
            #[cfg_attr(feature = "ts", derive(TS))]
            #[cfg_attr(feature = "ts", ts(export))]
            #[serde(rename_all = "camelCase")]
            $item
        )*
    };
}

ipc! {
    pub struct TierCounts {
        pub full: u32,
        pub outline: u32,
        pub text: u32,
    }

    pub struct LangCount {
        pub lang: Language,
        pub label: String,
        pub files: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub lines: u64,
    }

    /// Returned by `open_repo`. Indexing continues in the background.
    pub struct RepoSummary {
        pub root: String,
        pub name: String,
        pub files: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub lines: u64,
        pub tiers: TierCounts,
        pub languages: Vec<LangCount>,
        /// Files whose facts are current.
        pub indexed: u32,
        /// Root of the Merkle tree at the last completed index.
        pub root_hash: Option<String>,
        pub ai_enabled: bool,
    }

    /// Event `index_progress`.
    pub struct IndexProgress {
        pub phase: IndexPhase,
        pub done: u32,
        pub total: u32,
        pub current: Option<String>,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub elapsed_ms: u64,
    }

    pub struct TreeNode {
        pub name: String,
        /// Repo-relative path with `/` separators; "" for the root.
        pub path: String,
        pub is_dir: bool,
        pub lang: Option<Language>,
        pub tier: Option<Tier>,
        pub module: Option<String>,
        /// CSS color for the module, light theme. The UI adjusts for dark.
        pub color: Option<String>,
        pub status: FileStatus,
        pub lines: u32,
        pub children: Vec<TreeNode>,
    }

    /// Returned by `get_tree_packed`: the same tree as `get_tree` in parallel arrays, about a
    /// sixth of the size (no repeated paths, colors or keys). Node 0 is the root; every other
    /// node comes after its parent, children in order.
    pub struct TreePacked {
        /// Parent node of each node (0 for the root itself).
        pub parent: Vec<u32>,
        pub names: Vec<String>,
        /// Bit 0: directory. Bits 1-2: status (indexed, pending, failed, skipped). Bits 3-4:
        /// tier (none, full, outline, text).
        pub flags: Vec<u8>,
        /// 0: none; else 1 + an index into `langs`.
        pub lang: Vec<u16>,
        pub langs: Vec<Language>,
        /// 0: none; else 1 + an index into `modules` and `colors`.
        pub module: Vec<u32>,
        pub modules: Vec<String>,
        pub colors: Vec<String>,
        pub lines: Vec<u32>,
    }

    /// Returned by `get_file_view`: the function cards of one file and its neighbourhood (what
    /// it is for, who uses it, what it depends on, and the calls between its functions).
    pub struct FileView {
        pub path: String,
        pub name: String,
        pub lang: Language,
        pub lang_label: String,
        pub monaco_lang: String,
        pub tier: Tier,
        pub lines: u32,
        pub content_hash: String,
        /// Number of layers (max level + 1); 0 when there are no functions.
        pub layers: u32,
        /// What the file says it is for: its own doc comment or first comment. Never a model's.
        pub purpose: Option<FilePurpose>,
        /// What other files of the repo use from this one.
        pub used_by: FileUses,
        /// What this file leans on, by folder: repo code first, then packages.
        pub depends_on: Vec<DepGroup>,
        /// Calls between this file's functions, as the story of each function has them.
        pub links: Vec<FnLink>,
        pub functions: Vec<FnCard>,
        pub types: Vec<TypeDecl>,
        pub modules: Vec<ImportModule>,
        /// Line range covering the import block, when imports are contiguous at the top.
        pub imports_range: Option<LineRange>,
        /// Outline for tier-2 files, and for symbols that are not cards in tier 1.
        pub outline: Vec<OutlineItem>,
        /// Flow units available in this file (top-level functions, methods, controller methods).
        pub flow_units: Vec<FlowUnitRef>,
        /// Files in the repo that import this one.
        pub importers: Vec<FileRef>,
        /// Model-written overview of the file, if cached.
        pub overview: Option<AiText>,
        pub has_errors: bool,
        pub module: Option<ModuleRef>,
        /// Definition targets for names used in this file (see `SymbolTarget`).
        pub targets: Vec<SymbolTarget>,
    }

    pub struct LineRange {
        pub start: u32,
        pub end: u32,
    }

    /// The first paragraph of a file's own comment.
    pub struct FilePurpose {
        pub text: String,
        /// A doc comment for the file (`//!`, a module docstring, a package comment), or only
        /// the first comment in it.
        pub doc: bool,
        pub start: u32,
        pub end: u32,
    }

    /// A call from one function card to another in the same file. These are the calls the
    /// story of `from` shows one level deep, so the file page and the story agree.
    pub struct FnLink {
        pub from: String,
        pub to: String,
        /// Line of the first such call.
        pub line: u32,
        /// Calls of `to` from `from`.
        pub count: u32,
        pub confidence: Confidence,
        /// The unit inside `from` that makes the call, when it is not the card's own
        /// (`makeController.start`).
        pub via: Option<String>,
    }

    /// One function's calls, counted as its story counts them one level deep. Possible calls
    /// read from the source, not a recorded run.
    pub struct CallCounts {
        /// Functions of this file it calls.
        pub here: u32,
        /// Functions of other files it calls.
        pub elsewhere: u32,
        /// Calls into packages.
        pub external: u32,
        /// Calls whose target the index does not know.
        pub unknown: u32,
        /// Calls left out: built-ins and methods of standard types.
        pub hidden: u32,
        /// The story stopped at its size limit.
        pub truncated: bool,
    }

    /// Who uses a file. Tests are counted apart, and come last in every list.
    pub struct FileUses {
        /// Files that use something from this one, tests not counted.
        pub files: u32,
        pub test_files: u32,
        /// Used symbols, most used first, then exports with no use found.
        pub symbols: Vec<SymbolUse>,
        /// Symbols past the limit of the list.
        pub more: u32,
        /// Imports of the file itself: a namespace import, a module declaration, a re-export.
        pub whole: Option<SymbolUse>,
    }

    pub struct SymbolUse {
        /// Qualified name in this file; empty for the file itself.
        pub name: String,
        pub kind: Option<SymbolKind>,
        /// Where it is declared.
        pub line: u32,
        pub exported: bool,
        /// Files that use it, tests not counted.
        pub files: u32,
        pub test_files: u32,
        /// Functions in other files that call it, tests included.
        pub callers: u32,
        /// By folder: code first, then tests, most files first.
        pub groups: Vec<UseGroup>,
        /// Folders past the limit of the list, and the files in them.
        pub more_groups: u32,
        pub more_files: u32,
    }

    pub struct UseGroup {
        pub folder: String,
        pub test: bool,
        pub files: u32,
        /// One use per file, at most a few; `files` counts them all.
        pub refs: Vec<UseRef>,
    }

    /// The line that proves a use.
    pub struct UseRef {
        pub path: String,
        pub line: u32,
        /// The function that makes the call. `None` for an import.
        pub by: Option<String>,
        pub kind: UseKind,
    }

    /// Files this file depends on, in one folder or from outside the repo.
    pub struct DepGroup {
        /// Repo folder; empty for packages and for imports that did not resolve.
        pub folder: String,
        pub kind: DepKind,
        pub items: Vec<DepItem>,
    }

    pub struct DepItem {
        /// File name, or the package.
        pub name: String,
        /// Repo-relative path, for a file of the repo.
        pub path: Option<String>,
        /// What is taken from it: imported names and called functions.
        pub names: Vec<String>,
        /// Only types are taken.
        pub type_only: bool,
        /// Line in this file of the import, or of the first call when nothing is imported.
        pub line: u32,
        /// Calls into it, from the stories of this file's functions.
        pub calls: u32,
        /// Nothing of it is imported here: it is reached through a call only.
        pub by_call: bool,
    }

    pub struct FileRef {
        pub path: String,
        pub line: Option<u32>,
    }

    pub struct ModuleRef {
        pub id: String,
        pub name: String,
        pub color: String,
    }

    /// One function card.
    pub struct FnCard {
        pub id: SymbolId,
        /// Display name: `run`, or `MyClass.run` for methods.
        pub name: String,
        pub qualified_name: String,
        pub kind: SymbolKind,
        pub start: u32,
        pub end: u32,
        pub exported: bool,
        pub is_async: bool,
        pub signature: String,
        pub doc: Option<String>,
        /// Longest call path to a leaf within this file. Entry points have the highest level.
        pub level: u32,
        /// Other cards in this file this one calls (by `name`), in the order of `FileView.links`.
        pub calls: Vec<String>,
        pub called_by: Vec<String>,
        /// What its story counts one call deep. `None` when the function has no call flow.
        pub story: Option<CallCounts>,
        /// Declared in a test module, or the whole file is a test.
        pub test: bool,
        /// Imported value names used in the body.
        pub uses: Vec<String>,
        /// Imported names used only in type positions.
        pub type_uses: Vec<String>,
        /// Functions in other files that call it, tests included.
        pub external_callers: u32,
        pub summary: Option<Summary>,
        /// Flow unit id for this card (same as `name` for top-level functions).
        pub unit: Option<String>,
        /// Parameters and return type parsed from the declaration.
        pub sig: SigInfo,
    }

    /// A declaration's parameter list and return type, as written.
    pub struct SigInfo {
        pub params: Vec<ParamInfo>,
        /// Return type text, whitespace collapsed (`Promise<Result>`, `-> io::Result<()>` gives `io::Result<()>`).
        pub returns: Option<String>,
    }

    pub struct ParamInfo {
        /// Name as written: `harness`, `self`, `{ a, b }`, `*args`.
        pub name: String,
        /// Type annotation text, whitespace collapsed, if any.
        pub type_text: Option<String>,
        /// Default value text, if any.
        pub default: Option<String>,
        /// Rest or variadic parameter (`...xs`, `*args`, `**kw`).
        pub rest: bool,
        /// Optional parameter (`x?: T` or has a default).
        pub optional: bool,
    }

    /// Where a name used in this file is defined: drives type colors, hover definitions and
    /// click-to-jump. Every identifier that appears in a card signature, every import binding
    /// and every top-level symbol of the file has one.
    pub struct SymbolTarget {
        pub name: String,
        pub origin: SymbolOrigin,
        pub kind: Option<SymbolKind>,
        /// Repo-relative file of the definition; `None` for external and builtin names.
        pub path: Option<String>,
        pub start: u32,
        pub end: u32,
        /// Module specifier for imported and external names.
        pub module: Option<String>,
        pub doc: Option<String>,
        pub signature: Option<String>,
    }

    /// Model output for one symbol, always shown with an AI marker.
    pub struct Summary {
        /// One sentence that starts with a verb.
        pub desc: String,
        /// Three to seven algorithm steps.
        pub algo: Vec<String>,
        pub notes: Vec<Note>,
        pub model: String,
        /// False when the text came from a doc comment rather than a model.
        pub ai: bool,
    }

    pub struct Note {
        pub kind: NoteKind,
        pub text: String,
    }

    pub struct AiText {
        pub text: String,
        pub model: String,
    }

    pub struct TypeDecl {
        pub id: SymbolId,
        pub name: String,
        pub kind: SymbolKind,
        pub start: u32,
        pub end: u32,
        pub exported: bool,
        pub doc: Option<String>,
        pub summary: Option<String>,
    }

    /// An imported module with the symbols this file takes from it.
    pub struct ImportModule {
        /// Specifier as written.
        pub id: String,
        pub kind: ImportKind,
        /// Repo-relative path when the specifier resolves inside the repo.
        pub resolved: Option<String>,
        /// Package or standard-library import (outside the repo).
        pub external: bool,
        pub symbols: Vec<ImportSym>,
        pub line: u32,
    }

    pub struct ImportSym {
        pub name: String,
        pub type_only: bool,
        /// A member reached through a parameter rather than imported directly.
        pub member: bool,
    }

    pub struct OutlineItem {
        pub name: String,
        pub kind: SymbolKind,
        pub start: u32,
        pub end: u32,
        pub depth: u32,
    }

    pub struct FlowUnitRef {
        pub id: String,
        pub owner: String,
        pub method: Option<String>,
        pub start: u32,
        pub end: u32,
        /// One-sentence description of the unit (model output or doc comment), when known.
        pub summary: Option<String>,
    }

    /// Returned by `get_source`.
    pub struct SourceSlice {
        pub path: String,
        pub start: u32,
        pub end: u32,
        pub text: String,
        pub monaco_lang: String,
    }

    pub struct SymRef {
        pub id: SymbolId,
        pub name: String,
        pub path: String,
        pub line: u32,
        pub confidence: Confidence,
        /// Hops from the queried symbol (1 = direct).
        pub depth: u32,
    }

    /// Returned by `get_impact`.
    pub struct Impact {
        pub symbol: SymRef,
        pub dependents: Vec<SymRef>,
        pub dependencies: Vec<SymRef>,
        pub files_affected: u32,
    }

    pub struct ModuleInfo {
        pub id: String,
        pub name: String,
        pub role: Option<String>,
        pub color: String,
        pub source: ModuleSource,
        /// Directory prefix the module is anchored to.
        pub dir: String,
        pub files: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub lines: u64,
    }

    pub struct ModuleEdge {
        pub from: String,
        pub to: String,
        /// Number of file-level import edges between the two modules.
        pub weight: u32,
    }

    /// Returned by `get_module_map`.
    pub struct ModuleMap {
        pub modules: Vec<ModuleInfo>,
        pub edges: Vec<ModuleEdge>,
        pub cycles: Vec<Vec<String>>,
    }

    pub struct SearchHit {
        pub kind: SearchKind,
        pub name: String,
        pub path: String,
        pub line: Option<u32>,
        pub symbol_kind: Option<SymbolKind>,
        pub score: f32,
    }

    pub struct AiStatus {
        pub sidecar: SidecarState,
        pub signed_in: bool,
        pub user: Option<String>,
        pub models: Vec<AiModel>,
        pub enabled_for_repo: bool,
        pub mock: bool,
        /// Device-flow code to show while signing in.
        pub device_code: Option<DeviceCode>,
        pub message: Option<String>,
    }

    pub struct DeviceCode {
        pub user_code: String,
        pub verification_uri: String,
    }

    pub struct AiModel {
        pub id: String,
        pub name: String,
        /// USD per million input tokens.
        pub input_per_m: f64,
        pub output_per_m: f64,
    }

    /// Returned by `ai_estimate`.
    pub struct AiEstimate {
        pub scope: AiScope,
        pub symbols: u32,
        pub cached: u32,
        pub requests: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub tokens_in: u64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub tokens_out: u64,
        pub cost_usd: f64,
        pub model: String,
    }

    pub struct AiRunHandle {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub job_id: u64,
        pub estimate: AiEstimate,
    }

    /// Returned by `get_architecture`: the repo pass's overview, kept until the next one.
    pub struct Architecture {
        pub overview: String,
        pub layers: Vec<ArchLayer>,
        pub flows: Vec<ArchFlow>,
        pub model: String,
        /// Modules the overview was written from.
        pub modules: u32,
        /// Unix seconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub written_at: u64,
    }

    pub struct ArchLayer {
        pub name: String,
        /// Module ids.
        pub modules: Vec<String>,
    }

    /// A major path that requests or data take through the modules.
    pub struct ArchFlow {
        pub name: String,
        pub text: String,
        /// Module ids, in the order the data passes through them.
        pub modules: Vec<String>,
    }

    /// Returned by `ai_texts`: what a model has written about one file. Read from the cache.
    pub struct AiFileTexts {
        pub path: String,
        pub overview: Option<AiText>,
        /// One sentence for each described function, by qualified name.
        pub functions: Vec<AiFnText>,
    }

    pub struct AiFnText {
        pub name: String,
        pub text: String,
        pub model: String,
    }

    /// Returned by `ai_coverage`: how much of the repo has text by a model.
    pub struct AiCoverage {
        /// Files of code that can be described.
        pub files: u32,
        /// Files with a stored overview or at least one described function.
        pub files_covered: u32,
        pub functions: u32,
        pub functions_covered: u32,
        pub modules: u32,
        /// Modules with a role written by a model.
        pub modules_covered: u32,
        pub architecture: bool,
    }

    /// Event `ai_job_done`: an AI run ended, after all of its passes.
    pub struct AiJobDone {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub job_id: u64,
        pub stored: u32,
        /// Items that got no usable answer.
        pub failed: u32,
        pub cost_usd: f64,
        /// Why the run stopped or wrote nothing.
        pub error: Option<String>,
        /// The first reason an item failed, also when others were written.
        pub reason: Option<String>,
    }

    /// Event `ai_progress`.
    pub struct AiProgress {
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub job_id: u64,
        pub done: u32,
        pub total: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub tokens_in: u64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub tokens_out: u64,
        pub cost_usd: f64,
        pub finished: bool,
        pub error: Option<String>,
    }

    /// Returned by `get_jobs`; event `job_progress`.
    pub struct JobsState {
        pub queued: u32,
        pub running: u32,
        pub done: u32,
        pub failed: u32,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub cache_hits: u64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub cache_misses: u64,
        pub hit_rate: f64,
        pub pending_files: Vec<String>,
    }

    pub struct FileIdWire {
        pub id: FileId,
    }

    // ---------- git ----------

    /// Returned by `git_status`. `isRepo` is false when the folder is not in a git work tree.
    pub struct GitStatus {
        pub is_repo: bool,
        /// Current branch; `None` when HEAD is detached.
        pub branch: Option<String>,
        /// Short commit id of HEAD; `None` before the first commit.
        pub head: Option<String>,
        pub upstream: Option<String>,
        pub ahead: u32,
        pub behind: u32,
        /// Tracked files with changes, staged or not.
        pub changed: u32,
        pub untracked: u32,
        /// `merge`, `rebase`, `cherry-pick`, `revert` or `bisect` while one is in progress.
        pub operation: Option<String>,
        /// A remote points at github.com, so pull requests can be listed through `gh`.
        pub github: bool,
    }

    pub struct GitBranch {
        /// `main`, or `origin/main` for a remote branch.
        pub name: String,
        pub remote: bool,
        pub current: bool,
        /// Short commit id of the tip.
        pub sha: String,
        pub subject: String,
        pub author: String,
        /// Committer date of the tip, unix seconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub date: i64,
        pub upstream: Option<String>,
    }

    pub struct GitCommit {
        pub sha: String,
        pub short: String,
        pub subject: String,
        pub author: String,
        /// Committer date, unix seconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub date: i64,
        /// Branch and tag names that point at this commit.
        pub refs: Vec<String>,
    }

    pub struct GitTag {
        pub name: String,
        pub sha: String,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub date: i64,
    }

    /// Returned by `git_refs`: what the branch menu and the compare pickers offer.
    pub struct GitRefs {
        /// Local branches first, then remote ones; most recent commit first within each.
        pub branches: Vec<GitBranch>,
        pub tags: Vec<GitTag>,
        /// Recent commits on HEAD.
        pub commits: Vec<GitCommit>,
    }

    pub enum PrState {
        Open,
        Closed,
        Merged,
    }

    pub struct PullRequest {
        pub number: u32,
        pub title: String,
        pub author: String,
        pub head_ref: String,
        pub base_ref: String,
        pub draft: bool,
        pub state: PrState,
        pub url: String,
        /// Last update, unix seconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub updated: i64,
        pub additions: u32,
        pub deletions: u32,
        pub changed_files: u32,
    }

    /// Returned by `git_prs`. `available` is false when `gh` is missing or not signed in;
    /// `message` then says what to do. With it true and no items, `message` can say why a link
    /// or number found nothing.
    pub struct PullRequests {
        pub available: bool,
        pub message: Option<String>,
        pub items: Vec<PullRequest>,
    }

    // ---------- compare ----------

    /// One side of a comparison, resolved.
    pub struct CompareRev {
        /// What was asked for: `main`, `a1b2c3d`, `pr:12`, `worktree`.
        pub spec: String,
        /// Full commit id; `worktree` for uncommitted changes.
        pub sha: String,
        /// Display text: `main`, `#12 · fix-login`, `Working tree`.
        pub label: String,
        pub subject: Option<String>,
    }

    pub struct CompareTotals {
        pub files: u32,
        pub added: u32,
        pub modified: u32,
        pub deleted: u32,
        pub renamed: u32,
        pub additions: u32,
        pub deletions: u32,
        pub symbols_added: u32,
        pub symbols_deleted: u32,
        pub symbols_modified: u32,
        pub signatures_changed: u32,
        pub imports_added: u32,
        pub imports_deleted: u32,
    }

    /// Returned by `compare`: what changed between two revisions, in the map's terms.
    pub struct Comparison {
        pub base: CompareRev,
        pub head: CompareRev,
        /// The base side is this merge base of the two (what a pull request shows).
        pub merge_base: Option<String>,
        pub pr: Option<PullRequest>,
        pub files: Vec<FileChange>,
        pub totals: CompareTotals,
        /// Modules with changed files, most changed lines first.
        pub modules: Vec<ModuleChange>,
        /// Module dependencies whose file-level import count changed.
        pub module_edges: Vec<ModuleEdgeChange>,
        /// Deleted or re-signatured functions that unchanged files still call.
        pub impact: Vec<ImpactItem>,
        /// Packages that changed files start or stop importing.
        #[serde(default)]
        pub packages: Vec<PackageChange>,
        /// Commits on the head side that the base side lacks, newest first (at most 200).
        pub commits: Vec<GitCommit>,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub elapsed_ms: u64,
        /// Too many changed files: symbols were compared for the first ones only.
        pub truncated: bool,
    }

    /// A package (external dependency) that the change starts or stops importing.
    pub struct PackageChange {
        pub name: String,
        /// `added`: imported by changed files that did not import it before; `deleted`: the
        /// other way round.
        pub change: ChangeKind,
        /// The changed files.
        pub files: Vec<String>,
        /// Unchanged files that import it. 0 for an added package: new to the repo; 0 for a
        /// deleted one: the repo no longer uses it.
        pub elsewhere: u32,
    }

    /// Returned by `ai_review` and `ai_review_run`: the AI review of a comparison.
    pub struct ChangeReview {
        /// What the change does and why, 2 to 5 sentences.
        pub summary: String,
        /// What the reviewer must look at, risks first.
        pub notes: Vec<ReviewNote>,
        /// One sentence for each changed module.
        pub modules: Vec<ModuleNote>,
        pub model: String,
        /// Changed files whose diff was too large to send.
        pub files_without_patch: u32,
    }

    pub struct ReviewNote {
        pub kind: ReviewKind,
        pub text: String,
        pub path: Option<String>,
        pub symbol: Option<String>,
    }

    pub struct ModuleNote {
        pub id: String,
        pub text: String,
    }

    /// Returned by `ai_review`: the cached review, else what writing one costs.
    pub struct ReviewState {
        pub review: Option<ChangeReview>,
        pub cost_usd: f64,
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub tokens_in: u64,
        pub model: String,
        pub files_without_patch: u32,
    }

    /// One AI task: the model it uses and its system prompt. Returned by `ai_config`.
    pub struct AiTaskConfig {
        pub task: AiTask,
        pub model: String,
        /// The model Isoline picks for this task from the listed models.
        pub default_model: String,
        /// The system message every request of this task starts with.
        pub prompt: String,
        pub default_prompt: String,
        /// The prompt is the user's, not the default.
        pub custom_prompt: bool,
    }

    /// Returned by `ai_config` and `ai_set_config`.
    pub struct AiConfig {
        pub tasks: Vec<AiTaskConfig>,
        /// Name modules with the summaries model.
        pub economy: bool,
        /// Models to choose from: the account's list when signed in, else the defaults.
        pub models: Vec<AiModel>,
        /// `models` came from the account (false: the built-in defaults).
        pub models_listed: bool,
    }

    /// One task's settings in `ai_set_config`. A null prompt means the default prompt.
    pub struct AiTaskUpdate {
        pub task: AiTask,
        pub model: String,
        pub prompt: Option<String>,
    }

    pub struct AiConfigUpdate {
        pub tasks: Vec<AiTaskUpdate>,
        pub economy: bool,
    }

    /// One model request in this session, for the developer panel (`ai_requests`).
    pub struct AiRequestRow {
        pub id: u32,
        pub task: AiTask,
        pub model: String,
        /// Unix time in milliseconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub started_ms: u64,
        /// Null while the request runs.
        pub duration_ms: Option<u32>,
        pub state: AiRequestState,
        pub tokens_in: u32,
        pub tokens_out: u32,
        pub cached_tokens_in: u32,
        pub cost_usd: f64,
        pub max_tokens: u32,
        pub system_chars: u32,
        pub prompt_chars: u32,
        pub answer_chars: u32,
        pub error: Option<String>,
    }

    /// Returned by `ai_request`: one request in full.
    pub struct AiRequestDetail {
        pub row: AiRequestRow,
        pub system: String,
        pub prompt: String,
        /// The model's answer, as it came back.
        pub answer: String,
    }

    pub struct FileChange {
        pub path: String,
        /// Path on the base side, for renames.
        pub old_path: Option<String>,
        pub change: ChangeKind,
        pub lang: Language,
        pub tier: Tier,
        pub additions: u32,
        pub deletions: u32,
        pub binary: bool,
        pub module: Option<ModuleRef>,
        /// Functions, classes and types added, deleted or modified, in file order.
        pub symbols: Vec<SymbolChange>,
        /// Imports added and deleted, with what they resolve to.
        pub imports: Vec<ImportChange>,
    }

    pub struct SymbolChange {
        /// Qualified name: `run`, `MyClass.run`.
        pub name: String,
        pub kind: SymbolKind,
        /// `added`, `deleted` or `modified`.
        pub change: ChangeKind,
        pub exported: bool,
        pub signature_before: Option<String>,
        pub signature_after: Option<String>,
        /// Lines on the base side (absent for added symbols).
        pub before: Option<LineRange>,
        /// Lines on the head side (absent for deleted symbols).
        pub after: Option<LineRange>,
        /// Callees that appear in, or vanish from, the body.
        pub calls_added: Vec<String>,
        pub calls_deleted: Vec<String>,
        /// Call sites in other files, from the index.
        pub callers: u32,
    }

    pub struct ImportChange {
        /// `added` or `deleted`.
        pub change: ChangeKind,
        pub specifier: String,
        /// Repo file it resolves to.
        pub file: Option<String>,
        /// Package it resolves to.
        pub external: Option<String>,
    }

    pub struct ModuleChange {
        pub id: String,
        pub name: String,
        pub color: String,
        pub dir: String,
        pub files: u32,
        pub additions: u32,
        pub deletions: u32,
        /// Symbols added, deleted or modified in the module.
        pub symbols: u32,
    }

    pub struct ModuleEdgeChange {
        pub from: String,
        pub to: String,
        /// File-level imports from `from` to `to` on each side.
        pub before: u32,
        pub after: u32,
    }

    pub struct ImpactItem {
        pub symbol: String,
        pub path: String,
        pub change: ChangeKind,
        pub signature_before: Option<String>,
        pub signature_after: Option<String>,
        /// Call sites in files the comparison did not change (the first 50 files).
        pub callers: Vec<FileRef>,
        /// Unchanged files that call it, including the ones not listed.
        pub caller_files: u32,
        /// The symbol is not in the index (the head side is checked out), so `callers` are the
        /// files that import it from its file rather than call edges.
        pub by_import: bool,
    }

    /// Returned by `compare_file`: both versions of one file, for the diff view.
    pub struct FileDiffText {
        pub path: String,
        pub old_path: Option<String>,
        pub before: Option<String>,
        pub after: Option<String>,
        pub monaco_lang: String,
    }

    // ---------- scope map: one folder at a time ----------

    /// Returned by `get_scope`: what is inside one folder, in reading order, and how the parts
    /// use each other. Tests, generated files and type-only imports are left out of the links.
    pub struct ScopeView {
        /// The folder shown ("" for the root). Chains of single folders are skipped, so this can
        /// be deeper than the folder asked for.
        pub path: String,
        /// Root to this folder, for the breadcrumb.
        pub crumbs: Vec<ScopeCrumb>,
        /// First sentence of the folder's README or module doc, if any.
        pub doc: Option<String>,
        /// The file that `doc` was read from.
        pub doc_from: Option<String>,
        /// Parts of the folder, users first and foundations last (row, then size).
        pub boxes: Vec<ScopeBox>,
        pub links: Vec<ScopeLink>,
        /// Folders outside this one that use it, most imports first (at most 8).
        pub used_by: Vec<ScopeOutside>,
        /// Folders outside this one that it uses, most imports first (at most 8).
        pub uses: Vec<ScopeOutside>,
        /// Files left out: tests and fixtures, and files without code.
        pub test_files: u32,
        pub other_files: u32,
        /// Share (0 to 1) of import weight between the boxes that goes against the order.
        pub upward: f32,
        /// Parts of the folder that got no box, most important first (at most 40).
        pub rest: Vec<ScopeRest>,
        /// All the parts without a box, those not listed in `rest` included.
        pub rest_parts: u32,
        pub rest_files: u32,
        pub rest_lines: u32,
        /// Opens every part without a box, by name.
        pub rest_id: Option<String>,
        /// Links between a box and a part listed in `rest`, strongest first.
        pub rest_links: Vec<ScopeLink>,
        /// Program starts, commands and handlers in the repo: the flows that `ScopeBox::flows`
        /// counts.
        pub flows: u32,
    }

    /// A part of a folder that the map names but does not draw.
    pub struct ScopeRest {
        /// What to ask `get_scope` for (a file: its path).
        pub id: String,
        pub name: String,
        pub kind: ScopeKind,
        pub files: u32,
        pub lines: u32,
        /// Flows that pass it (see `ScopeBox::flows`).
        pub flows: u32,
    }

    pub struct ScopeCrumb {
        pub path: String,
        pub name: String,
    }

    pub struct ScopeBox {
        /// Repo-relative path of the folder or file; `<folder>/*` for a group.
        pub id: String,
        pub name: String,
        pub kind: ScopeKind,
        /// 0 is the top row: parts that use others and are used by few.
        pub row: u32,
        pub files: u32,
        pub lines: u32,
        /// Tests under this part.
        pub test_files: u32,
        pub doc: Option<String>,
        /// The file that `doc` was read from: a README, a module's first comment, a manifest.
        pub doc_from: Option<String>,
        /// For a folder: the names of its main parts, most important first (at most 6).
        pub parts: Vec<String>,
        /// Flows that pass it: of all the program starts, commands and handlers of the repo,
        /// those that reach code in here within five calls.
        pub flows: u32,
        /// A program starts in it.
        pub starts: bool,
        /// The functions and types the rest of the repo uses most (at most 5).
        pub key_symbols: Vec<ScopeSymbol>,
        /// For groups: the paths inside (at most 400).
        pub members: Vec<String>,
        /// Number of parts shown when this box is opened (0: a file).
        pub children: u32,
        /// Imports from and to the other boxes and the outside.
        pub fan_in: u32,
        pub fan_out: u32,
    }

    pub struct ScopeSymbol {
        pub name: String,
        pub path: String,
        pub line: u32,
        pub kind: SymbolKind,
        /// Callers and type users in other parts.
        pub used_by: u32,
    }

    pub struct ScopeLink {
        pub from: String,
        pub to: String,
        /// File-level runtime imports.
        pub imports: u32,
        /// Resolved calls.
        pub calls: u32,
        /// Links of other kinds than an import or a plain call, such as a command sent to
        /// another process. Empty for most links.
        pub other: Vec<ScopeLinkKind>,
        /// Goes against the reading order: from a lower row to a higher one, or in a cycle.
        pub upward: bool,
    }

    /// How many times one part reaches another in a way that is not an import or a plain call.
    pub struct ScopeLinkKind {
        /// The kind as the index names it: `command` for a Tauri command.
        pub kind: String,
        pub count: u32,
    }

    pub struct ScopeOutside {
        pub path: String,
        pub name: String,
        pub imports: u32,
    }

    /// Returned by `get_scope_link`: the evidence behind one link, most used first.
    pub struct LinkEvidence {
        pub from_path: String,
        pub line: u32,
        pub to_path: String,
        /// Imported names, or the called function.
        pub names: Vec<String>,
        pub call: bool,
        /// For a link that is neither an import nor a plain call: its kind (`command`).
        pub kind: Option<String>,
    }

    /// Returned by `get_entry_points`: where a reader can start.
    pub struct EntryPoint {
        pub symbol: SymbolId,
        pub path: String,
        pub unit: String,
        pub line: u32,
        pub kind: EntryKind,
        pub doc: Option<String>,
        /// Folders that a trace of three calls reaches.
        pub reach: u32,
        /// For kind `used`: callers outside the folder asked about.
        pub used_by: u32,
    }

    // ---------- story: one function's calls across files ----------

    /// Returned by `get_story`: a function's calls in order, followed into the functions they
    /// reach. The sequence, data-flow and architecture diagrams are all drawn from this.
    pub struct Story {
        pub root: StoryTarget,
        pub items: Vec<StoryItem>,
        pub depth: u32,
        /// Calls in the story, by how they resolved.
        pub resolved: u32,
        pub external: u32,
        /// Calls whose target the index does not know (shown, marked).
        pub unknown: u32,
        /// Calls left out: built-ins and methods of standard types.
        pub hidden: u32,
        /// The size limit stopped the walk: some calls have `more` set.
        pub truncated: bool,
    }

    pub struct StoryTarget {
        pub symbol: SymbolId,
        pub path: String,
        /// Qualified name, and the id of its flow unit.
        pub name: String,
        /// The class, struct or interface it belongs to.
        pub owner: Option<String>,
        pub start: u32,
        pub end: u32,
        pub exported: bool,
        pub doc: Option<String>,
        pub params: Vec<ParamInfo>,
        pub returns: Option<String>,
        pub test: bool,
    }

    /// Returned by `find_paths`: how one place reaches another, the most telling paths first.
    /// Paths through helpers that everything calls come last.
    pub struct PathSearch {
        pub paths: Vec<CallPath>,
        /// Functions visited; the search stops at a limit.
        pub visited: u32,
        pub truncated: bool,
        /// When no path was found: how far the search got, and where to look.
        #[serde(default)]
        pub trail: Option<Trail>,
    }

    pub struct CallPath {
        pub steps: Vec<PathStep>,
    }

    pub struct PathStep {
        pub target: StoryTarget,
        /// Line of the call to this step in the step before it (0 for the first).
        pub call_line: u32,
        /// `inferred` when the call goes through an interface or a trait.
        pub confidence: Confidence,
        /// Functions outside tests that call this one, counted over its first 100 calls.
        #[serde(default)]
        pub callers: u32,
    }

    /// Where a search without a result stopped, from both ends.
    pub struct Trail {
        /// Functions reached by following calls from the start, and the longest chain of calls.
        pub forward: u32,
        pub forward_calls: u32,
        /// Functions that reach the target. 0 when the target is too large to search from.
        pub backward: u32,
        /// Reached functions where the trail can go on unseen, the likeliest first.
        pub stops: Vec<TrailStop>,
        /// Functions that reach the target and that nothing known calls.
        pub roots: Vec<StoryTarget>,
    }

    pub struct TrailStop {
        pub target: StoryTarget,
        /// Calls from the start to here.
        pub calls: u32,
        /// Its calls whose target the index does not know.
        pub unknown: Vec<TrailCall>,
        /// A function that reaches the target and that this one names without a call the index
        /// can follow.
        pub lead: Option<TrailLead>,
    }

    pub struct TrailCall {
        pub label: String,
        pub line: u32,
    }

    pub struct TrailLead {
        pub target: StoryTarget,
        /// Where the stop names it.
        pub line: u32,
    }

    // ---------- change story ----------

    /// Returned by `change_story`: a comparison cut into chapters, in reading order.
    pub struct ChangeStory {
        pub chapters: Vec<Chapter>,
    }

    pub struct Chapter {
        pub id: String,
        /// Built from the main changed symbol: `Terminals.open and 6 more`.
        pub title: String,
        pub kind: ChapterKind,
        /// Why these files are together and why here: `Uses chapter 1`.
        pub why: String,
        /// Paths in reading order: what others depend on first, tests last.
        pub files: Vec<String>,
        pub additions: u32,
        pub deletions: u32,
        /// Changed symbols, the most connected first.
        pub symbols: Vec<ChapterSymbol>,
        /// Calls and imports between the symbols of this chapter.
        pub links: Vec<ChapterLink>,
        /// Earlier chapters this one uses.
        pub uses: Vec<String>,
    }

    pub struct ChapterSymbol {
        /// `path#name`.
        pub id: String,
        pub name: String,
        pub path: String,
        pub kind: SymbolKind,
        pub change: ChangeKind,
        pub signature_changed: bool,
        pub line: u32,
        /// Callers in files the change does not touch.
        pub outside_callers: u32,
        pub test: bool,
    }

    pub struct ChapterLink {
        pub from: String,
        pub to: String,
        /// The call is new in this change.
        pub added: bool,
    }

    // ---------- saved diagrams ----------

    /// A diagram the user made. The drawing is not stored: only where it starts and what the user
    /// chose, so it is drawn again from the code as it is now.
    pub struct Diagram {
        pub id: String,
        pub title: String,
        pub kind: DiagramKind,
        pub path: String,
        pub unit: String,
        /// The UI's choices (depth, grouping, folded and hidden parts, names, notes) as JSON.
        pub state: String,
        /// Unix seconds.
        #[cfg_attr(feature = "ts", ts(type = "number"))]
        pub updated_at: u64,
    }
}

/// One step of a story. Blocks keep the control flow around the calls.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
#[cfg_attr(feature = "ts", ts(export))]
#[serde(tag = "t", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum StoryItem {
    Call {
        /// Position in the story (`0.2.1`): stable while the code is the same.
        id: String,
        label: String,
        line: u32,
        awaited: bool,
        resolution: StoryResolution,
        confidence: Confidence,
        /// The function called, when it is in the repo.
        target: Option<StoryTarget>,
        /// Package, for external calls; the receiver's type for unknown ones, when known.
        external: Option<String>,
        /// Set when this is not a direct call: `command` when the callee is reached by its
        /// name across a process boundary (a Tauri command). Draw it as less certain than a
        /// call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        via: Option<StoryVia>,
        /// What happens inside the callee.
        children: Vec<StoryItem>,
        /// The callee has calls that are not in `children` (depth or size limit).
        more: bool,
        /// The callee is already open above this call.
        recursive: bool,
        /// How much the call matters among the calls of its function, 0 to 100: what the
        /// callee reaches, how many others call it, whether the call leaves the folder, and
        /// whether the caller waits for it, returns it or ends with it. The views show the
        /// highest and fold the rest.
        #[serde(default)]
        importance: u8,
    },
    Block {
        kind: crate::BlockKind,
        kw: String,
        label: String,
        line: u32,
        children: Vec<StoryItem>,
    },
    Exit {
        kind: crate::ExitKind,
        label: String,
        line: u32,
    },
}

macro_rules! ipc_enum {
    ($($item:item)*) => {
        $(
            #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
            #[cfg_attr(feature = "ts", derive(TS))]
            #[cfg_attr(feature = "ts", ts(export))]
            #[serde(rename_all = "lowercase")]
            $item
        )*
    };
}

ipc_enum! {
    pub enum IndexPhase { Walk, Parse, Resolve, Graph, Done }
    pub enum FileStatus { Indexed, Pending, Failed, Skipped }
    pub enum NoteKind { Info, Warn }
    pub enum ModuleSource { Cluster, Ai, User }
    pub enum SearchKind { File, Symbol }
    pub enum SidecarState { Off, Starting, Ready, Failed }
    pub enum AiScope { File, Module, Repo, Architecture }
    pub enum SymbolOrigin { Local, Imported, External, Builtin }
    pub enum ChangeKind { Added, Modified, Deleted, Renamed }
    pub enum ReviewKind { Risk, Check, Info }
    pub enum AiTask { Summaries, Modules, Architecture, Review }
    pub enum AiRequestState { Running, Done, Failed }
    pub enum ScopeKind { Folder, File, Group }
    pub enum EntryKind { Main, Command, Handler, Export, Used }
    pub enum StoryResolution { Repo, External, Unknown }
    pub enum StoryVia { Command }
    pub enum ChapterKind { Core, Support, Tests, Config, Docs }
    pub enum DiagramKind { Sequence, Dataflow, Architecture }
    pub enum UseKind { Call, Import, Type }
    pub enum DepKind { Repo, Package, Unresolved }
}

#[cfg(all(test, feature = "ts"))]
mod tests {
    // ts-rs exports bindings for every `#[ts(export)]` type when tests run.
    #[test]
    fn export_bindings_marker() {}
}
