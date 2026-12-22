// How one file's functions call each other: rows of boxes, each function above what it calls.
// The calls are the ones each function's story shows, so this drawing and the stories agree.
// Lines are quiet until a box is pointed at or selected, as on the map. A file with too few
// calls gets sentences instead of a drawing, and what is left out is counted under it.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FnCard } from "../ipc/bindings/FnCard";
import type { FnLink } from "../ipc/bindings/FnLink";
import { fmtInt, plural } from "../lib/format";
import { layoutInside, MIN_LINKS, pickInside, type InsidePick } from "../lib/inside";

export interface InsideProps {
  cards: FnCard[];
  links: FnLink[];
  /** Files of code that use each function from outside. */
  users: ReadonlyMap<string, number>;
  /** The selected card, and the one a relation chip is pointing at. */
  sel: string | null;
  hover: string | null;
  onSelect(name: string | null): void;
  onHover(name: string | null): void;
  /** A call was clicked in the sentence form: show the calling line. */
  onCallLine(caller: string, line: number, other: string): void;
}

/** "2 tests and 1 function with no calls here are not drawn." */
export function leftOut(p: InsidePick, drawn: boolean): string | null {
  const parts = [p.cut ? `${plural(p.cut, "helper")} lower down` : "", p.alone ? `${plural(p.alone, "function")} with no calls to or from the others` : "", p.tests ? plural(p.tests, "test") : ""].filter(Boolean);
  if (!parts.length) return null;
  const n = p.cut + p.alone + p.tests;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `${list} ${n === 1 ? "is" : "are"} not ${drawn ? "drawn" : "listed"}.`;
}

export function Inside({ cards, links, users, sel, hover, onSelect, onHover, onCallLine }: InsideProps) {
  const pick = useMemo(() => pickInside(cards, links, users), [cards, links, users]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth((w) => (Math.abs(w - el.clientWidth) > 1 ? el.clientWidth : w));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pick.links.length >= MIN_LINKS]);
  const [own, setOwn] = useState<string | null>(null);
  const L = useMemo(() => (width > 0 && pick.links.length >= MIN_LINKS ? layoutInside(pick, width) : null), [pick, width]);

  const fns = cards.filter((c) => !c.test).length;
  if (fns < 2) return null;
  const note = leftOut(pick, pick.links.length >= MIN_LINKS);
  const head = (
    <div className="nb-h">
      <h2 id="nb-inside-h">Inside this file</h2>
      <span>{pick.links.length ? `${plural(pick.links.length, "call")} between ${plural(pick.nodes.length, "function")}` : "its functions do not call each other"}</span>
    </div>
  );
  if (pick.links.length < MIN_LINKS)
    return (
      <section className="nb-sec nb-inside" aria-labelledby="nb-inside-h">
        {head}
        {pick.links.length > 0 && (
          <ul className="nb-calls">
            {pick.links.map((l) => (
              <li key={l.from + l.to}>
                <button type="button" className="iso-chip" onClick={() => onSelect(l.from)}>
                  {l.from}
                </button>{" "}
                calls{" "}
                <button type="button" className="iso-chip" onClick={() => onSelect(l.to)}>
                  {l.to}
                </button>{" "}
                <button type="button" className="link-quiet" onClick={() => onCallLine(l.from, l.line, l.to)}>
                  line {l.line}
                </button>
              </li>
            ))}
          </ul>
        )}
        {note && <p className="caption">{note}</p>}
      </section>
    );

  const focus = own ?? hover ?? sel;
  const down = new Set(focus ? pick.links.filter((l) => l.from === focus).map((l) => l.to) : []);
  const up = new Set(focus ? pick.links.filter((l) => l.to === focus).map((l) => l.from) : []);
  const drawn = focus !== null && pick.nodes.some((n) => n.name === focus);
  const byName = new Map(pick.nodes.map((n) => [n.name, n]));
  return (
    <section className="nb-sec nb-inside" aria-labelledby="nb-inside-h">
      {head}
      <div className="nb-draw" ref={box}>
        {L && (
          <svg className={`inside${drawn ? " focused" : ""}`} width={L.width} height={L.height} viewBox={`0 0 ${L.width} ${L.height}`} role="group" aria-label="Calls between the functions of this file">
            <defs>
              {["", "dep", "user"].map((k) => (
                <marker key={k} id={`inside-arrow${k}`} className={`inside-arrow ${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M1,1 L7,4 L1,7 Z" />
                </marker>
              ))}
            </defs>
            <g>
              {L.edges.map((e) => {
                const k = drawn && e.from === focus ? "dep" : drawn && e.to === focus ? "user" : "";
                return <path key={e.from + ">" + e.to} d={e.d} className={`inside-edge ${k}`} markerEnd={`url(#inside-arrow${k})`} />;
              })}
            </g>
            {L.boxes.map((b) => {
              const n = byName.get(b.name)!;
              const k = !drawn ? "" : b.name === focus ? "sel" : down.has(b.name) ? "dep" : up.has(b.name) ? "user" : "dim";
              return (
                <g
                  key={b.name}
                  className={`inside-box ${k}${n.outside ? " outside" : ""}${b.name === sel ? " picked" : ""}`}
                  transform={`translate(${b.x},${b.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${b.name}${n.users ? `, used by ${plural(n.users, "other file")}` : ""}`}
                  aria-pressed={b.name === sel}
                  onPointerEnter={() => {
                    setOwn(b.name);
                    onHover(b.name);
                  }}
                  onPointerLeave={() => {
                    setOwn(null);
                    onHover(null);
                  }}
                  onClick={() => onSelect(b.name === sel ? null : b.name)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelect(b.name === sel ? null : b.name);
                    }
                  }}
                >
                  <title>{`${b.name}${n.users ? ` · used by ${plural(n.users, "other file")}` : n.outside ? " · exported" : ""}`}</title>
                  <rect className="box" width={b.w} height={b.h} rx={5} />
                  {n.outside && <rect className="stripe" width={3} height={b.h} rx={1.5} />}
                  <text x={10} y={b.h / 2 + 4}>
                    {b.label}
                  </text>
                  {n.users > 0 && (
                    <text className="badge" x={b.w - 7} y={b.h / 2 + 4} textAnchor="end">
                      {fmtInt(n.users)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <p className="caption nb-key">
        Each function sits above what it calls. <span className="key-stripe" aria-hidden="true" /> exported or used from other files, with the number of files that use it. {note}
      </p>
    </section>
  );
}
