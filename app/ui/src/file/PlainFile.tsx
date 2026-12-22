// Outline-tier and text-tier files: the whole file in Monaco, with the file's neighbourhood
// (what it is for, who uses it, what it depends on), an outline list, and a sentence saying
// why there are no function cards or stories.
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FileView } from "../ipc/bindings/FileView";
import { lineRange, plural } from "../lib/format";
import type { CodeContext } from "../editor/EditorHost";
import { CodeView } from "../editor/CodeView";
import { AiMark, Eyebrow, RichText } from "../components/ui";
import { FileHeader } from "./FileHeader";
import { AiLine } from "../components/AiLine";
import type { FileAi } from "../lib/aiRuns";
import { getPrefs, subscribePrefs } from "../lib/prefs";
import { Neighbourhood } from "./Neighbourhood";
import { Splitter, initialSplit } from "./Splitter";
import "./file.css";

export function tierSentence(view: FileView): string {
  if (view.tier === "outline")
    return `${view.langLabel} is in the outline tier: Isoline reads its symbols and imports from the grammar's tags query, so there are no function cards and no stories of what its functions call, and links to other files are less certain.`;
  return `${view.langLabel} is in the text tier: the file is not parsed, so there is no outline and no calls. You get highlighting, search, and the files that import it.`;
}

export function PlainFile({ view, focusLine, onOpenFile, ai, onOpenAi, onSummarize }: { view: FileView; focusLine?: number | null; onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void; ai: FileAi; onOpenAi(): void; onSummarize(): void }) {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs);
  const [reveal, setReveal] = useState<{ line: number; n: number } | null>(focusLine ? { line: focusLine, n: 0 } : null);
  const [split] = useState(initialSplit);
  const [why, setWhy] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const show = (line: number) => setReveal((r) => ({ line, n: (r?.n ?? 0) + 1 }));
  const context = useMemo<CodeContext>(
    () => ({
      path: view.path,
      cards: new Map(),
      syms: new Map(),
      types: new Map(),
      outline: new Map(view.outline.map((o) => [o.name.split(".").pop()!, { start: o.start, end: o.end, kind: o.kind }])),
    }),
    [view],
  );
  return (
    <div className="workbench plain">
      <FileHeader view={view} />
      <div className="main" ref={mainRef} style={{ ["--left" as string]: Math.min(split, 36) + "%" }}>
        <div className="pane-left">
          <div className="inner">
            <section className="overview tier-note">
              {view.overview && (
                <p>
                  <RichText text={view.overview.text} />
                  <AiMark model={view.overview.model} />
                </p>
              )}
              <AiLine ai={ai} hidden={prefs.aiNoticeHidden} onOpenAi={onOpenAi} onSummarize={onSummarize} />
              <Eyebrow>{view.tier === "outline" ? "Outline tier" : "Text tier"}</Eyebrow>
              <p>
                {view.tier === "outline" ? "No function cards or stories for this language: its calls are not followed." : "This file is not parsed: no outline and no calls."}{" "}
                <button type="button" className="link-quiet" aria-expanded={why} onClick={() => setWhy(!why)}>
                  Why ›
                </button>
              </p>
              {why && <p className="muted">{tierSentence(view)}</p>}
            </section>
            <Neighbourhood view={view} compact onOpenFile={onOpenFile} onReveal={show} onSymbol={(_, line) => line && show(line)} />
            {view.tier === "outline" && (
              <section className="outline-list" aria-label="Outline">
                <div className="group-h">
                  <h2>Outline</h2>
                  <span>{plural(view.outline.length, "symbol")}</span>
                </div>
                {view.outline.length ? (
                  <ul>
                    {view.outline.map((o) => (
                      <li key={o.name + o.start} style={{ paddingLeft: o.depth * 18 }}>
                        <button type="button" className="outline-item" onClick={() => show(o.start)}>
                          <span className="okind">{o.kind}</span>
                          <code>{o.name}</code>
                          <span className="iso-lines">{lineRange(o.start, o.end)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">The tags query found no symbols in this file.</p>
                )}
              </section>
            )}
          </div>
        </div>
        <Splitter target={mainRef} />
        <div className="pane-right whole-file">
          <CodeView key={view.path} path={view.path} fit={false} context={context} stepLine={reveal?.line ?? null} stepNonce={reveal?.n ?? 0} ariaLabel={`${view.name}, whole file`} />
        </div>
      </div>
    </div>
  );
}
