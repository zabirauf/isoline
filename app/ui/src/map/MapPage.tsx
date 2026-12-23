// The map: one folder at a time, as rows of boxes with the parts that use others on top. A click
// goes in. The panel beside it is about the folder on screen until a part or a link is picked.
// The app holds which folder is shown; this page says how it looked when the reader left.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AiScope } from "../ipc/bindings/AiScope";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import type { Architecture } from "../ipc/bindings/Architecture";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { IndexProgress } from "../ipc/bindings/IndexProgress";
import type { ModuleInfo } from "../ipc/bindings/ModuleInfo";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeRest } from "../ipc/bindings/ScopeRest";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { api } from "../ipc/api";
import { useAiTexts, type AiSays } from "../lib/aiTexts";
import { folderName } from "../lib/history";
import { useKeep, type Slot } from "../lib/kept";
import { looksLikeFile } from "../lib/scopeMap";
import { EvidencePanel, PartPanel, PlacePanel, RestPanel } from "./MapSide";
import { ScopeMap, type Landing, type LinkRef } from "./ScopeMap";
import "./map.css";

export interface MapPageProps {
  repo: RepoSummary;
  /** The folder shown ("" for the repo). */
  path: string;
  slot: Slot;
  onMap(path: string): void;
  /** The folder holds one folder only, so that one is shown: this visit is to it. */
  onRefine(path: string): void;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenFlow(path: string, unit: string): void;
  onFindPath(from: string, to: string): void;
  onFlows(): void;
  onAbout(): void;
  indexing: IndexProgress | null;
  modules: ModuleInfo[];
  arch: Architecture | null;
  ai: AiStatus | null;
  aiBusy: boolean;
  onAskAi(scope?: AiScope): void;
}

/** How a level looked when it was left. */
interface Kept {
  selected: string | null;
  link: LinkRef | null;
  back: boolean;
  scroll: number;
  /** The box the reader went into. */
  went: string | null;
}

const ENTRY_LIMIT = 24;
/** While indexing, how often the partial picture is read again. */
const PARTIAL_MS = 2500;

/** Answers for one state of the index, so that going back draws at once. */
class ScopeCache {
  private views = new Map<string, Promise<ScopeView>>();
  constructor(readonly stamp: string) {}
  get(path: string, show: string[] = []): Promise<ScopeView> {
    const key = [path, ...show].join("\n");
    let p = this.views.get(key);
    if (!p) {
      p = api.getScope(path, show);
      this.views.set(key, p);
      p.catch(() => this.views.delete(key));
    }
    return p;
  }
}
/** Kept outside the page: opening a file and coming back must not ask again. */
let cache = new ScopeCache("");

/** Parts that the reader asked to see as boxes, by repo and folder. Kept while the app runs, so
    that coming back to a folder shows it as it was left. */
const pinned = new Map<string, string[]>();
const NO_PINS: string[] = [];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MapPage({ repo, path, slot, onMap, onRefine, onOpenFile, onOpenFlow, onFindPath, onFlows, onAbout, indexing, modules, arch, ai, aiBusy, onAskAi }: MapPageProps) {
  const [view, setView] = useState<ScopeView | null>(null);
  /** The path that `view` answers; differs from `path` while the next level loads. */
  const [loaded, setLoaded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [tick, setTick] = useState(0);
  const [entries, setEntries] = useState<{ path: string; list: EntryPoint[]; failed?: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [link, setLink] = useState<LinkRef | null>(null);
  const [picking, setPicking] = useState(false);
  const [back, setBack] = useState(false);
  const [landing, setLanding] = useState<Landing | null>(null);
  const went = useRef<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const pinKey = `${repo.root}\n${path}`;
  const [pinTick, setPinTick] = useState(0);
  const pins = useMemo(() => pinned.get(pinKey) ?? NO_PINS, [pinKey, pinTick]);
  const setPins = useCallback(
    (next: string[]) => {
      if (next.length) pinned.set(pinKey, next);
      else pinned.delete(pinKey);
      setPinTick((n) => n + 1);
    },
    [pinKey],
  );
  useKeep(slot, (): Kept => ({ selected, link, back, scroll: area.current?.scrollTop ?? 0, went: went.current }));

  const busy = !!indexing;
  const stamp = `${repo.root}\n${repo.rootHash}\n${repo.indexed}\n${busy ? tick : "done"}\n${retry}`;
  if (cache.stamp !== stamp) cache = new ScopeCache(stamp);

  // Files keep arriving while the index is built: read the picture again now and then.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setTick((n) => n + 1), PARTIAL_MS);
    return () => clearInterval(t);
  }, [busy]);

  // The old level stays until the new one is here, so nothing flashes. A visit that was left
  // before gets its looks back together with the drawing.
  const shownSlot = useRef<number | null>(null);
  useEffect(() => {
    let alive = true;
    cache
      .get(path, pins)
      .then((v) => {
        if (!alive) return;
        if (shownSlot.current !== slot.id) {
          shownSlot.current = slot.id;
          const k = slot.kept as Kept | null;
          setSelected(k?.selected ?? null);
          setLink(k?.link ?? null);
          setBack(k?.back ?? false);
          setPicking(false);
          setLanding(k ? { box: k.went, scroll: k.scroll } : null);
          went.current = k?.went ?? null;
        }
        setView((old) => (old && JSON.stringify(old) === JSON.stringify(v) ? old : v));
        setLoaded(v.path);
        setError(null);
        if (v.path !== path) onRefine(v.path);
      })
      .catch((e: unknown) => alive && setError(message(e)));
    api
      .getEntryPoints(path, ENTRY_LIMIT)
      .then((list) => alive && setEntries({ path, list }))
      .catch(() => alive && setEntries({ path, list: [], failed: true }));
    return () => {
      alive = false;
    };
  }, [path, stamp, pins, slot.id]);

  // Another repo: nothing of the old one stays on screen.
  const root = useRef(repo.root);
  if (root.current !== repo.root) {
    root.current = repo.root;
    setView(null);
    setEntries(null);
  }

  const box = view?.boxes.find((b) => b.id === selected) ?? null;
  const rest = (!box && view?.rest.find((r) => r.id === selected)) || null;
  const linkShown = link && (view?.links.some((l) => l.from === link.from && l.to === link.to) || view?.restLinks.some((l) => l.from === link.from && l.to === link.to)) ? link : null;

  const select = useCallback((id: string | null) => {
    setSelected(id);
    setLink(null);
    setPicking(false);
  }, []);
  /** The likely next step: the level is asked for as the pointer rests on its box. */
  const warm = useCallback((id: string) => {
    if (!looksLikeFile(id)) void cache.get(id).catch(() => {});
  }, []);
  const open = useCallback(
    (b: ScopeBox | ScopeRest) => {
      went.current = b.id;
      if (b.kind === "file") onOpenFile(b.id);
      else onMap(b.id);
    },
    [onOpenFile, onMap],
  );
  const pin = (id: string) => setPins([...pins.filter((p) => p !== id), id]);
  const unpin = (id: string) => setPins(pins.filter((p) => p !== id));
  const pick = (id: string) => {
    setPicking(false);
    if (selected && id !== selected) onFindPath(selected, id);
  };

  // Escape closes one thing at a time.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as Element | null;
      if (e.key !== "Escape" || e.defaultPrevented || t?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], .term-panel, .popover")) return;
      if (picking) setPicking(false);
      else if (link) setLink(null);
      else if (selected) setSelected(null);
      else if (back) setBack(false);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [picking, link, selected, back]);

  // ---------- what AI has written about the parts ----------
  const roles = useMemo(() => new Map(modules.filter((m) => m.source === "ai" && m.role).map((m) => [m.dir, { text: m.role!, model: arch?.model ?? "A model" }])), [modules, arch]);
  const files = useMemo(() => (view ? [...view.boxes, ...view.rest].filter((b) => b.kind === "file").map((b) => b.id) : []), [view]);
  const texts = useAiTexts(files);
  const says = useCallback((id: string): AiSays | null => roles.get(id) ?? texts.file(id), [roles, texts]);

  const isRoot = path === "" || !view || view.crumbs.length <= 1;
  const here = isRoot ? repo.name : folderName(view.path);
  const start = entries?.path === path ? entries.list : null;

  return (
    <div className="page mpage">
      <section className={`page-main mcanvas${view && loaded !== path && !error ? " wait" : ""}`} aria-label={`Map of ${here}`}>
        {error && !view && !busy ? (
          <div className="mstate" role="alert">
            <h2>This folder could not be read</h2>
            <p>{error}</p>
            <button type="button" className="iso-btn" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </button>
          </div>
        ) : !view ? (
          <Skeleton />
        ) : view.boxes.length === 0 ? (
          <div className="mstate">
            <h2>{busy ? "Reading the files here" : "No code in this folder"}</h2>
            <p>{busy ? "The first parts appear in a moment." : `It holds ${view.testFiles + view.otherFiles} files without code to draw. The file tree lists them.`}</p>
          </div>
        ) : (
          <ScopeMap
            view={view}
            area={area}
            landing={landing}
            selected={box?.id ?? rest?.id ?? null}
            link={linkShown}
            picking={picking}
            back={back}
            shown={pins}
            says={says}
            note={
              error ? (
                <span className="err" role="alert">
                  Could not open {path}: {error}{" "}
                  <button type="button" className="link-quiet accentish" onClick={() => setRetry((n) => n + 1)}>
                    Try again
                  </button>
                </span>
              ) : busy ? (
                <span role="status">Still reading. More parts and links will appear.</span>
              ) : null
            }
            onDetails={select}
            onWarm={warm}
            onOpen={open}
            onOpenRest={open}
            onAllRest={() => view.restId && onMap(view.restId)}
            onLink={(l) => (setLink(l), setPicking(false))}
            onBack={setBack}
            onPick={pick}
            onOutside={(p) => (looksLikeFile(p) ? onOpenFile(p) : onMap(p))}
          />
        )}
      </section>
      <aside className="page-side mside" aria-label={linkShown ? "Link" : box || rest ? "Details of a part" : `About ${here}`}>
        {view && linkShown ? (
          <EvidencePanel view={view} link={linkShown} backTo={box?.name ?? rest?.name ?? here} onBack={() => setLink(null)} onLink={setLink} onOpenFile={onOpenFile} />
        ) : view && box ? (
          <PartPanel key={box.id} view={view} here={here} box={box} says={says(box.id)} picking={picking} pinned={pins.includes(box.id)} onClose={() => select(null)} onOpen={open} onOpenPath={onMap} onLink={setLink} onPicking={setPicking} onOpenFile={onOpenFile} onOpenFlow={onOpenFlow} onSelect={select} onUnpin={unpin} />
        ) : view && rest ? (
          <RestPanel key={rest.id} view={view} here={here} part={rest} says={says(rest.id)} onClose={() => select(null)} onOpen={open} onPin={pin} onLink={setLink} />
        ) : (
          <PlacePanel key={path} repo={repo} view={view} root={isRoot} name={here} says={view ? (roles.get(view.path) ?? null) : null} arch={arch} ai={ai} aiBusy={aiBusy} modules={modules.length} entries={start} failed={!!entries?.failed} busy={busy} onAskAi={onAskAi} onAbout={onAbout} onFlows={onFlows} onOpenFlow={onOpenFlow} onOpenFile={onOpenFile} />
        )}
      </aside>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="msk" role="status" aria-label="Reading the folder">
      {[2, 1, 3, 2].map((n, i) => (
        <div key={i}>
          {Array.from({ length: n }, (_, k) => (
            <span key={k} />
          ))}
        </div>
      ))}
    </div>
  );
}
