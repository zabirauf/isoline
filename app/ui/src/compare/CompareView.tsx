// Changes: what is different between two revisions (or in a pull request). It opens as chapters to read
// in order. Two more views of the same change: every file with its symbols and a side-by-side diff,
// and an overview with the review, the modules and dependencies, and what unchanged files still call.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Comparison } from "../ipc/bindings/Comparison";
import type { GitRefs } from "../ipc/bindings/GitRefs";
import type { GitStatus } from "../ipc/bindings/GitStatus";
import type { ModuleMap } from "../ipc/bindings/ModuleMap";
import { api, openExternal } from "../ipc/api";
import { fmtAgo, fmtInt, fmtMs, plural } from "../lib/format";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { Seg } from "../components/ui";
import type { ChangeStory } from "../ipc/bindings/ChangeStory";
import { comparisonKey } from "../lib/chapters";
import { ChaptersView } from "./ChaptersView";
import { ImpactCallers } from "./ImpactCallers";
import { defaultBase, defaultHead, WORKTREE } from "../lib/refs";
import { usePeek } from "../components/Peek";
import { Splitter, initialSplit } from "../file/Splitter";
import type { PrRef } from "../lib/prs";
import { PrPicker, RefPicker, type PrAsk } from "./Pickers";
import { PrFinder } from "./PrFinder";
import { ChangeGraphLegend, ChangeGraphView } from "./ChangeGraphView";
import { FileList } from "./FileList";
import { DiffPane, type RevealRequest } from "./DiffPane";
import { DependencyChanges, ModuleChanges, ReviewPanel } from "./ReviewPanels";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import type { ChangeReview } from "../ipc/bindings/ChangeReview";

/** What the branch menu asks for: compare `base` with `head` (null: the defaults). */
export interface CompareRequest {
  base: string | null;
  head: string | null;
  nonce: number;
}

type View = "chapters" | "files" | "overview";

const CHANGE_WORD = { added: "added", deleted: "deleted", modified: "signature changed", renamed: "renamed" } as const;

export function CompareView({ pr, prAsk, onPr, status, moduleMap, request, onOpenFile, ai, onOpenAi }: { /** The pull request to read; null for two revisions. */ pr: PrRef | null; prAsk: PrAsk | null; onPr(pr: PrRef | null): void; status: GitStatus | null; moduleMap: ModuleMap | null; request: CompareRequest; onOpenFile(path: string, line?: number | null): void; ai: AiStatus | null; onOpenAi(): void }) {
  const [review, setReview] = useState<ChangeReview | null>(null);
  const [refs, setRefs] = useState<GitRefs | null>(null);
  const [base, setBase] = useState<string | null>(request.base);
  const [head, setHead] = useState<string | null>(request.head);
  const [threeDot, setThreeDot] = useState(true);
  const [result, setResult] = useState<Comparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const [moduleFilter, setModuleFilter] = useState<string | null>(null);
  const [view, setView] = useState<View>("chapters");
  const [story, setStory] = useState<{ of: Comparison; story: ChangeStory } | null>(null);
  const [storyError, setStoryError] = useState<string | null>(null);
  const [split] = useState(initialSplit);
  const mainRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const peek = usePeek();

  // Revisions to offer; reloaded when HEAD moves.
  useEffect(() => {
    void api.gitRefs().then(setRefs).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [status?.branch, status?.head]);

  // A new request from the branch menu replaces the sides; null sides take the defaults.
  useEffect(() => {
    setBase(request.base);
    setHead(request.head);
  }, [request.nonce]);
  useEffect(() => {
    if (!refs) return;
    const b = base ?? defaultBase(refs, status);
    if (base === null && b) setBase(b);
    if (head === null) setHead(defaultHead(refs, status, b));
  }, [refs, base, head, status]);

  const run = useCallback(() => {
    if (!pr && (!base || !head)) return;
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    api
      .compare(pr ? "" : base!, pr ? "" : head!, threeDot, pr?.number)
      .then((r) => {
        if (id !== seq.current) return;
        setResult(r);
        setSelected((cur) => (cur && r.files.some((f) => f.path === cur) ? cur : (r.files.find((f) => f.symbols.length > 0) ?? r.files[0])?.path ?? null));
        setModuleFilter((m) => (m && r.modules.some((x) => x.id === m) ? m : null));
      })
      .catch((e: unknown) => id === seq.current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => id === seq.current && setLoading(false));
  }, [base, head, threeDot, pr?.number]);
  // Another pull request is another change: the last one must not stand under its title.
  useEffect(() => setResult(null), [pr?.number]);
  useEffect(run, [run]);
  /** What GitHub says about it, once its changes are read. */
  const about = pr && result?.pr?.number === pr.number ? result.pr : null;

  // The chapters come from the comparison itself, so they are ready moments after it.
  const readStory = useCallback(() => {
    setStoryError(null);
    if (!result || result.files.length === 0) return () => {};
    let alive = true;
    api
      .changeStory(result)
      .then((s) => alive && setStory({ of: result, story: s }))
      .catch((e: unknown) => alive && setStoryError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [result]);
  useEffect(readStory, [readStory]);
  const showInFiles = (path: string, symbol?: string | null) => {
    setSelected(path);
    setView("files");
    if (symbol) setReveal({ path, symbol, nonce: Date.now() });
  };
  const showModule = (id: string | null) => {
    setModuleFilter(id);
    if (id) setView("files");
  };

  const info = useMemo(() => {
    const m = new Map((moduleMap?.modules ?? []).map((x) => [x.id, { name: x.name, color: x.color }]));
    return (id: string) => m.get(id) ?? null;
  }, [moduleMap]);
  const file = result?.files.find((f) => f.path === selected) ?? null;
  const modName = moduleFilter ? (result?.modules.find((m) => m.id === moduleFilter)?.name ?? info(moduleFilter)?.name ?? moduleFilter) : null;
  // The reader shows the working tree: offer "Open file" when the head side is what is on disk.
  const canOpen = !!result && (result.head.sha === WORKTREE || (!pr && head === status?.branch));
  const t = result?.totals;
  const behind = !!result && threeDot && !!result.mergeBase && result.head.sha === result.mergeBase && result.base.sha !== result.mergeBase;
  const sameSide = !pr && base !== null && base === head;

  const chapters = () => {
    // After a refresh the chapters on screen stay until the new ones are there.
    const shown = story && comparisonKey(story.of) === comparisonKey(result!) ? story : null;
    if (shown && shown.story.chapters.length > 0 && !storyError)
      return <ChaptersView key={comparisonKey(shown.of)} result={shown.of} story={shown.story} stale={loading} canOpen={canOpen} onOpenFile={onOpenFile} />;
    if (!storyError && !shown)
      return (
        <div className="chp-msg muted" role="status">
          Putting the change in reading order…
        </div>
      );
    return (
      <div className="chp-msg" role="alert">
        <span className="err">The change could not be put into chapters{storyError ? `: ${storyError}` : "."}</span>
        <span className="cmp-refs">
          <button type="button" className="iso-btn" onClick={() => readStory()}>
            Try again
          </button>
          <button type="button" className="iso-btn" onClick={() => setView("files")}>
            Show all files
          </button>
        </span>
      </div>
    );
  };

  return (
    <div className="compare-page">
      <header className="cmp-top">
        <div className="cmp-title">
          {pr ? (
            <h2 className="page-h cmp-ask">
              {about?.title ?? pr.title} <span className="pr-num">#{pr.number}</span>
              {about && (about.state !== "open" ? <span className={`tag pr-${about.state}`}>{about.state}</span> : about.draft && <span className="tag">draft</span>)}
            </h2>
          ) : (
            <h2 className="page-h cmp-ask">
              What changed in <RefPicker role="in" value={head} refs={refs} onPick={setHead} allowWorktree /> since <RefPicker role="from" value={base} refs={refs} onPick={setBase} allowWorktree={false} />
            </h2>
          )}
          {!pr && (
            <Menu
              bare
              align="left"
              label={<Icon name="more" />}
              ariaLabel="How the two sides are compared"
              title="How the two sides are compared"
              items={[
                { kind: "radio", label: "Only what this side changed since they parted", checked: threeDot, onSelect: () => setThreeDot(true) },
                { kind: "radio", label: "Every difference between the two", checked: !threeDot, onSelect: () => setThreeDot(false) },
                ...(base && head && head !== WORKTREE
                  ? [
                      { kind: "sep" as const },
                      {
                        kind: "action" as const,
                        icon: "swap" as const,
                        label: "Swap the two sides",
                        onSelect: () => {
                          setBase(head);
                          setHead(base);
                        },
                      },
                    ]
                  : []),
              ]}
            />
          )}
          <span className="cmp-spacer" />
          {pr && (
            <button type="button" className="iso-btn quiet" onClick={() => onPr(null)}>
              Compare branches instead
            </button>
          )}
          <PrPicker value={pr?.number ?? null} ask={prAsk} github={!!status?.github} onPick={onPr} />
        </div>
        {about && (
          <p className="caption">
            By {about.author}, <code>{about.headRef}</code> into <code>{about.baseRef}</code>, updated {fmtAgo(about.updated)}.{" "}
            <a
              className="link"
              href={about.url}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternal(about.url);
              }}
            >
              Open on GitHub
            </a>
          </p>
        )}
        <div className="cmp-views" hidden={!!result && !result.files.length && !loading}>
          {result && !error && result.files.length > 0 && (
            <Seg
              label="How to read the change"
              value={view}
              onChange={setView}
              options={[
                ["chapters", "Read in order", "Chapters: the core of the change first, what follows from it after"],
                ["files", "All files", "Every changed file and its symbols"],
                ["overview", "Impact", "What it touches: folder groups, dependencies, code that still calls what changed, a review"],
              ]}
            />
          )}
          <div className="file cmp-sum" aria-live="polite">
            {loading ? (
              <span className="cmp-loading">
Reading the change…<span className="pbar indet"><span /></span>
              </span>
            ) : error || (result && !result.files.length) ? null : sameSide ? (
              <span>Pick two different revisions.</span>
            ) : result && t ? (
              <Summary result={result} />
            ) : null}
          </div>
        </div>
      </header>
      {result && !error && result.files.length === 0 && !loading && (
        <div className="mstate">
          <h2>Nothing is different</h2>
          {behind ? (
            <p>
              <b>{result.head.label}</b> has no commits of its own: it is behind <b>{result.base.label}</b>.
            </p>
          ) : (
            <p>
              <b>{result.head.label}</b> and <b>{result.base.label}</b> hold the same code.
            </p>
          )}
          <p>Pick another branch, tag or commit above{status?.github ? ", or a pull request below" : ""}. The change is then put into chapters, so you read the core first.</p>
          <div className="row-btns">
            {behind && (
              <button type="button" className="iso-btn" onClick={() => setThreeDot(false)}>
                Compare the two directly
              </button>
            )}
            {(refs?.commits.length ?? 0) > 5 && (
              <button
                type="button"
                className="iso-btn"
                onClick={() => {
                  setBase(refs!.commits[5].sha);
                  setHead(status?.branch ?? refs!.commits[0].sha);
                }}
              >
                Read the last 5 commits
              </button>
            )}
          </div>
          {status?.github && (
            <section className="pr-inline" aria-label="Pull requests">
              <h3>Pull requests</h3>
              <PrFinder current={pr?.number ?? null} onPick={onPr} />
            </section>
          )}
        </div>
      )}
      {error && (
        <div className="mstate" role="alert">
          <h2>The change could not be read</h2>
          <p>{error}</p>
          <div className="row-btns">
            <button type="button" className="iso-btn" onClick={run}>
              Try again
            </button>
          </div>
        </div>
      )}
      {result && !error && result.files.length > 0 && view === "chapters" && chapters()}
      {result && !error && result.files.length > 0 && view !== "chapters" && (
        <div className={`main cmp-main${loading ? " stale" : ""}`} ref={mainRef} style={{ ["--left" as string]: split + "%" }}>
          <div className="pane-left">
            <div className="inner cmp-inner">
              {view === "files" ? (
                <>
                  <FileList
                    files={result.files}
                    selected={selected}
                    module={moduleFilter ? { id: moduleFilter, name: modName ?? moduleFilter } : null}
                    onSelect={setSelected}
                    onReveal={showInFiles}
                    onOpenFile={(p) => onOpenFile(p)}
                    onClearModule={() => setModuleFilter(null)}
                  />
                  {result.truncated && <p className="caption">This comparison is large: symbols were compared for the first files only.</p>}
                </>
              ) : (
                <>
                  <ReviewPanel
                    result={result}
                    ai={ai}
                    onOpenAi={onOpenAi}
                    review={review}
                    setReview={setReview}
                    onReveal={showInFiles}
                  />
                  <ModuleChanges result={result} info={info} review={review} selected={moduleFilter} onSelect={showModule} />
                  <DependencyChanges
                    result={result}
                    info={info}
                    onSelectModule={showModule}
                    onOpenFileChange={showInFiles}
                  />
                  {result.impact.length > 0 && (
                    <section className="panel impact-panel" aria-label="Still called">
                      <div className="cmp-ph">
                        <div className="panel-h">Still called</div>
                        <span className="caption">deleted or changed functions that unchanged files call</span>
                      </div>
                      <ul className="impact">
                        {result.impact.map((it) => (
                          <li key={it.path + it.symbol}>
                            <div className="impact-h">
                              <button
                                type="button"
                                className="cs-name"
                                onClick={() => showInFiles(it.path, it.symbol)}
                              >
                                <code>{it.symbol}</code>
                              </button>
                              <span
                                className={`cs-chip c-${it.change}`}
                                tabIndex={0}
                                {...peek.bind(() =>
                                  it.signatureBefore || it.signatureAfter
                                    ? {
                                        kind: "text",
                                        title: it.change === "deleted" ? "Deleted" : "Signature changed",
                                        body: (
                                          <div className="sig-diff">
                                            {it.signatureBefore && <code className="c-del">{it.signatureBefore}</code>}
                                            {it.signatureAfter && <code className="c-add">{it.signatureAfter}</code>}
                                          </div>
                                        ),
                                      }
                                    : null,
                                )}
                              >
                                {CHANGE_WORD[it.change]}
                              </span>
                            </div>
                            <ImpactCallers callers={it.callers} total={it.callerFiles} byImport={it.byImport} onOpenFile={onOpenFile} />
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {result.commits.length > 0 && (
                    <details className="panel commits-panel">
                      <summary>
                        <span className="panel-h">Commits</span> <span className="caption">{plural(result.commits.length, "commit")}{result.commits.length >= 200 ? " (the newest 200)" : ""}</span>
                      </summary>
                      <ul className="commits">
                        {result.commits.map((c) => (
                          <li key={c.sha}>
                            <code className="muted">{c.short}</code>
                            <span className="commit-subj">{c.subject}</span>
                            <span className="caption">
                              {c.author} · {fmtAgo(c.date)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
            </div>
          </div>
          <Splitter target={mainRef} />
          <div className="pane-right">
            {view === "overview" ? (
              <div className="cg-pane" aria-label="Change graph">
                <span className="caption">
                  {plural(result.modules.length, "folder group")} changed · {plural(result.moduleEdges.length, "dependency", "dependencies")} changed · click a group to list its files
                </span>
                <ChangeGraphView modules={result.modules} edges={result.moduleEdges} info={info} selected={moduleFilter} onSelect={showModule} />
                <ChangeGraphLegend />
              </div>
            ) : (
              <DiffPane base={result.mergeBase ?? result.base.sha} head={result.head.sha} file={file} reveal={reveal} onOpenFile={(p, l) => onOpenFile(p, l)} canOpen={canOpen} />
            )}
          </div>
        </div>
      )}
      {!result && !error && !loading && !refs && <div className="loading muted">Reading branches…</div>}
    </div>
  );
}

/** The size of the change. The rest is in the hover text and in the views. */
function Summary({ result }: { result: Comparison }) {
  const t = result.totals;
  const kinds = [t.added && `${fmtInt(t.added)} added`, t.modified && `${fmtInt(t.modified)} changed`, t.deleted && `${fmtInt(t.deleted)} deleted`, t.renamed && `${fmtInt(t.renamed)} renamed`].filter(Boolean);
  return (
    <span title={`${kinds.join(", ")}. Compared in ${fmtMs(result.elapsedMs)}.`}>
      {plural(t.files, "file")}, <span className="c-add">+{fmtInt(t.additions)}</span> <span className="c-del">−{fmtInt(t.deletions)}</span>
      {result.commits.length > 0 && `, ${plural(result.commits.length, "commit")}`}
      {t.signaturesChanged > 0 && `, ${plural(t.signaturesChanged, "function")} called differently`}
    </span>
  );
}
