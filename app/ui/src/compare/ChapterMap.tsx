// The small diagram at the top of a chapter: its changed symbols and the calls between them,
// callers above what they call. A symbol opens its diff; a warning opens the unchanged callers.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Chapter } from "../ipc/bindings/Chapter";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import type { ImpactItem } from "../ipc/bindings/ImpactItem";
import { breaksCallers } from "../lib/chapters";
import { layoutChapter, NODE_H } from "../lib/chapterGraph";
import { basename, plural } from "../lib/format";
import { usePeek } from "../components/Peek";
import { SymbolMark } from "./FileList";
import { ImpactCallers } from "./ImpactCallers";

let ctx: CanvasRenderingContext2D | null = null;
const measure = (t: string) => {
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return t.length * 7.2;
  ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
  return ctx.measureText(t).width;
};
const WORD = { added: "Added", modified: "Changed", deleted: "Deleted", renamed: "Renamed" } as const;
const REST_SHOWN = 10;

export function ChapterMap({ chapter, impactOf, onSymbol, onOpenFile }: { chapter: Chapter; impactOf(s: ChapterSymbol): ImpactItem | null; onSymbol(s: ChapterSymbol): void; onOpenFile(path: string, line?: number | null): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [allRest, setAllRest] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const peek = usePeek();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const g = useMemo(() => layoutChapter(chapter.symbols, chapter.links, Math.min(width || 700, 1000), measure), [chapter, width]);
  const warned = useMemo(() => chapter.symbols.filter(breaksCallers), [chapter]);
  const tests = chapter.symbols.filter((s) => s.test).length;
  const drawnTests = g.nodes.some((n) => n.sym.test);
  const anyNew = g.edges.some((e) => e.link.added);
  const anyOld = g.edges.some((e) => !e.link.added);
  const rest = allRest ? g.rest : g.rest.slice(0, REST_SHOWN);
  if (chapter.symbols.length === 0) return <div ref={box} hidden />;

  const toggle = (id: string) => setOpen((o) => (o === id ? null : id));
  return (
    <section className="chm" aria-label="Changed symbols" ref={box}>
      {g.nodes.length > 0 && width > 0 && (
        <>
          <svg className="chm-svg" viewBox={`0 0 ${g.width} ${g.height}`} width={g.width} height={g.height} role="group" aria-label={`${plural(g.nodes.length, "changed symbol")} and ${plural(g.edges.length, "call")} between them`}>
            <defs>
              {["new", "old"].map((k) => (
                <marker key={k} id={`chm-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0,0.5 L8,4 L0,7.5 z" className={`chm-head ${k}`} />
                </marker>
              ))}
            </defs>
            {[...g.edges]
              .sort((a, b) => Number(a.link.added) - Number(b.link.added))
              .map((e) => (
                <path key={e.link.from + ">" + e.link.to} d={e.d} className={`chm-edge ${e.link.added ? "new" : "old"}`} markerEnd={`url(#chm-${e.link.added ? "new" : "old"})`} />
              ))}
            {g.nodes.map(({ sym, label, sub, x, y, w }) => {
              const warn = breaksCallers(sym);
              const bind = peek.bind(() => ({
                kind: "text",
                title: sym.name,
                body: (
                  <>
                    <div>
                      {WORD[sym.change]}
                      {sym.signatureChanged ? ", with a new signature" : ""}
                      {sym.outsideCallers > 0 ? `. ${plural(sym.outsideCallers, "unchanged file")} ${sym.outsideCallers === 1 ? "calls" : "call"} it.` : "."}
                    </div>
                    <code className="muted">
                      {sym.path}:{sym.line}
                    </code>
                  </>
                ),
              }));
              return (
                <g key={sym.id} transform={`translate(${x},${y})`} className={`chm-node c-${sym.change}`}>
                  <g
                    role="button"
                    tabIndex={0}
                    className="chm-hit"
                    aria-label={`${sym.name}, ${WORD[sym.change].toLowerCase()}, in ${basename(sym.path)}. Show its diff`}
                    {...bind}
                    onClick={() => onSymbol(sym)}
                    onKeyDown={(e) => {
                      bind.onKeyDown(e);
                      if (e.key === "Enter" || e.key === " ") (e.preventDefault(), onSymbol(sym));
                    }}
                  >
                    <rect className="chm-box" width={w} height={NODE_H} rx={7} />
                    <rect className="chm-bar" x={0} y={8} width={3} height={NODE_H - 16} rx={1.5} />
                    <text x={12} y={16} className="chm-name">
                      {label}
                    </text>
                    <text x={12} y={30} className="chm-sub">
                      {sub}
                    </text>
                  </g>
                  {warn && (
                    <g role="button" tabIndex={0} className="chm-warn" transform={`translate(${w - 40},6)`} aria-label={`${plural(sym.outsideCallers, "unchanged file")} still ${sym.outsideCallers === 1 ? "calls" : "call"} ${sym.name}`} aria-expanded={open === sym.id} onClick={() => toggle(sym.id)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(sym.id))}>
                      <rect width={34} height={16} rx={4} />
                      <text x={17} y={12} textAnchor="middle">
                        ! {sym.outsideCallers > 99 ? "99+" : sym.outsideCallers}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
          <div className="chm-legend caption">
            <span>Arrows point to what is called.</span>
            {anyNew && (
              <span>
                <i className="new" /> new call
              </span>
            )}
            {anyOld && (
              <span>
                <i className="old" /> existing call
              </span>
            )}
          </div>
        </>
      )}
      {warned.length > 0 && (
        <ul className="chm-warned">
          {warned.map((s) => {
            const it = impactOf(s);
            const on = open === s.id;
            return (
              <li key={s.id}>
                <button type="button" className="chm-wbtn" aria-expanded={on} onClick={() => toggle(s.id)}>
                  <span className="iso-note-ic" aria-hidden="true">
                    !
                  </span>
                  <span>
                    <code>{s.name}</code> {s.change === "deleted" ? "was deleted" : "has a new signature"}, and {plural(s.outsideCallers, "unchanged file")} still {s.outsideCallers === 1 ? "uses" : "use"} it.
                  </span>
                  <span className="chm-more">{on ? "Hide" : "Show"}</span>
                </button>
                {on && (
                  <div className="chm-callers">
                    {it?.signatureBefore && it.signatureAfter && (
                      <div className="sig-diff">
                        <code className="c-del">{it.signatureBefore}</code>
                        <code className="c-add">{it.signatureAfter}</code>
                      </div>
                    )}
                    {it ? <ImpactCallers callers={it.callers} total={it.callerFiles} byImport={it.byImport} onOpenFile={onOpenFile} /> : <span className="caption">The comparison lists callers for its first 200 symbols only. Open the file to see who calls this one.</span>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {(g.rest.length > 0 || (tests > 0 && !drawnTests)) && (
        <div className="chm-rest">
          <span className="caption">{g.nodes.length ? "Also changed" : "Changed"}</span>
          {rest.map((s) => (
            <button key={s.id} type="button" className={`diff-sym c-${s.change}`} onClick={() => onSymbol(s)} title={`${WORD[s.change]} in ${s.path}`}>
              <SymbolMark change={s.change} />
              <code>{s.name}</code>
            </button>
          ))}
          {g.rest.length > REST_SHOWN && (
            <button type="button" className="link-quiet" onClick={() => setAllRest(!allRest)}>
              {allRest ? "Show fewer" : `+ ${g.rest.length - REST_SHOWN} more`}
            </button>
          )}
          {tests > 0 && !drawnTests && g.rest.every((s) => !s.test) && <span className="caption">{g.rest.length > 0 ? "and " : ""}{plural(tests, "test function")}</span>}
        </div>
      )}
    </section>
  );
}
