// How one place reaches another: the call paths between them, shortest first, as a chain with
// the line of the call at every step.
import "./story.css";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, cachedSource } from "../ipc/api";
import type { CallPath } from "../ipc/bindings/CallPath";
import type { PathSearch } from "../ipc/bindings/PathSearch";
import type { PathStep } from "../ipc/bindings/PathStep";
import { FilePath } from "../components/ui";
import { fmtInt, plural } from "../lib/format";
import { highlightLines } from "../lib/hl";
import { foldedMiddle, parsePlace, pathWords, placeLabel, placesFor, type Place } from "../lib/storyPaths";
import { firstSentence } from "../lib/storyTree";

export interface PathPageProps {
  from: string;
  to: string;
  onChange(from: string, to: string): void;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenStory(path: string, unit: string): void;
  onClose(): void;
}

const LIMIT = 6;

export function PathPage({ from, to, onChange, onOpenFile, onOpenStory, onClose }: PathPageProps) {
  const [found, setFound] = useState<PathSearch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [again, setAgain] = useState(0);
  useEffect(() => {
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
  }, [from, to, again]);
  const path = found?.paths[pick] ?? null;
  return (
    <section className="story" aria-label="Call paths">
      <header className="st-head">
        <div className="st-title">
          <h1 className="display-heading">How one place reaches another</h1>
          <span className="st-spring" />
          <button type="button" className="iso-btn quiet" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="pp-ask">
          <PlaceInput label="From" value={from} onPick={(id) => onChange(id, to)} />
          <button type="button" className="iso-btn quiet pp-swap" disabled={!from && !to} onClick={() => onChange(to, from)} title="Search the other way around">
            Swap
          </button>
          <PlaceInput label="To" value={to} onPick={(id) => onChange(from, id)} />
        </div>
      </header>
      <div className="pp-body">
        {!from || !to ? (
          <div className="st-empty">
            <h2 className="display-heading">Pick two places</h2>
            <p>Each can be a function, a file or a folder. You get the calls that lead from the first to the second, shortest first.</p>
          </div>
        ) : error ? (
          <div className="st-empty">
            <h2 className="display-heading">The search did not work</h2>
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
          <div className="st-empty">
            <h2 className="display-heading">No call path found</h2>
            <p>
              No known call leads from <code>{placeLabel(from)}</code> to <code>{placeLabel(to)}</code>. {plural(found.visited, "function")} searched{found.truncated ? "; the search stopped at its limit, so there can still be one" : ""}.
            </p>
            <p>There can still be a way the index does not see: a callback, an event, a value passed around, or a call to a method whose type is not known.</p>
            <button type="button" className="iso-btn" onClick={() => onChange(to, from)}>
              Search the other way around
            </button>
          </div>
        ) : (
          <div className="pp-found">
            <nav className="pp-list" aria-label="Paths found">
              <div className="eyebrow">
                {plural(found.paths.length, "path")}, shortest first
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
                Possible calls read from the source, not a recorded run. Each path goes through different functions: ways that share one are shown once. {fmtInt(found.visited)} functions searched
                {found.truncated ? "; the search stopped at its limit, so there can be more" : ""}
                {found.paths.length >= LIMIT ? `; the ${LIMIT} shortest are shown` : ""}.
              </p>
            </nav>
            <Chain key={pick} path={path} onOpenFile={onOpenFile} onOpenStory={onOpenStory} />
          </div>
        )}
      </div>
    </section>
  );
}

function Chain({ path, onOpenFile, onOpenStory }: { path: CallPath } & Pick<PathPageProps, "onOpenFile" | "onOpenStory">) {
  const [all, setAll] = useState(false);
  const fold = all ? null : foldedMiddle(path.steps.length);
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
                <button type="button" className="iso-btn-drill" onClick={() => onOpenStory(s.target.path, s.target.name)}>
                  Its story ›
                </button>
              </div>
              <div className="caption">
                <FilePath path={`${s.target.path}:${s.target.start}`} />
              </div>
              {s.target.doc && <p>{firstSentence(s.target.doc)}</p>}
            </div>
          </li>
        );
      })}
    </ol>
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
  // A method found by its name alone; a function is matched by its import too.
  const likely = step.confidence !== "exact" && !!step.target.owner;
  return (
    <div className={`pp-call${likely ? " likely" : ""}`}>
      <button type="button" onClick={() => onOpenFile(path, { line })} title={`Open ${path} at line ${line}`}>
        <span className="ln">L{line}</span>
        <code>{text === null ? "" : highlightLines([text])[0].map((t, i) => <span key={i} className={`hl-${t.kind}`}>{t.text}</span>)}</code>
      </button>
      {likely && <span className="caption">likely: matched by name</span>}
    </div>
  );
}

/** Picks a function, file or folder by search. What is typed can also be a path as it is. */
function PlaceInput({ label, value, onPick }: { label: string; value: string; onPick(id: string): void }) {
  const [text, setText] = useState<string | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const id = useId();
  const typing = text !== null && text.trim() !== "";
  useEffect(() => {
    const q = text?.trim() ?? "";
    const mine = ++seq.current;
    if (!q) {
      setPlaces([]);
      return;
    }
    const t = setTimeout(() => {
      api.search(parsePlace(q).name ?? q, 30).then(
        (h) => {
          if (seq.current !== mine) return;
          setPlaces(placesFor(h, q));
          setActive(0);
        },
        () => seq.current === mine && setPlaces([]),
      );
    }, 90);
    return () => clearTimeout(t);
  }, [text]);
  const pick = useCallback(
    (x: string) => {
      setText(null);
      onPick(x);
    },
    [onPick],
  );
  const { path, name } = parsePlace(value);
  return (
    <div className="pp-input">
      <label className="caption" htmlFor={id}>
        {label}
      </label>
      <div className="searchbox">
        <input
          id={id}
          className="iso-search top-search"
          role="combobox"
          aria-expanded={typing}
          aria-controls={`${id}-list`}
          aria-activedescendant={typing && places[active] ? `${id}-${active}` : undefined}
          placeholder="A function, file or folder"
          value={text ?? placeLabel(value)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setTimeout(() => setText(null), 150)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(places.length - 1, a + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
            else if (e.key === "Enter" && typing) (e.preventDefault(), pick(places[active]?.id ?? text!.trim()), e.currentTarget.blur());
            else if (e.key === "Escape") (e.stopPropagation(), setText(null), e.currentTarget.blur());
          }}
        />
        {typing && (
          <ul className="search-pop" id={`${id}-list`} role="listbox" aria-label={`${label}: matches`}>
            {!places.length && <li className="muted empty">No function, file or folder matches “{text!.trim()}”.</li>}
            {places.map((p, i) => (
              <li key={p.id} id={`${id}-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => pick(p.id)}>
                <span className="hk">{p.kind === "symbol" ? "function" : p.kind}</span>
                <code className="hn">{p.name}</code>
                <span className="hp">{p.path}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <span className="caption pp-where" title={value}>
        {value ? (name ? path : path.includes(".") ? "file" : "folder") : "\u00a0"}
      </span>
    </div>
  );
}
