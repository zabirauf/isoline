// The repo page: what is in here, and where do I start? One folder at a time, as rows of boxes
// with the parts that use others on top. The folder shown belongs to the app (`path`), so Back
// works; selection and the open link belong to this page.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { IndexProgress } from "../ipc/bindings/IndexProgress";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { api } from "../ipc/api";
import { fmtInt, num, plural } from "../lib/format";
import { fmtCompact, looksLikeFile, mainLinks } from "../lib/scopeMap";
import { EvidencePanel, PartPanel, StartHere } from "./MapSide";
import { ScopeMap, type LinkRef } from "./ScopeMap";
import "./map.css";

export interface MapPageProps {
  repo: RepoSummary;
  /** The folder shown ("" for the repo). */
  path: string;
  onPath(path: string): void;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenStory(path: string, unit: string): void;
  onFindPath(from: string, to: string): void;
  indexing: IndexProgress | null;
  /** The model's text about the architecture, shown under the map of the whole repo. */
  overview: React.ReactNode;
}

const ENTRY_LIMIT = 24;
/** While indexing, how often the partial picture is read again. */
const PARTIAL_MS = 2500;

/** Answers for one state of the index, so that Back and breadcrumbs draw at once. */
class ScopeCache {
  private views = new Map<string, Promise<ScopeView>>();
  constructor(readonly stamp: string) {}
  get(path: string): Promise<ScopeView> {
    let p = this.views.get(path);
    if (!p) {
      p = api.getScope(path);
      this.views.set(path, p);
      p.catch(() => this.views.delete(path));
    }
    return p;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MapPage({ repo, path, onPath, onOpenFile, onOpenStory, onFindPath, indexing, overview }: MapPageProps) {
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

  const busy = !!indexing;
  const stamp = `${repo.root}\n${repo.rootHash}\n${repo.indexed}\n${busy ? tick : "done"}\n${retry}`;
  const cacheRef = useRef(new ScopeCache(stamp));
  if (cacheRef.current.stamp !== stamp) cacheRef.current = new ScopeCache(stamp);

  // Files keep arriving while the index is built: read the picture again now and then.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setTick((n) => n + 1), PARTIAL_MS);
    return () => clearInterval(t);
  }, [busy]);

  // The old level stays until the new one is here, so nothing flashes.
  useEffect(() => {
    let alive = true;
    cacheRef.current
      .get(path)
      .then((v) => {
        if (!alive) return;
        setView((old) => (old && JSON.stringify(old) === JSON.stringify(v) ? old : v));
        setLoaded(path);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(message(e)));
    api
      .getEntryPoints(path, ENTRY_LIMIT)
      .then((list) => alive && setEntries({ path, list }))
      .catch(() => alive && setEntries({ path, list: [], failed: true }));
    return () => {
      alive = false;
    };
  }, [path, stamp]);

  // Another repo: nothing of the old one stays on screen.
  const root = useRef(repo.root);
  if (root.current !== repo.root) {
    root.current = repo.root;
    setView(null);
    setEntries(null);
  }

  const shownPath = view?.path;
  useEffect(() => {
    setSelected(null);
    setLink(null);
    setPicking(false);
    setBack(false);
  }, [shownPath]);

  const box = view?.boxes.find((b) => b.id === selected) ?? null;
  const linkShown = link && view?.links.some((l) => l.from === link.from && l.to === link.to) ? link : null;

  const select = useCallback((id: string | null) => {
    setSelected(id);
    setLink(null);
    setPicking(false);
    // The likely next step: opening it.
    if (id && !looksLikeFile(id)) void cacheRef.current.get(id).catch(() => {});
  }, []);

  const open = useCallback((b: ScopeBox) => (b.kind === "file" ? onOpenFile(b.id) : onPath(b.id)), [onOpenFile, onPath]);

  /** Goes to a crumb. A folder that holds only one folder shows that one, so going up skips the
      crumbs that would show this same level again. */
  const toCrumb = useCallback(
    async (i: number) => {
      if (!view) return;
      for (let k = i; k >= 0; k--) {
        const to = view.crumbs[k].path;
        const v = await cacheRef.current.get(to).catch(() => null);
        if (v?.path !== view.path) return onPath(to);
      }
    },
    [view, onPath],
  );
  const up = useCallback(() => void toCrumb((view?.crumbs.length ?? 0) - 2), [toCrumb, view]);

  const pick = (id: string) => {
    setPicking(false);
    if (selected && id !== selected) onFindPath(selected, id);
  };

  // Backspace and Alt+Up go up; Escape closes one thing at a time.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as Element | null;
      if (e.defaultPrevented || t?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog'], .term-panel, .popover")) return;
      if (e.key === "Escape") {
        if (picking) setPicking(false);
        else if (link) setLink(null);
        else if (selected) setSelected(null);
        else if (back) setBack(false);
        else return;
        e.preventDefault();
      } else if ((e.key === "Backspace" && !e.metaKey && !e.ctrlKey && !e.altKey) || (e.key === "ArrowUp" && e.altKey)) {
        e.preventDefault();
        up();
      }
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [picking, link, selected, back, up]);

  const drawn = useMemo(() => (view ? mainLinks(view.boxes, view.links).length : 0), [view]);
  const upLinks = useMemo(() => (view ? view.links.filter((l) => l.upward) : []), [view]);
  const isRoot = !view || view.crumbs.length <= 1;
  const here = view?.crumbs[view.crumbs.length - 1]?.name ?? repo.name;
  const total = useMemo(() => (view ? view.boxes.reduce((s, b) => ({ files: s.files + b.files, lines: s.lines + b.lines }), { files: 0, lines: 0 }) : null), [view]);
  const facts = isRoot
    ? [plural(repo.files, "file"), `${fmtCompact(num(repo.lines))} lines`, repo.languages[0] ? `mostly ${repo.languages[0].label}` : null]
    : total
      ? [`${plural(total.files, "code file")}`, `${fmtCompact(total.lines)} lines`]
      : [];
  const left = view ? [view.testFiles ? plural(view.testFiles, "test file") : null, view.otherFiles ? plural(view.otherFiles, "other file") : null].filter(Boolean) : [];

  return (
    <div className="mpage">
      <header className="mhead">
        <nav className="crumbs" aria-label="Folders above">
          {(view?.crumbs ?? [{ path: "", name: repo.name }]).map((c, i, all) => (
            <span key={c.path + i} className="mcrumb">
              {i > 0 && (
                <span className="sep" aria-hidden="true">
                  /
                </span>
              )}
              {i === all.length - 1 ? (
                <h1 aria-current="page">{c.name}</h1>
              ) : (
                <button type="button" className="crumb" onClick={() => void toCrumb(i)}>
                  {c.name}
                </button>
              )}
            </span>
          ))}
          {!isRoot && (
            <button type="button" className="link-quiet up-btn" onClick={up} title="Up one level (Backspace)">
              ↑ Up
            </button>
          )}
        </nav>
        {view?.doc && <p title={view.doc}>{view.doc}</p>}
        <span className="caption facts">{facts.filter(Boolean).join(" · ")}</span>
      </header>
      <div className="mbody">
        <div className="mmain">
          <section className={`mcanvas${view && loaded !== path && !error ? " wait" : ""}`} aria-label={`Map of ${here}`}>
            {error && !view && !busy ? (
              <div className="mstate" role="alert">
                <p className="err">Could not read this folder: {error}</p>
                <div className="row-btns">
                  <button type="button" className="iso-btn" onClick={() => setRetry((n) => n + 1)}>
                    Try again
                  </button>
                </div>
              </div>
            ) : !view ? (
              <Skeleton />
            ) : view.boxes.length === 0 ? (
              <div className="mstate">
                <p>{busy ? "The files here have not been read yet." : "No code in this folder."}</p>
                {left.length > 0 && <p className="caption">It holds {left.join(" and ")}. The file tree lists them.</p>}
              </div>
            ) : (
              <>
                <div className="mbar">
                  <span className="say">{picking && box ? `Click the part you want to reach from ${box.name}.` : view.links.length ? "Each part uses the parts below it." : view.boxes.length > 1 && !busy ? "These parts do not use each other." : ""}</span>
                  {error ? (
                    <span className="err" role="alert">
                      Could not open {path}: {error}{" "}
                      <button type="button" className="link-quiet accentish" onClick={() => setRetry((n) => n + 1)}>
                        Try again
                      </button>
                    </span>
                  ) : busy ? (
                    <span className="caption" role="status">
                      Still indexing: more parts and links will appear.
                    </span>
                  ) : (
                    left.length > 0 && <span className="caption">{left.join(" and ")} not shown.</span>
                  )}
                </div>
                <ScopeMap view={view} selected={box?.id ?? null} link={linkShown} picking={picking} back={back} onSelect={select} onOpen={open} onLink={(l) => (setLink(l), setPicking(false))} onPick={pick} onOutside={(p) => (looksLikeFile(p) ? onOpenFile(p) : onPath(p))} />
                {view.links.length > 0 && (
                  <div className="mfoot">
                    {linkShown || box ? (
                      <>
                        <i className="k-uses" /> uses <i className="k-used" /> used by
                        {upLinks.length > 0 && (
                          <>
                            <i className="k-up" /> goes back up
                          </>
                        )}
                        <span className="hint">{linkShown ? "" : "Numbers open the lines, double-click opens a part."}</span>
                      </>
                    ) : back ? (
                      <>
                        <i className="k-back" /> {plural(upLinks.length, "link goes", "links go")} back up, against the order.
                        <button type="button" className="link-quiet accentish" onClick={() => setBack(false)}>
                          Hide
                        </button>
                      </>
                    ) : (
                      <>
                        {drawn < view.links.length ? `One main link for each part, ${drawn} of ${view.links.length}. Point at a part to see all of its links.` : "Point at a part to see only its links."}
                        {upLinks.length > 0 && (
                          <button type="button" className="link-quiet accentish" onClick={() => setBack(true)} title={`${Math.max(1, Math.round(view.upward * 100))}% of the imports here go against the order`}>
                            Show {fmtInt(upLinks.length)} that {upLinks.length === 1 ? "goes" : "go"} back up
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
          {isRoot && overview && (
            <details className="moverview">
              <summary>Architecture in words</summary>
              <div className="moverview-in">{overview}</div>
            </details>
          )}
        </div>
        <aside className="mside" aria-label={linkShown ? "Link" : box ? "Selected part" : "Start here"}>
          {view && linkShown ? (
            <EvidencePanel view={view} link={linkShown} backTo={box?.name ?? null} onBack={() => setLink(null)} onLink={setLink} onOpenFile={onOpenFile} />
          ) : view && box ? (
            <PartPanel key={box.id} view={view} box={box} picking={picking} onClose={() => select(null)} onOpen={open} onOpenPath={onPath} onLink={setLink} onPicking={setPicking} onOpenFile={onOpenFile} onOpenStory={onOpenStory} />
          ) : (
            <StartHere key={path} entries={entries?.path === path ? entries.list : null} failed={!!entries?.failed} busy={busy} onOpenStory={onOpenStory} onOpenFile={onOpenFile} />
          )}
        </aside>
      </div>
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
