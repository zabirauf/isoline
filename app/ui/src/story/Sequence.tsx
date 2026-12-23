// The sequence diagram on screen: participants stay at the top, only the rows in view are drawn,
// and the arrow keys walk through the calls. Participants move by drag or with Alt and an arrow.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HEAD_H, isStep, layoutSequence, rowsIn, wrapName, type PlacedRow, type Sequence as Seq } from "../lib/storySeq";
import { SequenceSvg, partTitle } from "./SequenceSvg";
import { SCREEN } from "./paint";

export interface SequenceProps {
  seq: Seq;
  /** Where the reader left it. */
  startAt: { top: number; left: number } | null;
  name: (id: string) => string;
  current: string | null;
  lit: (r: PlacedRow) => boolean;
  litPart: (id: string) => boolean;
  dim: boolean;
  busy: string | null;
  hiddenParts: ReadonlySet<string>;
  foldedParts: ReadonlySet<string>;
  onSelect(rowId: string): void;
  onToggle(rowId: string, open?: boolean): void;
  onPart(id: string): void;
  onOrder(ids: string[]): void;
  onOpenCode(rowId: string): void;
  onClear(): void;
}

const OVERSCAN = 400;

export function Sequence(p: SequenceProps) {
  const { seq } = p;
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 600 });
  // Rounded to half a screen, so scrolling redraws rarely.
  const [at, setAt] = useState(0);
  const [drag, setDrag] = useState<{ id: string; dx: number; to: number } | null>(null);

  useLayoutEffect(() => {
    const el = box.current!;
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => layoutSequence(seq, size.w), [seq, size.w]);
  const top = at - OVERSCAN;
  const bottom = at + size.h + OVERSCAN;
  const [from, to] = rowsIn(layout.rows, top, bottom);
  const steps = useMemo(() => layout.rows.filter(isStep), [layout]);

  const startAt = useRef(p.startAt);
  // Bring the current row into view when the keyboard or another drawing moved it.
  useLayoutEffect(() => {
    const el = box.current;
    const r = p.current ? layout.rows.find((x) => x.id === p.current) : null;
    if (el && size.w && startAt.current) {
      el.scrollTop = startAt.current.top;
      el.scrollLeft = startAt.current.left;
      startAt.current = null;
      return;
    }
    if (!el || !r || !size.w) return;
    const y = r.y + HEAD_H;
    if (y < el.scrollTop + HEAD_H + 8) el.scrollTop = Math.max(0, y - HEAD_H - 60);
    else if (y + r.h > el.scrollTop + el.clientHeight - 8) el.scrollTop = y + r.h - el.clientHeight + 60;
  }, [p.current, layout, size.w]);

  useEffect(() => {
    // Another story: start from the top.
    setAt(Math.floor((box.current?.scrollTop ?? 0) / 200) * 200);
  }, [layout]);

  // The keys work at once, unless the reader is busy elsewhere.
  useEffect(() => {
    if (document.activeElement === document.body) svg.current?.focus({ preventScroll: true });
  }, []);

  const move = (d: 1 | -1) => {
    // With nothing selected the pane already shows the start, so go on from there.
    const i = Math.max(0, steps.findIndex((r) => r.id === p.current));
    const next = steps[Math.min(steps.length - 1, Math.max(0, i + d))];
    if (next) p.onSelect(next.id);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = steps.find((r) => r.id === p.current);
    const act: Record<string, () => void> = {
      ArrowDown: () => move(1),
      j: () => move(1),
      ArrowUp: () => move(-1),
      k: () => move(-1),
      ArrowRight: () => (cur?.openable && !cur.open ? p.onToggle(cur.id, true) : move(1)),
      l: () => (cur?.openable && !cur.open ? p.onToggle(cur.id, true) : move(1)),
      ArrowLeft: () => left(cur),
      h: () => left(cur),
      Home: () => steps[0] && p.onSelect(steps[0].id),
      End: () => steps.length && p.onSelect(steps[steps.length - 1].id),
      Enter: () => cur && p.onOpenCode(cur.id),
      Escape: p.onClear,
    };
    const f = act[e.key];
    if (!f) return;
    e.preventDefault();
    // j and k also move through files, app-wide.
    e.stopPropagation();
    f();
  };
  /** Folds an open row, else goes to the row it is inside. */
  const left = (cur: PlacedRow | undefined) => {
    if (!cur) return;
    if (cur.openable && cur.open) return p.onToggle(cur.id, false);
    const i = steps.indexOf(cur);
    for (let k = i - 1; k >= 0; k--) {
      const r = steps[k];
      if (r.depth < cur.depth || (r.k === "frame" && r.open && r.nest < cur.nest)) return p.onSelect(r.id);
    }
  };

  const onClick = (e: React.MouseEvent) => {
    const el = e.target as Element;
    const t = el.closest<SVGElement>("[data-toggle]");
    if (t) return p.onToggle(t.dataset.toggle!);
    const r = el.closest<SVGElement>("[data-row]");
    if (r) p.onSelect(r.dataset.row!);
  };

  // ---------- participants ----------
  const startDrag = (id: string) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const x0 = e.clientX;
    const i = seq.parts.indexOf(id);
    let moved = false;
    let target = i;
    const mv = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved && Math.abs(dx) < 5) return;
      if (!moved) el.setPointerCapture(e.pointerId);
      moved = true;
      target = Math.min(seq.parts.length - 1, Math.max(0, i + Math.round(dx / layout.gap)));
      setDrag({ id, dx, to: target });
    };
    const up = () => {
      el.removeEventListener("pointermove", mv);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDrag(null);
      if (!moved) return;
      // The click that ends a drag is not a selection.
      el.addEventListener("click", (c) => c.stopPropagation(), { once: true, capture: true });
      if (target !== i) p.onOrder(reorder(seq.parts, i, target));
    };
    el.addEventListener("pointermove", mv);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const partKey = (id: string) => (e: React.KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const i = seq.parts.indexOf(id);
    const j = i + (e.key === "ArrowLeft" ? -1 : 1);
    if (j >= 0 && j < seq.parts.length) p.onOrder(reorder(seq.parts, i, j));
  };

  const chars = Math.floor((layout.headW - 14) / 6.9);
  return (
    <div className="sq" ref={box} onScroll={(e) => setAt(Math.floor(e.currentTarget.scrollTop / 200) * 200)}>
      <div className="sq-heads" style={{ width: layout.width, height: HEAD_H }}>
        {seq.parts.map((id) => {
          const d = drag?.id === id ? drag : null;
          return (
            <button
              key={id}
              type="button"
              className={`sq-head${id.startsWith("pk:") ? " ext" : ""}${p.litPart(id) ? " on" : ""}${d ? " drag" : ""}${p.hiddenParts.has(id) ? " ghost" : ""}${p.foldedParts.has(id) ? " folded" : ""}`}
              style={{ left: layout.x.get(id)! - layout.headW / 2, width: layout.headW, transform: d ? `translateX(${d.dx}px)` : undefined }}
              title={`${partTitle(id)}\nDrag to move, or Alt and an arrow key`}
              aria-label={`${p.name(id)}, participant ${seq.parts.indexOf(id) + 1} of ${seq.parts.length}${p.foldedParts.has(id) ? ", folded" : ""}`}
              onPointerDown={startDrag(id)}
              onKeyDown={partKey(id)}
              onClick={() => p.onPart(id)}
            >
              {wrapName(p.name(id), chars).map((t, i) => (
                <span key={i}>{t}</span>
              ))}
            </button>
          );
        })}
        {drag && <div className="sq-drop" style={{ left: layout.x.get(seq.parts[drag.to])! - layout.headW / 2 - 4, width: layout.headW + 8 }} />}
      </div>
      <svg
        ref={svg}
        className="sq-svg"
        width={layout.width}
        height={layout.height}
        tabIndex={0}
        role="listbox"
        aria-label="Calls in order. Up and down move, right opens a call, left folds it, Enter opens the file."
        aria-activedescendant={p.current ? "sq-current" : undefined}
        onKeyDown={onKey}
        onClick={onClick}
        onDoubleClick={(e) => {
          const r = (e.target as Element).closest<SVGElement>("[data-row]");
          if (r && !(e.target as Element).closest("[data-toggle]")) p.onToggle(r.dataset.row!);
        }}
      >
        {size.w > 0 && <SequenceSvg layout={layout} parts={seq.parts} from={from} to={to} top={top} bottom={bottom} paint={SCREEN} current={p.current} lit={p.lit} dim={p.dim} busy={p.busy} />}
        <Current row={steps.find((r) => r.id === p.current) ?? null} at={steps.findIndex((r) => r.id === p.current) + 1} of={steps.length} />
      </svg>
    </div>
  );
}

/** What a screen reader says for the current row. */
function Current({ row, at, of }: { row: PlacedRow | null; at: number; of: number }) {
  if (!row) return null;
  return <g id="sq-current" role="option" aria-selected="true" aria-posinset={at} aria-setsize={of} aria-label={`${row.op ? `${row.op} ` : ""}${row.text}${row.sub ? `, ${row.sub}` : ""}, line ${row.line}${row.openable ? (row.open ? ", open" : ", folded") : ""}`} />;
}

export function reorder(ids: string[], from: number, to: number): string[] {
  const out = [...ids];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}
