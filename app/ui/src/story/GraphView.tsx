// The data-flow and architecture drawings on screen: scrolling, zoom and selection.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GLink, GNode, Graph } from "../lib/storyGraph";
import { GraphSvg } from "./GraphSvg";
import { SCREEN } from "./paint";

export interface GraphViewProps {
  kind: "dataflow" | "architecture";
  /** Lays the drawing out for a width, before zoom. */
  build(width: number): Graph;
  name: (id: string) => string;
  rootId: string;
  litLink: (l: GLink) => boolean;
  litNode: (n: GNode) => boolean;
  dim: boolean;
  /** Null fits the width. */
  zoom: number | null;
  onZoom(z: number | null): void;
  /** Where the reader left it. */
  startAt: { top: number; left: number } | null;
  onLink(l: GLink): void;
  onNode(n: GNode): void;
  onClear(): void;
}

const ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.15, 1.3, 1.5];

export function GraphView(p: GraphViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const { zoom, onZoom: setZoom } = p;
  const startAt = useRef(p.startAt);
  useLayoutEffect(() => {
    const el = box.current!;
    const read = () => setW(el.clientWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const graph = useMemo(() => (w ? p.build(w) : null), [p.build, w]);
  // Wide drawings start smaller, never so small that the names stop being readable.
  const fit = graph ? Math.max(0.88, Math.min(1, (w - 4) / graph.width)) : 1;
  const z = zoom ?? fit;
  const step = (d: 1 | -1) => setZoom(d > 0 ? (ZOOMS.find((x) => x > z + 0.01) ?? 1.5) : ([...ZOOMS].reverse().find((x) => x < z - 0.01) ?? 0.5));

  // Tab reaches boxes and arrows in reading order.
  const items = useMemo(() => (graph ? [...graph.nodes.filter((n) => n.kind !== "caller").map((n) => ({ id: n.id, n, l: null as GLink | null })), ...graph.links.map((l) => ({ id: l.id, n: null as GNode | null, l }))] : []), [graph]);
  const on = items.findIndex((i) => (i.n ? p.litNode(i.n) : p.litLink(i.l!)));

  const bright = graph?.links.filter(p.litLink) ?? [];
  const only = bright.length === 1 ? bright[0].id : null;

  useLayoutEffect(() => {
    // Keep what is selected in view when the drawing changes under it.
    const el = box.current;
    const hit = graph?.nodes.find(p.litNode);
    if (el && graph && startAt.current) {
      el.scrollTop = startAt.current.top;
      el.scrollLeft = startAt.current.left;
      startAt.current = null;
      return;
    }
    if (!el || !hit) return;
    const y = hit.y * z;
    if (y < el.scrollTop || y + hit.h * z > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - el.clientHeight / 3);
  }, [graph, p.kind]);

  const go = (d: 1 | -1) => {
    if (!items.length) return;
    const next = items[(Math.max(on, d > 0 ? -1 : 0) + d + items.length) % items.length];
    if (next.n) p.onNode(next.n);
    else p.onLink(next.l!);
  };
  return (
    <div className="sg-wrap">
      <div className="sg" ref={box}>
        {graph && (
          <svg
            className="sg-svg"
            width={Math.max(graph.width * z, w)}
            height={graph.height * z}
            tabIndex={0}
            role="group"
            aria-label={p.kind === "dataflow" ? "Data flow. Arrow keys move between boxes and arrows." : "Architecture. Arrow keys move between boxes and links."}
            onKeyDown={(e) => {
              if (e.metaKey || e.ctrlKey || e.altKey) return;
              const d = { ArrowDown: 1, ArrowRight: 1, j: 1, ArrowUp: -1, ArrowLeft: -1, k: -1 }[e.key] as 1 | -1 | undefined;
              if (d) {
                e.preventDefault();
                e.stopPropagation();
                go(d);
              } else if (e.key === "Escape") p.onClear();
            }}
            onClick={(e) => {
              const el = (e.target as Element).closest<SVGElement>("[data-node],[data-link]");
              if (!el) return p.onClear();
              const n = graph.nodes.find((x) => x.id === el.dataset.node);
              const l = graph.links.find((x) => x.id === el.dataset.link);
              if (n && n.kind !== "caller") p.onNode(n);
              else if (l) p.onLink(l);
            }}
          >
            <g transform={`translate(${Math.max(0, (w - graph.width * z) / 2)} 0) scale(${z})`}>
              <GraphSvg graph={graph} kind={p.kind} name={p.name} paint={SCREEN} rootId={p.rootId} litLink={p.litLink} litNode={p.litNode} only={only} dim={p.dim} />
            </g>
          </svg>
        )}
      </div>
      <div className="sg-zoom" role="group" aria-label="Zoom">
        <button type="button" className="iso-btn" onClick={() => step(-1)} aria-label="Zoom out">
          −
        </button>
        <button type="button" className="iso-btn" onClick={() => setZoom(null)} title="Fit the width">
          {Math.round(z * 100)}%
        </button>
        <button type="button" className="iso-btn" onClick={() => step(1)} aria-label="Zoom in">
          +
        </button>
      </div>
    </div>
  );
}
