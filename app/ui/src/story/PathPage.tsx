// How one place reaches another: the call paths between them, the most telling first, as a chain
// with the line of the call at every step. When there is none: where the trail stops.
import "./story.css";
import { useEffect, useRef, useState } from "react";
import { api, cachedSource } from "../ipc/api";
import type { CallPath } from "../ipc/bindings/CallPath";
import type { PathSearch } from "../ipc/bindings/PathSearch";
import type { PathStep } from "../ipc/bindings/PathStep";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import type { Trail } from "../ipc/bindings/Trail";
import { AiMark, FilePath, RichText } from "../components/ui";
import { Icon } from "../components/Icon";
import { useAiTexts, type AiSays } from "../lib/aiTexts";
import { scrollBack, useKeep, type Slot } from "../lib/kept";
import { fmtInt, plural } from "../lib/format";
import { highlightLines } from "../lib/hl";
import { foldedMiddle, pathWords, placeLabel } from "../lib/storyPaths";
import { firstSentence, targetId } from "../lib/storyTree";
import { PlaceInput } from "./PlaceInput";
import { startPairs, type Pair } from "./pairs";

export interface PathPageProps {
  from: string;
  to: string;
  slot: Slot;
  onChange(from: string, to: string): void;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenFlow(path: string, unit: string): void;
}

interface Kept {
  found: PathSearch | null;
  pick: number;
  scroll: number;
}

const LIMIT = 6;
/** From this many callers on, a step says so: it is why a path comes late. */
const SHARED = 15;
/** The engine counts callers over a function's first 100 calls, and follows a trail this far. */
const CALLERS_MAX = 100;
const TRAIL_MAX = 2000;

export function PathPage({ from, to, slot, onChange, onOpenFile, onOpenFlow }: PathPageProps) {
  const [found, setFound] = useState<PathSearch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [again, setAgain] = useState(0);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const body = useRef<HTMLDivElement>(null);
  useKeep(slot, (): Kept => ({ found, pick, scroll: body.current?.scrollTop ?? 0 }));
  useEffect(() => {
    const k = slot.kept as Kept | null;
    if (k?.found) {
      setFound(k.found);
      setPick(k.pick);
      setError(null);
      requestAnimationFrame(() => scrollBack(body.current, k.scroll));
      return;
    }
    setFound(null);
    setError(null);
    setPick(0);
    if (!from || !to) return;
    let gone = false;
    api.findPaths(from, to, LIMIT).then(
      (r) => !gone && setFound(r),
      (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      gone = true;
    };
  }, [from, to, again, slot.id]);
  // Real pairs from this repo, to show what an answer looks like. Only while there is no question.
  const empty = !from && !to;
  useEffect(() => {
    if (!empty) return;
    let gone = false;
    void startPairs().then((x) => !gone && setPairs(x));
    return () => {
      gone = true;
    };
  }, [empty]);
  const path = found?.paths[pick] ?? null;
  return (
    <section className="story" aria-label="Call paths">
      <header className="st-head">
        <h2 className="page-h">How does one place reach another?</h2>
        <div className="pp-ask">
          <PlaceInput label="From" value={from} onPick={(id) => onChange(id, to)} />
          <button type="button" className="icon-btn pp-swap" disabled={!from && !to} onClick={() => onChange(to, from)} aria-label="Swap the two places" title="Search the other way around">
            <Icon name="swap" />
          </button>
          <PlaceInput label="To" value={to} onPick={(id) => onChange(from, id)} />
        </div>
      </header>
      <div className="pp-body" ref={body}>
        {!from || !to ? (
          <div className="st-empty">
            <h2 className="page-h">Pick two places</h2>
            <p>Each can be a function, a file or a folder. You get the chain of calls that leads from the first to the second.</p>
            {pairs.length > 0 && (
              <>
                <h3>Try one from this repo</h3>
                <ul className="pairs">
                  {pairs.map((p) => (
                    <li key={p.from + p.to}>
                      <button type="button" className="iso-btn" onClick={() => onChange(p.from, p.to)}>
                        <code>{placeLabel(p.from)}</code> <Icon name="forward" size={13} /> <code>{placeLabel(p.to)}</code>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : error ? (
          <div className="st-empty">
            <h2 className="page-h">The search did not work</h2>
            <p>{error}</p>
            <button type="button" className="iso-btn" onClick={() => setAgain((n) => n + 1)}>
              Try again
            </button>
          </div>
        ) : !found ? (
          <div className="st-empty muted" aria-busy="true">
            Searching…
          </div>
        ) : !path ? (
          <div className="pp-none">
            <h2 className="page-h">No call path found</h2>
            <p>
              No known call leads from <code>{placeLabel(from)}</code> to <code>{placeLabel(to)}</code>. {plural(found.visited, "function")} searched{found.truncated ? "; the search stopped at its limit, so there can still be one" : ""}.
            </p>
            <p>There can still be a way the index does not see: a callback, an event, a value passed around, or a call to a method whose type is not known.</p>
            {found.trail && <TrailView trail={found.trail} from={from} to={to} onChange={onChange} onOpenFile={onOpenFile} onOpenFlow={onOpenFlow} />}
            <button type="button" className="iso-btn" onClick={() => onChange(to, from)}>
              Search the other way around
            </button>
          </div>
        ) : (
          <div className="pp-found">
            <nav className="pp-list" aria-label="Paths found">
              <div className="list-h">
                {plural(found.paths.length, "path")}, the most telling first
              </div>
              {found.paths.map((p, i) => (
                <button key={i} type="button" aria-pressed={i === pick} onClick={() => setPick(i)}>
                  <b>{plural(p.steps.length - 1, "call")}</b>
                  {pathWords(p, found.paths).map((w) => (
                    <span key={w.word} title={w.names.join(" › ")}>
                      {w.word} <code>{w.names.join(" › ")}</code>
                    </span>
                  ))}
                </button>
              ))}
              <p className="caption">
                Possible calls read from the source, not a recorded run. Each path goes through different functions: ways that share one are shown once. Paths through a helper that many functions call come last. {fmtInt(found.visited)} functions searched
                {found.truncated ? "; the search stopped at its limit, so there can be more" : ""}
                {found.paths.length >= LIMIT ? `; ${LIMIT} are shown` : ""}.
              </p>
            </nav>
            <Chain key={pick} path={path} onOpenFile={onOpenFile} onOpenFlow={onOpenFlow} />
          </div>
        )}
      </div>
    </section>
  );
}

function Chain({ path, onOpenFile, onOpenFlow }: { path: CallPath } & Pick<PathPageProps, "onOpenFile" | "onOpenFlow">) {
  const [all, setAll] = useState(false);
  const fold = all ? null : foldedMiddle(path.steps.length);
  const texts = useAiTexts(path.steps.map((s) => s.target.path));
  return (
    <ol className="pp-chain">
      {path.steps.map((s, i) => {
        if (fold && i > fold[0] && i < fold[1]) return null;
        if (fold && i === fold[0])
          return (
            <li key={i} className="pp-fold">
              <button type="button" className="iso-btn-reveal" onClick={() => setAll(true)}>
                Show {fold[1] - fold[0]} steps in between
              </button>
            </li>
          );
        return (
          <li key={i}>
            {i > 0 && <CallLine from={path.steps[i - 1]} step={s} onOpenFile={onOpenFile} />}
            <div className="pp-step">
              <div className="pp-name">
                <button type="button" className="filelink" onClick={() => onOpenFile(s.target.path, { line: s.target.start, symbol: s.target.name })}>
                  <b>{s.target.name}</b>
                </button>
                <button type="button" className="iso-btn-drill" onClick={() => onOpenFlow(s.target.path, s.target.name)}>
                  See its flow
                </button>
              </div>
              <div className="caption">
                <FilePath path={`${s.target.path}:${s.target.start}`} />
                {s.callers >= SHARED && <span title="Many functions call this one, so a path through it says less about these two places."> · called from {s.callers >= CALLERS_MAX ? `${CALLERS_MAX} or more` : s.callers} functions</span>}
              </div>
              {s.target.doc ? <p>{firstSentence(s.target.doc)}</p> : <Says says={texts.fn(s.target.path, s.target.name)} />}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** A model's sentence about a function its authors did not describe. */
export function Says({ says }: { says: AiSays | null }) {
  if (!says) return null;
  return (
    <p>
      <AiMark model={says.model} />
      <RichText text={firstSentence(says.text) ?? says.text} />
    </p>
  );
}

/** The line where the call to `step` is written, in the function before it. */
function CallLine({ from, step, onOpenFile }: { from: PathStep; step: PathStep; onOpenFile: PathPageProps["onOpenFile"] }) {
  const [text, setText] = useState<string | null>(null);
  const { path } = from.target;
  const line = step.callLine;
  useEffect(() => {
    let gone = false;
    setText(null);
    cachedSource(path, line, line).then(
      (s) => !gone && setText(s.text.split("\n")[0].trim()),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [path, line]);
  // Through an interface or a trait: the code that runs can be any implementation.
  const likely = step.confidence === "inferred";
  return (
    <div className={`pp-call${likely ? " likely" : ""}`}>
      <button type="button" onClick={() => onOpenFile(path, { line })} title={`Open ${path} at line ${line}`}>
        <span className="ln">L{line}</span>
        <code>{text === null ? "" : highlightLines([text])[0].map((t, i) => <span key={i} className={`hl-${t.kind}`}>{t.text}</span>)}</code>
      </button>
      {likely && <span className="caption">likely: through an interface or a trait</span>}
    </div>
  );
}

/** A function with its file and line, as a link into the file. */
function Where({ t, onOpenFile }: { t: StoryTarget; onOpenFile: PathPageProps["onOpenFile"] }) {
  return (
    <>
      <button type="button" className="filelink" onClick={() => onOpenFile(t.path, { line: t.start, symbol: t.name })}>
        <b>{t.name}</b>
      </button>{" "}
      <span className="caption">
        <FilePath path={`${t.path}:${t.start}`} />
      </span>
    </>
  );
}

/** Where a search without a result stopped: how far each end got, and the calls to look at. */
function TrailView({ trail: t, from, to, onChange, onOpenFile, onOpenFlow }: { trail: Trail } & Pick<PathPageProps, "from" | "to" | "onChange" | "onOpenFile" | "onOpenFlow">) {
  const target = placeLabel(to);
  const more = (n: number) => (n >= TRAIL_MAX ? `more than ${fmtInt(TRAIL_MAX)} functions` : plural(n, "function"));
  // The target is its own only root when nothing calls it.
  const uncalled = t.backward === 1 && t.roots.length === 1;
  const line = (path: string, n: number) => (
    <button type="button" className="link" onClick={() => onOpenFile(path, { line: n })} title={`Open ${path} at line ${n}`}>
      L{n}
    </button>
  );
  return (
    <div className="pp-trail">
      <h3>How far the search got</h3>
      <ul>
        <li>
          From <code>{placeLabel(from)}</code>: calls lead to {more(t.forward)}{t.forward >= TRAIL_MAX ? `. The trail was followed ${plural(t.forwardCalls, "call")} deep before it got that wide.` : `, at most ${plural(t.forwardCalls, "call")} away.`}
        </li>
        {uncalled ? (
          <li>
            Back from <code>{target}</code>: nothing the index knows calls it outside tests. Look for where it is passed along as a value, registered under a name, or loaded with <code>import()</code>.
          </li>
        ) : t.backward > 0 ? (
          <li>
            Back from <code>{target}</code>: {more(t.backward - 1)} lead to it.
            {t.roots.length > 0 && " The trail back ends at these, which nothing known calls:"}
            {t.roots.length > 0 && (
              <ul>
                {t.roots.map((r) => (
                  <li key={targetId(r)}>
                    <Where t={r} onOpenFile={onOpenFile} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ) : (
          <li>
            <code>{target}</code> is too large to search back from.
          </li>
        )}
      </ul>
      {t.stops.length > 0 && (
        <>
          <h3>Where the trail can go on unseen</h3>
          <p className="caption">Functions the search reached that make calls it could not follow. One that names a function on the target's side comes first; then those that wait for such a call, nearest first.</p>
          <ol className="pp-stops">
            {t.stops.map((s) => (
              <li key={targetId(s.target)} className={s.lead ? "lead" : undefined}>
                <div className="pp-name">
                  <span>
                    <Where t={s.target} onOpenFile={onOpenFile} />
                    <span className="caption"> · {s.calls ? `${plural(s.calls, "call")} from the start` : "at the start"}</span>
                  </span>
                  <span className="row-btns">
                    {s.calls > 0 && (
                      <button type="button" className="iso-btn-drill" onClick={() => onChange(from, targetId(s.target))} title="Search for the path from the start to this function">
                        Path to here
                      </button>
                    )}
                    <button type="button" className="iso-btn-drill" onClick={() => onOpenFlow(s.target.path, s.target.name)}>
                      See its flow
                    </button>
                  </span>
                </div>
                {s.lead && (
                  <p>
                    Names <code>{s.lead.target.name}</code> at {line(s.target.path, s.lead.line)} without a call the index can follow. <code>{s.lead.target.name}</code> does lead to <code>{target}</code>.
                  </p>
                )}
                {s.unknown.length > 0 && (
                  <p>
                    Calls with an unknown target:{" "}
                    {s.unknown.map((c, i) => (
                      <span key={`${c.label} ${c.line}`}>
                        {i > 0 && ", "}
                        <code>{c.label.replace(/\s+/g, " ").slice(0, 48)}</code> {line(s.target.path, c.line)}
                      </span>
                    ))}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
