// A file whose calls are not followed (configuration, prose, languages without full support):
// the text on the left, what is known about it on the right.
import { useEffect, useMemo, useRef, useState } from "react";
import type { FileView } from "../ipc/bindings/FileView";
import { lineRange } from "../lib/format";
import type { FileAi } from "../lib/aiRuns";
import { scrollBack, useKeep, type Slot } from "../lib/kept";
import type { CodeContext } from "../editor/EditorHost";
import { CodeView } from "../editor/CodeView";
import { SideSplit, useSide } from "../story/SideSplit";
import { FileAbout } from "./FileAbout";
import { Neighbourhood } from "./Neighbourhood";
import "./file.css";

interface Kept {
  line: number | null;
  scroll: number;
}

export function PlainFile({ view, slot, focusLine, onOpenFile, ai, onOpenAi, onSummarize }: { view: FileView; slot: Slot; focusLine?: number | null; onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void; ai: FileAi; onOpenAi(): void; onSummarize(): void }) {
  const kept = slot.kept as Kept | null;
  const [reveal, setReveal] = useState<{ line: number; n: number } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const side = useSide(page, "isoline.file.side", 40);
  const show = (line: number) => setReveal((r) => ({ line, n: (r?.n ?? 0) + 1 }));
  useKeep(slot, (): Kept => ({ line: reveal?.line ?? null, scroll: panel.current?.scrollTop ?? 0 }));
  useEffect(() => {
    const line = kept ? kept.line : focusLine;
    if (line) show(line);
    if (kept) scrollBack(panel.current, kept.scroll);
  }, [slot.id]);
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
    <div className={`split ${side.below ? "below" : "beside"}`} ref={page} style={side.style}>
      <div className="f-main">
        <CodeView path={view.path} fit={false} context={context} stepLine={reveal?.line ?? null} stepNonce={reveal?.n ?? 0} ariaLabel={`${view.name}, whole file`} />
      </div>
      <SideSplit side={side} label="Resize the panel" />
      <aside className="f-side" ref={panel} aria-label="About this file">
        <div className="side-sec">
          <FileAbout view={view} ai={ai} onOpenAi={onOpenAi} onSummarize={onSummarize} onReveal={show} />
          {view.outline.length > 0 && (
            <section aria-labelledby="ol-h">
              <h3 id="ol-h">In this file</h3>
              <ul className="outline">
                {view.outline.map((o) => (
                  <li key={o.name + o.start} style={{ paddingLeft: o.depth * 16 }}>
                    <button type="button" onClick={() => show(o.start)}>
                      <code>{o.name}</code>
                      <span className="caption">
                        {o.kind}, {lineRange(o.start, o.end)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Neighbourhood view={view} compact onOpenFile={onOpenFile} onReveal={show} onSymbol={(_, line) => line && show(line)} />
        </div>
      </aside>
    </div>
  );
}
