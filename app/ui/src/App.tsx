// App shell: the bar, the trail, the file tree and the page. Holds the repo-level state, listens
// to the backend's events, and keeps the history: every page change goes through `go`, which
// asks the page being left how it looks, so that Back shows it that way again.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AiCoverage } from "./ipc/bindings/AiCoverage";
import type { AiScope } from "./ipc/bindings/AiScope";
import type { AiStatus } from "./ipc/bindings/AiStatus";
import type { Architecture } from "./ipc/bindings/Architecture";
import type { Diagram } from "./ipc/bindings/Diagram";
import type { FileView } from "./ipc/bindings/FileView";
import type { GitStatus } from "./ipc/bindings/GitStatus";
import type { IndexProgress } from "./ipc/bindings/IndexProgress";
import type { ModuleMap } from "./ipc/bindings/ModuleMap";
import type { RepoSummary } from "./ipc/bindings/RepoSummary";
import type { TreeNode } from "./ipc/bindings/TreeNode";
import { api, backend, invalidate, EVENT_NAMES } from "./ipc/api";
import { useAiRuns } from "./lib/aiRuns";
import { forgetAiTexts } from "./lib/aiTexts";
import { recordEvent } from "./lib/devlog";
import { areaOf, current, describe, refine, samePlace, startHistory, trail, travel, visit, type History, type Place } from "./lib/history";
import type { Slot } from "./lib/kept";
import { getPrefs, setPrefs, subscribePrefs } from "./lib/prefs";
import { applyThemeChoice, loadThemeChoice, type ThemeChoice } from "./lib/theme";
import { AiPanel, type AiAsk } from "./components/AiPanel";
import { BranchMenu } from "./components/BranchMenu";
import { DevPanel } from "./components/DevPanel";
import { Icon } from "./components/Icon";
import { PeekProvider, usePeek } from "./components/Peek";
import { RepoOverview } from "./components/RepoOverview";
import { SearchBox, type Recent } from "./components/SearchBox";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { StartScreen } from "./components/StartScreen";
import { TerminalPanel } from "./components/TerminalPanel";
import { HelpMenu, Indexing, MoreMenu, Places, RepoMenu } from "./shell/Bar";
import { Guide } from "./shell/Guide";
import { Keys } from "./shell/Keys";
import { Trail } from "./shell/Trail";
import { MapPage } from "./map/MapPage";
import { Workbench } from "./file/Workbench";
import { PlainFile } from "./file/PlainFile";
import { FlowsPage } from "./story/FlowsPage";
import { StoryPage } from "./story/StoryPage";
import { PathPage } from "./story/PathPage";
import { CompareView, type CompareRequest } from "./compare/CompareView";
import type { PrAsk } from "./compare/Pickers";
import type { PrRef } from "./lib/prs";

const ROOT: Place = { kind: "map", path: "" };
const TYPING = "input, textarea, select, .monaco-editor, [contenteditable='true'], .term-panel";
/** Places offered by the empty search box. */
const RECENT_MAX = 8;

export function App() {
  return (
    <PeekProvider>
      <Shell />
    </PeekProvider>
  );
}

/** Hold ⌘ (Ctrl elsewhere) to underline every go-to-definition target in the pane under the pointer. */
function useCmdHold() {
  useEffect(() => {
    let under: Element | null = null;
    let lit: Element | null = null;
    const isMac = navigator.platform.toLowerCase().includes("mac");
    const clear = () => {
      lit?.classList.remove("cmd-links");
      lit = null;
    };
    const light = () => {
      clear();
      lit = under?.closest(".f-main, .f-side, .iso-peek, .repo-page, .sidebar") ?? null;
      lit?.classList.add("cmd-links");
    };
    const onMove = (e: PointerEvent) => {
      under = e.target as Element;
      if (lit && (e.metaKey || e.ctrlKey)) light();
    };
    const onDown = (e: KeyboardEvent) => {
      if ((isMac && e.key === "Meta") || (!isMac && e.key === "Control")) light();
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") clear();
    };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("keydown", onDown, true);
    document.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", clear);
    return () => {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("keydown", onDown, true);
      document.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", clear);
    };
  }, []);
}

/** Whether a file path is in the tree. */
function treeHas(tree: TreeNode, path: string): boolean {
  let n: TreeNode | undefined = tree;
  for (const part of path.split("/")) {
    n = n.children.find((c) => c.name === part);
    if (!n) return false;
  }
  return !n.isDir;
}

const MAC = navigator.platform.includes("Mac");

function Shell() {
  const [repo, setRepo] = useState<RepoSummary | null>(null);
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [moduleMap, setModuleMap] = useState<ModuleMap | null>(null);
  const [architecture, setArchitecture] = useState<Architecture | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [git, setGit] = useState<GitStatus | null>(null);
  const [mode, setMode] = useState<"tauri" | "mock" | "http" | null>(null);
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>(loadThemeChoice);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [guide, setGuide] = useState(false);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [coverage, setCoverage] = useState<AiCoverage | null>(null);
  const [ask, setAsk] = useState<AiAsk>({ n: 0 });
  const [view, setView] = useState<FileView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [compareReq, setCompareReq] = useState<CompareRequest | null>(null);
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs);
  const peek = usePeek();
  useCmdHold();
  useEffect(() => applyThemeChoice(theme), [theme]);

  // ---------- where the reader is ----------
  const [history, setHistory] = useState<History>(() => startHistory(ROOT));
  const now = useRef(history);
  /** Reads how the page on screen looks, for the history entry it leaves behind. */
  const looks = useRef<(() => unknown) | null>(null);
  const keep = useCallback((get: (() => unknown) | null) => void (looks.current = get), []);
  const commit = useCallback(
    (h: History) => {
      if (h === now.current) return;
      now.current = h;
      setHistory(h);
      peek.close();
    },
    [peek],
  );
  const view0 = () => looks.current?.() ?? null;
  /** Counts the times the place on screen was asked for again: it is shown afresh then. */
  const [nudge, setNudge] = useState(0);
  const go = useCallback(
    (p: Place) => {
      if (samePlace(p, current(now.current).place)) setNudge((n) => n + 1);
      else commit(visit(now.current, p, view0()));
    },
    [commit],
  );
  const jump = useCallback(
    (steps: number) => {
      const h = travel(now.current, steps, view0());
      if (h) commit(h);
    },
    [commit],
  );
  const rename = useCallback((p: Place) => commit(refine(now.current, p)), [commit]);
  const entry = current(history);
  const place = entry.place;
  const slot = useMemo((): Slot => ({ id: entry.id, kept: entry.view, keep }), [entry.id, keep]);

  const openMap = useCallback((path: string) => go({ kind: "map", path }), [go]);
  const openFile = useCallback((path: string, opts?: { line?: number | null; symbol?: string | null }) => go({ kind: "file", path, symbol: opts?.symbol ?? null, line: opts?.line ?? null }), [go]);
  const openFlow = useCallback((path: string, unit: string, diagram?: Diagram) => go({ kind: "flow", path, unit, diagram }), [go]);
  const openConnect = useCallback((from: string, to: string) => go({ kind: "connect", from, to }), [go]);
  const openFlows = useCallback(() => go({ kind: "flows" }), [go]);
  const openAbout = useCallback(() => go({ kind: "about" }), [go]);
  // The bar's Changes goes back to the pull request being read, if there is one.
  const prNow = place.kind === "changes" ? (place.pr ?? null) : undefined;
  const lastPr = useRef<PrRef | null>(null);
  if (prNow !== undefined) lastPr.current = prNow;
  const [prAsk, setPrAsk] = useState<PrAsk | null>(null);
  const openChanges = useCallback(
    (sides?: { base: string | null; head: string | null }) => {
      setCompareReq((r) => (r && !sides ? r : { base: sides?.base ?? null, head: sides?.head ?? null, nonce: (r?.nonce ?? 0) + 1 }));
      go({ kind: "changes", pr: sides ? null : lastPr.current });
    },
    [go],
  );
  const openPr = useCallback(
    (pr: PrRef | null) => {
      setCompareReq((r) => r ?? { base: null, head: null, nonce: 1 });
      go({ kind: "changes", pr });
    },
    [go],
  );
  const findPr = useCallback(
    (q: string) => {
      openChanges();
      setPrAsk((a) => ({ q, nonce: (a?.nonce ?? 0) + 1 }));
    },
    [openChanges],
  );
  /** A step of the trail. A folder that holds one folder shows that one, so a step up can lead
      to the level already on screen: then the next one up is meant. */
  const climb = useCallback(
    async (to: Place) => {
      const at = current(now.current).place;
      if (to.kind !== "map" || at.kind !== "map") return go(to);
      for (let path = to.path; ; path = path.slice(0, Math.max(0, path.lastIndexOf("/")))) {
        const v = await api.getScope(path, []).catch(() => null);
        if (v?.path !== at.path) return openMap(path);
        if (!path) return;
      }
    },
    [go, openMap],
  );
  const up = useCallback(() => {
    const steps = trail(current(now.current).place, "").filter((c) => c.to);
    if (steps.length) void climb(steps[steps.length - 1].to!);
  }, [climb]);

  // ---------- the terminal ----------
  // Bumped to give the terminal the keyboard (Ctrl+` with the panel open but not focused).
  const [termFocus, setTermFocus] = useState(0);
  const hideTerminal = useCallback(() => setPrefs({ termOpen: false }), []);
  const toggleTerminal = useCallback((fromKey: boolean) => {
    const inTerm = !!document.activeElement?.closest(".term-panel");
    if (!getPrefs().termOpen) {
      setPrefs({ termOpen: true });
      setTermFocus((n) => n + 1);
    } else if (fromKey && !inTerm) setTermFocus((n) => n + 1);
    else setPrefs({ termOpen: false });
  }, []);

  // ---------- the repo ----------
  const repoRef = useRef<RepoSummary | null>(null);
  repoRef.current = repo;
  /** The first parse progress after opening a repo also refetches the tree (in case tree_changed was missed). */
  const treeWanted = useRef(false);
  const openPath = () => {
    const p = current(now.current).place;
    return p.kind === "file" ? p.path : null;
  };
  const refreshTree = useCallback(() => {
    void api.getTree().then((t) => {
      setTree(t);
      // A branch switch (or a delete) took the open file away.
      const open = openPath();
      if (open && t.children.length > 0 && !treeHas(t, open)) rename(ROOT);
    });
  }, [rename]);
  const refreshRepoData = useCallback(() => {
    refreshTree();
    void api.getModuleMap().then(setModuleMap);
    void api
      .getArchitecture()
      .then(setArchitecture)
      .catch(() => setArchitecture(null));
  }, [refreshTree]);
  const refreshGit = useCallback(() => {
    if (!repoRef.current) return;
    void api
      .gitStatus()
      .then(setGit)
      .catch(() => setGit(null));
  }, []);
  /** What the AI control says is covered. After the drawing, never before it. */
  const coverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refreshCoverage = useCallback(() => {
    clearTimeout(coverTimer.current);
    coverTimer.current = setTimeout(() => {
      if (!repoRef.current) return;
      api.aiCoverage().then(setCoverage, () => setCoverage(null));
    }, 700);
  }, []);
  const reloadFile = useCallback((path: string) => {
    invalidate(path);
    if (openPath() === path) void api.getFileView(path).then(setView, () => {});
  }, []);

  useEffect(() => {
    let treeTimer: ReturnType<typeof setTimeout> | undefined;
    let gitTimer: ReturnType<typeof setTimeout> | undefined;
    const offs: Promise<() => void>[] = [
      api.listen("index_progress", (p) => {
        // A follow-up run that found nothing to do (the watcher after a branch switch already
        // reindexed the files) keeps the last "Read N files" rather than showing 0.
        setProgress((prev) => (p.phase !== "walk" && p.total === 0 && prev?.phase === "done" && prev.total > 0 ? prev : p));
        if (p.phase === "parse" && treeWanted.current) {
          treeWanted.current = false;
          refreshTree();
        }
      }),
      // The walk listed the files (long before indexing ends), or files came and went.
      api.listen("tree_changed", () => {
        treeWanted.current = false;
        clearTimeout(treeTimer);
        treeTimer = setTimeout(refreshTree, 150);
      }),
      api.listen("git_changed", setGit),
      api.listen("index_done", (r) => {
        setRepo(r);
        refreshRepoData();
        forgetAiTexts();
        refreshCoverage();
        // A file opened mid-index was shown before its imports resolved.
        const open = openPath();
        if (open) reloadFile(open);
        setTimeout(() => setProgress((p) => (p?.phase === "done" ? null : p)), 4000);
      }),
      // Files saved in an editor: refresh the open file when it is among them.
      api.listen("files_changed", (paths) => {
        clearTimeout(gitTimer);
        gitTimer = setTimeout(refreshGit, 800);
        const open = openPath();
        if (open && paths.includes(open)) reloadFile(open);
      }),
      api.listen("ai_status", setAi),
      api.listen("summary_ready", ({ path }) => {
        reloadFile(path);
        forgetAiTexts(path);
        refreshCoverage();
      }),
      // Every event, for the developer panel.
      ...EVENT_NAMES.map((n) => api.listen(n, (p) => recordEvent(n, p))),
    ];
    void backend().then((b) => setMode(b.kind));
    void api.recentRepos().then(setRecent);
    void api.aiStatus().then(setAi);
    return () => {
      clearTimeout(treeTimer);
      clearTimeout(gitTimer);
      offs.forEach((p) => void p.then((off) => off()));
    };
  }, [refreshRepoData, refreshTree, refreshGit, refreshCoverage, reloadFile]);

  // Git status: on focus, and every 10 s while the window is visible.
  useEffect(() => {
    if (!repo) return;
    refreshGit();
    const onFocus = () => refreshGit();
    const t = setInterval(() => document.visibilityState === "visible" && refreshGit(), 10_000);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [repo?.root, refreshGit]);

  /** After a branch switch: new tree, module map and status; the open file reloads or closes. */
  const onSwitched = useCallback(
    (s: GitStatus) => {
      setGit(s);
      refreshRepoData();
      const open = openPath();
      if (!open) return;
      invalidate(open);
      api.getFileView(open).then(setView, () => rename(ROOT));
    },
    [refreshRepoData, rename],
  );

  const openRepo = useCallback(
    async (path: string) => {
      setBusy(true);
      setOpenError(null);
      try {
        treeWanted.current = true;
        setTree(null);
        setGit(null);
        const r = await api.openRepo(path);
        invalidate();
        forgetAiTexts();
        looks.current = null;
        commit(startHistory(ROOT));
        setCompareReq(null);
        setPrAsk(null);
        lastPr.current = null;
        setCoverage(null);
        setView(null);
        setArchitecture(null);
        setModuleMap(null);
        repoRef.current = r;
        setRepo(r);
        refreshRepoData();
        refreshCoverage();
        void api.recentRepos().then(setRecent);
        if (!getPrefs().guideSeen) setGuide(true);
      } catch (e) {
        setOpenError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [refreshRepoData, refreshCoverage, commit],
  );
  const pickRepo = useCallback(async () => {
    const p = await api.pickFolder();
    if (p) await openRepo(p);
  }, [openRepo]);

  // Launch arguments: `isoline <repo> [file]` in the app, `?repo=`/`?open=` in a browser.
  useEffect(() => {
    if (mode === null) return;
    void api.launchArgs().then(async ({ repo, open }) => {
      if (repo === null && open === null) return;
      const root = repo ?? (await api.recentRepos())[0];
      if (root) await openRepo(root);
      if (open) openFile(open);
    });
  }, [mode]);

  // ---------- keys and mouse ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      const typing = !!t?.closest(TYPING);
      const cmd = e.metaKey || e.ctrlKey;
      const run = (f: () => void) => (e.preventDefault(), f());
      if (e.defaultPrevented) return;
      if (e.altKey && !cmd && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        // In text these keys move by a word. A flow's columns move with them too.
        if (!typing && !t?.closest(".sq-head")) run(() => jump(e.key === "ArrowLeft" ? -1 : 1));
        return;
      }
      if (e.altKey) return;
      if (cmd) {
        const key = e.key.toLowerCase();
        if (e.ctrlKey && !e.metaKey && e.code === "Backquote") run(() => toggleTerminal(true));
        else if (e.shiftKey) key === "d" && run(() => setPrefs({ devPanel: !getPrefs().devPanel }));
        else if (key === ",") run(() => setSettingsOpen(true));
        else if (key === "[") run(() => jump(-1));
        else if (key === "]") run(() => jump(1));
        else if (key === "o") run(() => void pickRepo());
        else if (key === "b" && !t?.closest(".term-panel")) run(() => setPrefs({ files: !getPrefs().files }));
        return;
      }
      if (typing || t?.closest("dialog, [role=dialog], [role=menu]") || document.querySelector("dialog[open]")) return;
      if (e.key === "?") run(() => setKeysOpen(true));
      else if (e.key === "Backspace" && repoRef.current) run(up);
    };
    // The side buttons of a mouse.
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      jump(e.button === 3 ? -1 : 1);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mouseup", onMouse);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mouseup", onMouse);
    };
  }, [jump, up, pickRepo, toggleTerminal]);

  // ---------- the file on screen ----------
  const filePath = place.kind === "file" ? place.path : null;
  useEffect(() => {
    if (!filePath) return;
    let alive = true;
    setViewError(null);
    api
      .getFileView(filePath)
      .then((v) => alive && setView(v))
      .catch((e: unknown) => alive && setViewError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [filePath]);
  const showView = view && view.path === filePath ? view : null;

  // ---------- AI ----------
  const aiRuns = useAiRuns({ status: ai, view: showView, repoRoot: repo?.root ?? null, auto: prefs.aiAuto });
  const askAi = useCallback((scope?: AiScope) => setAsk((a) => ({ n: a.n + 1, scope })), []);
  // A finished run: the overview, the folders' descriptions and the counts can all be new.
  const ended = aiRuns.job?.finished ? aiRuns.job : null;
  useEffect(() => {
    if (!ended) return;
    forgetAiTexts();
    refreshCoverage();
    if (ended.scope === "architecture" || ended.scope === "repo") refreshRepoData();
  }, [ended, refreshRepoData, refreshCoverage]);

  // ---------- the file tree ----------
  const [modFocus, setModFocus] = useState<string | null>(null);
  useEffect(() => setModFocus(null), [repo?.root]);
  const clearModFocus = useCallback(() => setModFocus(null), []);
  const focusModule = useMemo(() => moduleMap?.modules.find((m) => m.id === modFocus) ?? null, [moduleMap, modFocus]);
  const moduleNames = useMemo(() => new Map((moduleMap?.modules ?? []).map((m) => [m.id, m.name])), [moduleMap]);

  const recentPlaces = useMemo((): Recent[] => {
    const out: Recent[] = [];
    const seen: Place[] = [place];
    for (let i = history.entries.length - 1; i >= 0 && out.length < RECENT_MAX; i--) {
      const p = history.entries[i].place;
      if ((p.kind !== "file" && p.kind !== "flow" && !(p.kind === "map" && p.path) && !(p.kind === "changes" && p.pr)) || seen.some((x) => samePlace(x, p))) continue;
      seen.push(p);
      out.push({ label: describe(p), where: p.kind === "changes" ? (p.pr?.title ?? "") : p.path, icon: p.kind === "changes" ? "changes" : p.kind === "map" ? "map" : p.kind === "file" ? "file" : "flow", go: () => go(p) });
    }
    return out;
  }, [history, place, go]);

  const indexing = progress && progress.phase !== "done" ? progress : null;
  const startGuide = useCallback(() => {
    openMap("");
    setGuide(true);
  }, [openMap]);
  const endGuide = useCallback(() => {
    setGuide(false);
    setPrefs({ guideSeen: true });
  }, []);

  return (
    <div className="app">
      <header className="bar">
        {repo ? (
          <>
            <button type="button" className="icon-btn" aria-pressed={prefs.files} aria-label="File tree" title={`File tree (${MAC ? "⌘" : "Ctrl+"}B)`} onClick={() => setPrefs({ files: !prefs.files })}>
              <Icon name="tree" />
            </button>
            <RepoMenu repo={repo} recent={recent} onOpen={(p) => void openRepo(p)} onPick={() => void pickRepo()} onAbout={openAbout} />
            {git?.isRepo && <BranchMenu status={git} onSwitched={onSwitched} onStatus={setGit} onCompare={(base, head) => openChanges({ base, head })} />}
            <Places area={place.kind === "about" ? null : areaOf(place)} git={!git || git.isRepo} onMap={() => openMap("")} onFlows={openFlows} onChanges={() => openChanges()} />
            <SearchBox github={git?.github ? repo.root : null} onPr={openPr} onFindPr={findPr} recent={recentPlaces} onPick={(h) => openFile(h.path, { line: h.line, symbol: h.kind === "symbol" ? h.name : null })} onFlow={openFlow} />
          </>
        ) : (
          <span className="brand">
            <img src="./favicon.svg" alt="" width={20} height={20} /> Isoline
          </span>
        )}
        <div className="bar-end">
          {mode === "mock" && (
            <span className="caption" title="Running in a browser on made-up data">
              Sample data
            </span>
          )}
          <Indexing progress={progress} />
          {repo && <AiPanel status={ai} setStatus={setAi} coverage={coverage} filePath={filePath} job={aiRuns.shown} onRun={aiRuns.run} onClearJob={aiRuns.clear} ask={ask} />}
          <HelpMenu
            guide={!!repo}
onGuide={startGuide}
            onKeys={() => setKeysOpen(true)}
          />
          <MoreMenu theme={theme} onTheme={setTheme} terminal={prefs.termOpen} onTerminal={() => toggleTerminal(false)} onSettings={() => setSettingsOpen(true)} />
        </div>
      </header>
      {repo && <Trail history={history} repo={repo.name} onTravel={jump} onGo={(p) => void climb(p)} />}
      <div className={`work dock-${prefs.termDock}`}>
        <div className={`body${repo && prefs.files ? " with-side" : ""}`}>
          {repo && prefs.files && tree && <Sidebar key={repo.root} repo={repo.root} tree={tree} openPath={filePath} onOpen={openFile} emptyText={progress?.phase === "done" ? "No files to show." : "Listing files…"} moduleNames={moduleNames} focusModule={focusModule} onClearFocus={clearModFocus} />}
          <main className="content">
            {!repo && <StartScreen recent={recent} onOpen={(p) => void openRepo(p)} onPick={() => void pickRepo()} busy={busy} error={openError} />}
            {repo && compareReq && (
              <div className="compare-host" hidden={place.kind !== "changes"}>
                <CompareView key={repo.root} pr={lastPr.current} prAsk={prAsk} onPr={openPr} status={git} moduleMap={moduleMap} request={compareReq} onOpenFile={(p, line) => openFile(p, { line })} ai={ai} onOpenAi={() => askAi()} />
              </div>
            )}
            {repo && place.kind === "map" && (
              <MapPage repo={repo} path={place.path} slot={slot} onMap={openMap} onRefine={(path) => rename({ kind: "map", path })} onOpenFile={openFile} onOpenFlow={openFlow} onFindPath={openConnect} indexing={indexing} modules={moduleMap?.modules ?? []} arch={architecture} ai={ai} aiBusy={!!aiRuns.job && !aiRuns.job.finished} onAskAi={askAi} onAbout={openAbout} onFlows={openFlows} />
            )}
            {repo && place.kind === "flows" && <FlowsPage slot={slot} repo={repo} indexing={!!indexing} arch={architecture} modules={moduleMap?.modules ?? []} onMap={openMap} onOpenFlow={openFlow} onConnect={openConnect} />}
            {repo && place.kind === "flow" && <StoryPage key={slot.id} start={place} slot={slot} onOpenFile={openFile} onOpenFlow={openFlow} />}
            {repo && place.kind === "connect" && (
              <PathPage
                from={place.from}
                to={place.to}
                slot={slot}
                onChange={(from, to) => (place.from && place.to && from && to ? openConnect(from, to) : rename({ kind: "connect", from, to }))}
                onOpenFile={openFile}
                onOpenFlow={openFlow}
              />
            )}
            {repo && place.kind === "about" && <RepoOverview repo={repo} moduleMap={moduleMap} progress={indexing} onModuleRenamed={refreshRepoData} arch={architecture} ai={ai} aiBusy={!!aiRuns.job && !aiRuns.job.finished} onAskAi={askAi} sel={modFocus} setSel={setModFocus} onMap={openMap} />}
            {repo && filePath && viewError && (
              <div className="mstate" role="alert">
                <h2>This file could not be opened</h2>
                <p>{viewError}</p>
              </div>
            )}
            {repo && filePath && !viewError && !showView && <div className="mstate muted wait-late">Opening…</div>}
            {showView && !viewError && showView.tier === "full" && place.kind === "file" && (
              <Workbench key={showView.path} nudge={nudge} view={showView} slot={slot} focusName={place.symbol} focusLine={place.line} onOpenFile={openFile} onOpenFlow={openFlow} onOpenAi={() => askAi()} ai={aiRuns.fileAi} onSummarize={aiRuns.summarizeFile} />
            )}
            {showView && !viewError && showView.tier !== "full" && place.kind === "file" && <PlainFile key={showView.path} view={showView} slot={slot} focusLine={place.line} onOpenFile={openFile} ai={aiRuns.fileAi} onOpenAi={() => askAi()} onSummarize={aiRuns.summarizeFile} />}
          </main>
        </div>
        <TerminalPanel
          open={prefs.termOpen}
          cwd={repo?.root ?? null}
          dock={prefs.termDock}
          size={prefs.termDock === "bottom" ? prefs.termHeight : prefs.termWidth}
          focusSignal={termFocus}
          onHide={hideTerminal}
          onDock={(d) => {
            setPrefs({ termDock: d });
            setTermFocus((n) => n + 1);
          }}
          onResize={(px) => setPrefs(prefs.termDock === "bottom" ? { termHeight: px } : { termWidth: px })}
        />
      </div>
      {repo && guide && <Guide place={place} onEnd={endGuide} />}
      {prefs.devPanel && <DevPanel onClose={() => setPrefs({ devPanel: false })} ai={ai} repo={repo} />}
      <Keys open={keysOpen} onClose={() => setKeysOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        ai={ai}
        theme={theme}
        onTheme={setTheme}
        onGuide={
          repo
            ? () => {
                setSettingsOpen(false);
                startGuide();
              }
            : null
        }
        onSignIn={
          repo
            ? () => {
                setSettingsOpen(false);
                askAi();
              }
            : null
        }
        onOpenDev={() => {
          setSettingsOpen(false);
          setPrefs({ devPanel: true });
        }}
      />
    </div>
  );
}
