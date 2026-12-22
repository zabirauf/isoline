// The pane beside the drawing: how wide it is, whether it is open, and the divider. On a narrow
// page it goes below the drawing instead, where code still has a readable width.
import { useCallback, useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from "react";

const KEY = "isoline.story.side";
const NARROW = 780;

interface Stored {
  open: boolean;
  /** Share of the page, in percent. */
  size: number;
}

export interface Side {
  open: boolean;
  below: boolean;
  size: number;
  style: CSSProperties;
  show(): void;
  hide(): void;
  setSize(pct: number): void;
}

function read(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Stored> | null;
    if (v && typeof v.size === "number" && v.size >= 20 && v.size <= 70) return { open: v.open !== false, size: v.size };
  } catch {
    /* storage unavailable */
  }
  return { open: true, size: 36 };
}

export function useSide(page: RefObject<HTMLElement | null>): Side {
  const [s, set] = useState(read);
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const el = page.current;
    if (!el) return;
    const look = () => setBelow(el.clientWidth < NARROW);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [page]);
  const put = useCallback((patch: Partial<Stored>) => {
    set((old) => {
      const next = { ...old, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);
  const show = useCallback(() => put({ open: true }), [put]);
  const hide = useCallback(() => put({ open: false }), [put]);
  const setSize = useCallback((pct: number) => put({ size: Math.min(70, Math.max(20, pct)) }), [put]);
  return useMemo(() => ({ open: s.open, below, size: s.size, style: { ["--side-size" as string]: `${s.size}%` }, show, hide, setSize }), [s, below, show, hide, setSize]);
}

export function SideSplit({ side }: { side: Side }) {
  return (
    <div
      className="splitter st-split"
      role="separator"
      aria-orientation={side.below ? "horizontal" : "vertical"}
      aria-label="Resize the code pane"
      aria-valuenow={Math.round(side.size)}
      tabIndex={0}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        const box = el.parentElement!.getBoundingClientRect();
        el.setPointerCapture(e.pointerId);
        el.classList.add("drag");
        const mv = (ev: PointerEvent) => side.setSize(side.below ? ((box.bottom - ev.clientY) / box.height) * 100 : ((box.right - ev.clientX) / box.width) * 100);
        const up = () => {
          el.classList.remove("drag");
          el.removeEventListener("pointermove", mv);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", mv);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onKeyDown={(e) => {
        const d = { ArrowLeft: 3, ArrowUp: 3, ArrowRight: -3, ArrowDown: -3 }[e.key];
        if (!d) return;
        e.preventDefault();
        side.setSize(side.size + d);
      }}
    >
      <button type="button" className="st-hide" aria-label="Hide the code pane" title="Hide the code pane" onPointerDown={(e) => e.stopPropagation()} onClick={side.hide}>
        ×
      </button>
    </div>
  );
}
