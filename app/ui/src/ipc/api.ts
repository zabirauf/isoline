// Typed wrappers for every IPC command and event in CONTRACTS.md section 4.
// Inside Tauri (window.__TAURI_INTERNALS__ present) calls go to the Rust backend through
// `invoke`/`listen`; in a plain browser they go to the mock backend in ./mock, which serves the
// prototype's data. The mock is loaded with a dynamic import so it never ships in the hot path.
import type { AiEstimate } from "./bindings/AiEstimate";
import type { AiProgress } from "./bindings/AiProgress";
import type { AiRunHandle } from "./bindings/AiRunHandle";
import type { AiScope } from "./bindings/AiScope";
import type { AiStatus } from "./bindings/AiStatus";
import type { Architecture } from "./bindings/Architecture";
import type { FileView } from "./bindings/FileView";
import type { FlowUnit } from "./bindings/FlowUnit";
import type { Impact } from "./bindings/Impact";
import type { IndexProgress } from "./bindings/IndexProgress";
import type { JobsState } from "./bindings/JobsState";
import type { ModuleInfo } from "./bindings/ModuleInfo";
import type { ModuleMap } from "./bindings/ModuleMap";
import type { RepoSummary } from "./bindings/RepoSummary";
import type { SearchHit } from "./bindings/SearchHit";
import type { SourceSlice } from "./bindings/SourceSlice";
import type { TreeNode } from "./bindings/TreeNode";
import type { Comparison } from "./bindings/Comparison";
import type { FileDiffText } from "./bindings/FileDiffText";
import type { ChangeReview } from "./bindings/ChangeReview";
import type { TreePacked } from "./bindings/TreePacked";
import { unpackTree } from "../lib/packedTree";
import type { ReviewState } from "./bindings/ReviewState";
import type { GitRefs } from "./bindings/GitRefs";
import type { GitStatus } from "./bindings/GitStatus";
import type { PrState } from "./bindings/PrState";
import type { PullRequests } from "./bindings/PullRequests";
import type { AiConfig } from "./bindings/AiConfig";
import type { AiConfigUpdate } from "./bindings/AiConfigUpdate";
import type { AiRequestRow } from "./bindings/AiRequestRow";
import type { AiCoverage } from "./bindings/AiCoverage";
import type { AiFileTexts } from "./bindings/AiFileTexts";
import type { AiJobDone } from "./bindings/AiJobDone";
import type { AiRequestDetail } from "./bindings/AiRequestDetail";
import type { ScopeView } from "./bindings/ScopeView";
import type { LinkEvidence } from "./bindings/LinkEvidence";
import type { EntryPoint } from "./bindings/EntryPoint";
import type { Story } from "./bindings/Story";
import type { PathSearch } from "./bindings/PathSearch";
import type { ChangeStory } from "./bindings/ChangeStory";
import type { Diagram } from "./bindings/Diagram";
import { traceCall } from "../lib/devlog";

/** Payloads of the events the backend emits. */
export interface BackendEvents {
  index_progress: IndexProgress;
  index_done: RepoSummary;
  ai_progress: AiProgress;
  /** An AI run ended, after all of its passes. `error` says why it stopped or failed. */
  ai_job_done: AiJobDone;
  summary_ready: { path: string };
  job_progress: JobsState;
  /** Repo-relative paths whose facts changed after a save (watcher). */
  files_changed: string[];
  /** The file set changed: right after the first walk lists the files, and on adds and removes. */
  tree_changed: null;
  /** HEAD or the branch changed (switch, fetch, or outside the app). */
  git_changed: GitStatus;
  /** A device-flow sign-in finished: signed in, or stopped (the status says why). */
  ai_status: AiStatus;
  /** A terminal's shell exited (or was stopped by closing its tab). */
  term_exit: { id: number; code: number | null };
}

/**
 * A frame from the native terminal engine (libghostty-vt in the backend): the rows that
 * changed since the last frame. See `crates/iso-term/src/engine.rs`.
 */
export interface TermFrame {
  seq: number;
  full: boolean;
  cols: number;
  rows_n: number;
  /** Rows: `y`, runs `[column, text, style, width]`, selected columns. */
  rows: { y: number; r: [number, string, number, number][]; sel: [number, number] | null }[];
  /** `[fg, bg, flags]`: colors 0xRRGGBB or -1 for the default. */
  styles: [number, number, number][];
  cursor: { x: number; y: number; style: "block" | "bar" | "underline" | "hollow"; blink: boolean; wide: boolean } | null;
  /** Default foreground, background and cursor, on full frames. */
  colors: [number, number, number] | null;
  /** History: total rows, first visible row, visible rows. */
  scroll: [number, number, number];
  title: string | null;
  pwd: string | null;
  bell: boolean;
  clipboard: string | null;
  /** A program tracks the mouse. */
  mouse: boolean;
}

/** Input for a native terminal; positions are in cells. See `engine::Input`. */
export type TermInput =
  | { t: "key"; code: string; key: string; mods: number; repeat: boolean }
  | { t: "text"; text: string }
  | { t: "paste"; text: string }
  | { t: "mouse"; action: "press" | "release" | "move"; button: number | null; x: number; y: number; mods: number }
  | { t: "wheel"; x: number; y: number; lines: number; mods: number }
  | { t: "select"; phase: "press" | "drag" | "release"; x: number; y: number; ms: number }
  | { t: "selectAll" }
  | { t: "clearSelection" }
  | { t: "scroll"; lines?: number; to?: "top" | "bottom"; row?: number }
  | { t: "clear" }
  | { t: "resize"; cols: number; rows: number; cellW: number; cellH: number }
  | { t: "theme"; foreground: string; background: string; cursor: string; palette: string[] }
  | { t: "focus"; on: boolean }
  | { t: "refresh" }
  | { t: "ack"; seq: number };

export interface TermOpen {
  cwd: string | null;
  cols: number;
  rows: number;
  /** Cell size in device pixels (native engine). */
  cellW?: number;
  cellH?: number;
  theme?: Extract<TermInput, { t: "theme" }>;
}

/** Output of a terminal: frames (native engine) or raw bytes (ghostty-web path). */
export type TermData = TermFrame | Uint8Array;

/** A shell started by `termOpen`. */
export interface TermInfo {
  id: number;
  /** Program name, such as "zsh" or "pwsh". */
  shell: string;
  cwd: string;
}
export type EventName = keyof BackendEvents;
/** Every event name, for listeners that take them all (the developer panel). */
export const EVENT_NAMES: EventName[] = ["index_progress", "index_done", "ai_progress", "ai_job_done", "summary_ready", "job_progress", "files_changed", "tree_changed", "git_changed", "ai_status", "term_exit"];
export type Unlisten = () => void;
export interface LaunchArgs {
  repo: string | null;
  open: string | null;
}

function urlLaunchArgs(): LaunchArgs {
  const q = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  return { repo: q.get("repo"), open: q.get("open") };
}

export interface Backend {
  readonly kind: "tauri" | "mock" | "http";
  openRepo(path: string): Promise<RepoSummary>;
  getTree(): Promise<TreeNode>;
  getFileView(path: string): Promise<FileView>;
  getFlow(path: string, unit: string): Promise<FlowUnit>;
  getSource(path: string, start?: number, end?: number): Promise<SourceSlice>;
  getImpact(symbol: string, transitive: boolean): Promise<Impact>;
  getModuleMap(): Promise<ModuleMap>;
  /** The last architecture overview, or null. Never calls a model. */
  getArchitecture(): Promise<Architecture | null>;
  /** `show`: parts of the folder to draw as boxes though the map would only name them. */
  getScope(path: string, show?: string[]): Promise<ScopeView>;
  getScopeLink(path: string, from: string, to: string): Promise<LinkEvidence[]>;
  getEntryPoints(path: string, limit?: number): Promise<EntryPoint[]>;
  getStory(path: string, unit: string, depth?: number): Promise<Story>;
  findPaths(from: string, to: string, limit?: number): Promise<PathSearch>;
  changeStory(comparison: Comparison): Promise<ChangeStory>;
  diagrams(): Promise<Diagram[]>;
  saveDiagram(diagram: Diagram): Promise<Diagram[]>;
  deleteDiagram(id: string): Promise<Diagram[]>;
  search(query: string, limit?: number): Promise<SearchHit[]>;
  aiStatus(): Promise<AiStatus>;
  aiSignIn(): Promise<AiStatus>;
  aiSignInCancel(): Promise<AiStatus>;
  aiSignOut(): Promise<AiStatus>;
  aiEstimate(scope: AiScope, path?: string): Promise<AiEstimate>;
  aiRun(scope: AiScope, path: string | undefined, budgetUsd: number): Promise<AiRunHandle>;
  aiEnable(enabled: boolean): Promise<AiStatus>;
  /** What a model has written about these files. Reads what is stored; calls no model. */
  aiTexts(paths: string[]): Promise<AiFileTexts[]>;
  /** How much of the repo has stored text. Calls no model. */
  aiCoverage(): Promise<AiCoverage>;
  getJobs(): Promise<JobsState>;
  renameModule(id: string, name?: string, color?: string): Promise<ModuleInfo>;
  recentRepos(): Promise<string[]>;
  /** Repo and file to open at launch: command-line arguments in Tauri, `?repo=`/`?open=` elsewhere. */
  launchArgs(): Promise<LaunchArgs>;
  gitStatus(): Promise<GitStatus>;
  gitRefs(): Promise<GitRefs>;
  /** Switch to a branch; `origin/foo` makes or reuses a local tracking branch `foo`. */
  gitSwitch(name: string, create: boolean): Promise<GitStatus>;
  gitFetch(): Promise<GitStatus>;
  gitPrs(query: string, state: PrState | "all"): Promise<PullRequests>;
  /** `head` may be "worktree"; with `pr`, base and head are ignored. */
  compare(base: string, head: string, threeDot: boolean, pr?: number): Promise<Comparison>;
  compareFile(base: string, head: string, path: string, oldPath?: string): Promise<FileDiffText>;
  /** The cached AI review of a comparison, else its cost. Never calls a model. */
  aiReview(comparison: Comparison): Promise<ReviewState>;
  /** Writes the AI review of a comparison within the budget. */
  aiReviewRun(comparison: Comparison, budgetUsd: number): Promise<ChangeReview>;
  /** Each AI task's model and prompt, and the models to choose from (Settings). */
  aiConfig(): Promise<AiConfig>;
  /** Saves models and prompts for every repo. */
  aiSetConfig(update: AiConfigUpdate): Promise<AiConfig>;
  /** Model requests of this session, newest first (developer panel). */
  aiRequests(): Promise<AiRequestRow[]>;
  aiRequest(id: number): Promise<AiRequestDetail | null>;
  aiRequestsClear(): Promise<void>;
  /** True when the backend parses terminal output natively and sends frames. */
  termNative(): Promise<boolean>;
  /** Starts a shell in `cwd` (the home folder when null); its output goes to `onData`. */
  termOpen(o: TermOpen, onData: (d: TermData) => void): Promise<TermInfo>;
  termInput(id: number, input: TermInput): Promise<void>;
  /** The selection as text (native engine). */
  termCopy(id: number): Promise<string | null>;
  termWrite(id: number, data: string): Promise<void>;
  termResize(id: number, cols: number, rows: number): Promise<void>;
  termClose(id: number): Promise<void>;
  /** Folder picker: the dialog plugin in Tauri, a fixed answer in the mock. */
  pickFolder(): Promise<string | null>;
  listen<E extends EventName>(event: E, cb: (payload: BackendEvents[E]) => void): Promise<Unlisten>;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function createTauriBackend(): Promise<Backend> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  // Tauri maps camelCase argument names to the Rust command's snake_case parameters.
  const call = <T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);
  return {
    kind: "tauri",
    openRepo: (path) => call("open_repo", { path }),
    getTree: async () => unpackTree(await call<TreePacked>("get_tree_packed")),
    getFileView: (path) => call("get_file_view", { path }),
    getFlow: (path, unit) => call("get_flow", { path, unit }),
    getSource: (path, start, end) => call("get_source", { path, start: start ?? null, end: end ?? null }),
    getImpact: (symbol, transitive) => call("get_impact", { symbol, transitive }),
    getModuleMap: () => call("get_module_map"),
    getArchitecture: () => call("get_architecture"),
    getScope: (path, show) => call("get_scope", { path, show: show?.length ? show : null }),
    getScopeLink: (path, from, to) => call("get_scope_link", { path, from, to }),
    getEntryPoints: (path, limit) => call("get_entry_points", { path, limit: limit ?? null }),
    getStory: (path, unit, depth) => call("get_story", { path, unit, depth: depth ?? null }),
    findPaths: (from, to, limit) => call("find_paths", { from, to, limit: limit ?? null }),
    changeStory: (comparison) => call("change_story", { comparison }),
    diagrams: () => call("diagrams"),
    saveDiagram: (diagram) => call("diagram_save", { diagram }),
    deleteDiagram: (id) => call("diagram_delete", { id }),
    search: (query, limit) => call("search", { query, limit: limit ?? null }),
    aiStatus: () => call("ai_status"),
    aiSignIn: () => call("ai_sign_in"),
    aiSignInCancel: () => call("ai_sign_in_cancel"),
    aiSignOut: () => call("ai_sign_out"),
    aiEstimate: (scope, path) => call("ai_estimate", { scope, path: path ?? null }),
    aiRun: (scope, path, budgetUsd) => call("ai_run", { scope, path: path ?? null, budgetUsd }),
    aiEnable: (enabled) => call("ai_enable", { enabled }),
    aiTexts: (paths) => call("ai_texts", { paths }),
    aiCoverage: () => call("ai_coverage"),
    getJobs: () => call("get_jobs"),
    renameModule: (id, name, color) => call("rename_module", { id, name: name ?? null, color: color ?? null }),
    recentRepos: () => call("recent_repos"),
    gitStatus: () => call("git_status"),
    gitRefs: () => call("git_refs"),
    gitSwitch: (name, create) => call("git_switch", { name, create }),
    gitFetch: () => call("git_fetch"),
    gitPrs: (query, prState) => call("git_prs", { query, prState }),
    compare: (base, head, threeDot, pr) => call("compare", { base, head, threeDot, pr: pr ?? null }),
    compareFile: (base, head, path, oldPath) => call("compare_file", { base, head, path, oldPath: oldPath ?? null }),
    aiReview: (comparison) => call("ai_review", { comparison }),
    aiReviewRun: (comparison, budgetUsd) => call("ai_review_run", { comparison, budgetUsd }),
    aiConfig: () => call("ai_config"),
    aiSetConfig: (update) => call("ai_set_config", { update }),
    aiRequests: () => call("ai_requests"),
    aiRequest: (id) => call("ai_request", { id }),
    aiRequestsClear: () => call("ai_requests_clear"),
    termNative: () => call("term_native"),
    termOpen: async (o, onData) => {
      const { Channel } = await import("@tauri-apps/api/core");
      const ch = new Channel<ArrayBuffer | number[] | string | TermFrame>();
      ch.onmessage = (m) => {
        // Frames are JSON (objects; a large one may come as its text); output is bytes.
        if (typeof m === "string") onData(m.startsWith('{"seq"') ? (JSON.parse(m) as TermFrame) : new TextEncoder().encode(m));
        else onData(m instanceof ArrayBuffer ? new Uint8Array(m) : Array.isArray(m) ? Uint8Array.from(m) : m);
      };
      return call("term_open", { cwd: o.cwd, cols: o.cols, rows: o.rows, cellW: o.cellW ?? null, cellH: o.cellH ?? null, theme: o.theme ?? null, onData: ch });
    },
    termInput: (id, input) => call("term_input", { id, input }),
    termCopy: (id) => call("term_copy", { id }),
    termWrite: (id, data) => call("term_write", { id, data }),
    termResize: (id, cols, rows) => call("term_resize", { id, cols, rows }),
    termClose: (id) => call("term_close", { id }),
    launchArgs: () => call("launch_args"),
    pickFolder: async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "Open repo" });
      return typeof picked === "string" ? picked : null;
    },
    listen: async (event, cb) => listen(event, (e) => cb(e.payload as BackendEvents[typeof event])),
  };
}

/**
 * Development and test bridge: the same commands over HTTP to `iso-cli serve`, which binds to
 * 127.0.0.1 only and serves this UI from the same origin. Selected with `?backend=http`. Lets a
 * plain browser (and Playwright) drive the real engine; the desktop app never uses it.
 */
function createHttpBackend(): Backend {
  const call = async <T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> => {
    const res = await fetch(`./invoke/${cmd}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    const body = await res.json();
    if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `${cmd} failed`);
    return body as T;
  };
  let source: EventSource | null = null;
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  const ensureSource = () => {
    if (source) return;
    source = new EventSource("./events");
    source.onmessage = (m) => {
      const { event, payload } = JSON.parse(m.data) as { event: string; payload: unknown };
      handlers.get(event)?.forEach((h) => h(payload));
    };
  };
  return {
    kind: "http",
    openRepo: (path) => call("open_repo", { path }),
    getTree: async () => unpackTree(await call<TreePacked>("get_tree_packed")),
    getFileView: (path) => call("get_file_view", { path }),
    getFlow: (path, unit) => call("get_flow", { path, unit }),
    getSource: (path, start, end) => call("get_source", { path, start: start ?? null, end: end ?? null }),
    getArchitecture: () => call("get_architecture"),
    getScope: (path, show) => call("get_scope", { path, show: show?.length ? show : null }),
    getScopeLink: (path, from, to) => call("get_scope_link", { path, from, to }),
    getEntryPoints: (path, limit) => call("get_entry_points", { path, limit: limit ?? null }),
    getStory: (path, unit, depth) => call("get_story", { path, unit, depth: depth ?? null }),
    findPaths: (from, to, limit) => call("find_paths", { from, to, limit: limit ?? null }),
    changeStory: (comparison) => call("change_story", { comparison }),
    diagrams: () => call("diagrams"),
    saveDiagram: (diagram) => call("diagram_save", { diagram }),
    deleteDiagram: (id) => call("diagram_delete", { id }),
    getImpact: (symbol, transitive) => call("get_impact", { symbol, transitive }),
    getModuleMap: () => call("get_module_map"),
    search: (query, limit) => call("search", { query, limit: limit ?? null }),
    aiStatus: () => call("ai_status"),
    aiSignIn: () => call("ai_sign_in"),
    aiSignInCancel: () => call("ai_sign_in_cancel"),
    aiSignOut: () => call("ai_sign_out"),
    aiEstimate: (scope, path) => call("ai_estimate", { scope, path: path ?? null }),
    aiRun: (scope, path, budgetUsd) => call("ai_run", { scope, path: path ?? null, budgetUsd }),
    aiEnable: (enabled) => call("ai_enable", { enabled }),
    aiTexts: (paths) => call("ai_texts", { paths }),
    aiCoverage: () => call("ai_coverage"),
    getJobs: () => call("get_jobs"),
    renameModule: (id, name, color) => call("rename_module", { id, name: name ?? null, color: color ?? null }),
    recentRepos: () => call("recent_repos"),
    gitStatus: () => call("git_status"),
    gitRefs: () => call("git_refs"),
    gitSwitch: (name, create) => call("git_switch", { name, create }),
    gitFetch: () => call("git_fetch"),
    gitPrs: (query, prState) => call("git_prs", { query, prState }),
    compare: (base, head, threeDot, pr) => call("compare", { base, head, threeDot, pr: pr ?? null }),
    compareFile: (base, head, path, oldPath) => call("compare_file", { base, head, path, oldPath: oldPath ?? null }),
    aiReview: (comparison) => call("ai_review", { comparison }),
    aiReviewRun: (comparison, budgetUsd) => call("ai_review_run", { comparison, budgetUsd }),
    aiConfig: () => call("ai_config"),
    aiSetConfig: (update) => call("ai_set_config", { update }),
    aiRequests: () => call("ai_requests"),
    aiRequest: (id) => call("ai_request", { id }),
    aiRequestsClear: () => call("ai_requests_clear"),
    termNative: () => call("term_native"),
    termOpen: async (o, onData) => {
      // Output comes on the event stream, tagged with the terminal's id (`--terminal` only).
      ensureSource();
      let id: number | null = null;
      const early: { id: number; d: TermData }[] = [];
      const take = (tid: number, d: TermData) => (id === null ? early.push({ id: tid, d }) : tid === id && onData(d));
      const hf = (p: unknown) => {
        const x = p as { id: number; frame: TermFrame };
        take(x.id, x.frame);
      };
      const hb = (p: unknown) => {
        const x = p as { id: number; data: string };
        take(x.id, new TextEncoder().encode(x.data));
      };
      for (const [e, h] of [["term_frame", hf], ["term_bytes", hb]] as const) {
        const set = handlers.get(e) ?? new Set();
        set.add(h);
        handlers.set(e, set);
      }
      const info = await call<TermInfo>("term_open", { ...o });
      id = info.id;
      for (const x of early.splice(0)) if (x.id === id) onData(x.d);
      return info;
    },
    termInput: (id, input) => call("term_input", { id, input }),
    termCopy: (id) => call("term_copy", { id }),
    termWrite: async () => {},
    termResize: async () => {},
    termClose: async () => {},
    launchArgs: async () => urlLaunchArgs(),
    pickFolder: async () => window.prompt("Repo folder") || null,
    listen: async (event, cb) => {
      ensureSource();
      const set = handlers.get(event) ?? new Set();
      const h = cb as (p: unknown) => void;
      set.add(h);
      handlers.set(event, set);
      return () => set.delete(h);
    },
  };
}

function wantsHttp(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("backend") === "http";
}

let backendPromise: Promise<Backend> | null = null;

/**
 * Opens a GitHub page in the default browser. The desktop app's webview does not follow
 * target="_blank" links, so it goes through the `open_url` command (github.com only).
 */
export async function openExternal(url: string): Promise<void> {
  const b = await backend();
  if (b.kind === "tauri") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_url", { url });
  } else {
    window.open(url, "_blank", "noopener");
  }
}

export function backend(): Promise<Backend> {
  if (!backendPromise)
    backendPromise = isTauri()
      ? createTauriBackend()
      : wantsHttp()
        ? Promise.resolve(createHttpBackend())
        : import("./mock").then((m) => m.createMockBackend());
  return backendPromise;
}

/** Same commands as `Backend`, resolving the backend on first use. */
export const api = {
  openRepo: async (path: string) => (await backend()).openRepo(path),
  getTree: async () => (await backend()).getTree(),
  getFileView: async (path: string) => (await backend()).getFileView(path),
  getFlow: async (path: string, unit: string) => (await backend()).getFlow(path, unit),
  getSource: async (path: string, start?: number, end?: number) => (await backend()).getSource(path, start, end),
  getImpact: async (symbol: string, transitive: boolean) => (await backend()).getImpact(symbol, transitive),
  getModuleMap: async () => (await backend()).getModuleMap(),
  getArchitecture: async () => (await backend()).getArchitecture(),
  getScope: async (path: string, show?: string[]) => (await backend()).getScope(path, show),
  getScopeLink: async (path: string, from: string, to: string) => (await backend()).getScopeLink(path, from, to),
  getEntryPoints: async (path: string, limit?: number) => (await backend()).getEntryPoints(path, limit),
  getStory: async (path: string, unit: string, depth?: number) => (await backend()).getStory(path, unit, depth),
  findPaths: async (from: string, to: string, limit?: number) => (await backend()).findPaths(from, to, limit),
  changeStory: async (comparison: Comparison) => (await backend()).changeStory(comparison),
  diagrams: async () => (await backend()).diagrams(),
  saveDiagram: async (diagram: Diagram) => (await backend()).saveDiagram(diagram),
  deleteDiagram: async (id: string) => (await backend()).deleteDiagram(id),
  search: async (query: string, limit?: number) => (await backend()).search(query, limit),
  aiStatus: async () => (await backend()).aiStatus(),
  aiSignIn: async () => (await backend()).aiSignIn(),
  aiSignInCancel: async () => (await backend()).aiSignInCancel(),
  aiSignOut: async () => (await backend()).aiSignOut(),
  aiEstimate: async (scope: AiScope, path?: string) => (await backend()).aiEstimate(scope, path),
  aiRun: async (scope: AiScope, path: string | undefined, budgetUsd: number) => (await backend()).aiRun(scope, path, budgetUsd),
  aiEnable: async (enabled: boolean) => (await backend()).aiEnable(enabled),
  aiTexts: async (paths: string[]) => (await backend()).aiTexts(paths),
  aiCoverage: async () => (await backend()).aiCoverage(),
  getJobs: async () => (await backend()).getJobs(),
  renameModule: async (id: string, name?: string, color?: string) => (await backend()).renameModule(id, name, color),
  recentRepos: async () => (await backend()).recentRepos(),
  pickFolder: async () => (await backend()).pickFolder(),
  gitStatus: async () => (await backend()).gitStatus(),
  gitRefs: async () => (await backend()).gitRefs(),
  gitSwitch: async (name: string, create: boolean) => (await backend()).gitSwitch(name, create),
  gitFetch: async () => (await backend()).gitFetch(),
  gitPrs: async (query: string, state: PrState | "all") => (await backend()).gitPrs(query, state),
  compare: async (base: string, head: string, threeDot: boolean, pr?: number) => (await backend()).compare(base, head, threeDot, pr),
  compareFile: async (base: string, head: string, path: string, oldPath?: string) => (await backend()).compareFile(base, head, path, oldPath),
  aiReview: async (comparison: Comparison) => (await backend()).aiReview(comparison),
  aiReviewRun: async (comparison: Comparison, budgetUsd: number) => (await backend()).aiReviewRun(comparison, budgetUsd),
  aiConfig: async () => (await backend()).aiConfig(),
  aiSetConfig: async (update: AiConfigUpdate) => (await backend()).aiSetConfig(update),
  aiRequests: async () => (await backend()).aiRequests(),
  aiRequest: async (id: number) => (await backend()).aiRequest(id),
  aiRequestsClear: async () => (await backend()).aiRequestsClear(),
  termNative: async () => (await backend()).termNative(),
  termOpen: async (o: TermOpen, onData: (d: TermData) => void) => (await backend()).termOpen(o, onData),
  termInput: async (id: number, input: TermInput) => (await backend()).termInput(id, input),
  termCopy: async (id: number) => (await backend()).termCopy(id),
  termWrite: async (id: number, data: string) => (await backend()).termWrite(id, data),
  termResize: async (id: number, cols: number, rows: number) => (await backend()).termResize(id, cols, rows),
  termClose: async (id: number) => (await backend()).termClose(id),
  launchArgs: async () => (await backend()).launchArgs(),
  listen: async <E extends EventName>(event: E, cb: (payload: BackendEvents[E]) => void) => (await backend()).listen(event, cb),
};

// Every call is timed for the developer panel, except its own polling and `listen`.
// Keystrokes and resizes in the terminal are too many to be useful there.
const UNTRACED = new Set(["listen", "aiRequests", "aiRequest", "termWrite", "termResize", "termInput"]);
for (const k of Object.keys(api) as (keyof typeof api)[]) {
  if (UNTRACED.has(k)) continue;
  const f = api[k] as (...a: unknown[]) => Promise<unknown>;
  (api as Record<string, unknown>)[k] = (...a: unknown[]) => traceCall(k, a, () => f(...a));
}

// ---------- caches for data that does not change while a file's content hash is the same ----------
const sourceCache = new Map<string, Promise<SourceSlice>>();

/** get_source, memoized per path and range until `invalidate(path)`. */
export function cachedSource(path: string, start?: number, end?: number): Promise<SourceSlice> {
  const k = `${path}\u0000${start ?? ""}\u0000${end ?? ""}`;
  let p = sourceCache.get(k);
  if (!p) {
    p = api.getSource(path, start, end);
    p.catch(() => sourceCache.delete(k));
    sourceCache.set(k, p);
  }
  return p;
}

export function invalidate(path?: string) {
  for (const k of [...sourceCache.keys()]) if (!path || k.startsWith(path + "\u0000")) sourceCache.delete(k);
}
