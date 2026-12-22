// The data-flow and architecture drawings as SVG, on screen and for export.
import { memo } from "react";
import { fitMiddle } from "../lib/format";
import { ARCH_FNS, CALLER, CALLER_CHARS, dataLines, joinData, type GLink, type GNode, type Graph } from "../lib/storyGraph";
import { wrapName } from "../lib/storySeq";
import { STORE_WORD } from "../lib/storyMermaid";
import { clip } from "../lib/storyTree";
import { DASH, BODY_FONT, MONO_FONT, monoW, type Paint } from "./paint";

export interface GraphDrawProps {
  graph: Graph;
  kind: "dataflow" | "architecture";
  name: (id: string) => string;
  paint: Paint;
  rootId: string;
  litLink: (l: GLink) => boolean;
  litNode: (n: GNode) => boolean;
  /** The one highlighted arrow, when there is just one. */
  only: string | null;
  /** Something is selected: the rest steps back. */
  dim: boolean;
}

export const GraphSvg = memo(function GraphSvg(p: GraphDrawProps) {
  const { graph: g, paint } = p;
  return (
    <>
      {g.links.map((l) => (
        <LinkLine key={l.id} l={l} p={p} />
      ))}
      {g.nodes.map((n) => (
        <Node key={n.id} n={n} p={p} />
      ))}
      {g.links.map((l) => (
        <LinkLabel key={l.id} l={l} p={p} paint={paint} />
      ))}
    </>
  );
});

const fade = (p: GraphDrawProps, lit: boolean, ghost: boolean) => (ghost ? 0.35 : p.dim && !lit ? 0.3 : 1);

function LinkLine({ l, p }: { l: GLink; p: GraphDrawProps }) {
  const lit = p.litLink(l);
  const { paint } = p;
  const quiet = p.kind === "dataflow" && !l.main;
  const color = lit ? paint.accent : l.to.startsWith("pk:") ? paint.ext : paint.muted;
  const { x, y, a } = l.tip;
  const at = (d: number, side: number) => `${(x - d * Math.cos(a) + side * Math.sin(a)).toFixed(1)} ${(y - d * Math.sin(a) - side * Math.cos(a)).toFixed(1)}`;
  const head = `M${at(7, 4)}L${x} ${y}L${at(7, -4)}Z`;
  return (
    <g data-link={l.id} className="sg-link" opacity={quiet && !lit ? Math.min(0.55, fade(p, lit, l.ghost)) : fade(p, lit, l.ghost)}>
      <path d={l.path} fill="none" stroke="transparent" strokeWidth={14} />
      <path d={l.path} fill="none" stroke={color} strokeWidth={lit ? 2 : 1.3} strokeDasharray={DASH[l.match]} />
      <path d={head} fill={color} />
    </g>
  );
}

function LinkLabel({ l, p, paint }: { l: GLink; p: GraphDrawProps; paint: Paint }) {
  const lit = p.litLink(l);
  const opacity = fade(p, lit, l.ghost);
  if (p.kind === "architecture") {
    const text = `calls ${l.calls.length}`;
    const w = monoW(text, 11) + 14;
    return (
      <g data-link={l.id} className="sg-link" opacity={opacity}>
        <rect x={l.lx - w / 2} y={l.ly - 9} width={w} height={18} rx={9} fill={lit ? paint["accent-soft"] : paint.surface} stroke={lit ? paint.accent : paint.line} strokeDasharray={l.match === "name" ? "3 2" : undefined} />
        <text x={l.lx} y={l.ly + 4} textAnchor="middle" fontFamily={MONO_FONT} fontSize={11} fill={lit ? paint.accent : paint.ink}>
          {text}
        </text>
      </g>
    );
  }
  // Arrows after the first one into a box say what they carry when they are the one selected.
  if (!l.main && p.only !== l.id) return null;
  const halo = { stroke: paint.bg, strokeWidth: 5, strokeLinejoin: "round" as const, paintOrder: "stroke" as const };
  const chars = l.from === CALLER ? CALLER_CHARS : p.graph.labelChars;
  const pass = dataLines(l.passes, chars);
  const back = joinData(l.returns, chars);
  return (
    <g data-link={l.id} className="sg-link" opacity={opacity}>
      {pass.map((t, i) => (
        <text key={i} x={l.lx} y={l.ly - 7 - (pass.length - 1 - i) * 13} textAnchor={l.anchor} fontFamily={MONO_FONT} fontSize={11} fill={lit ? paint.accent : l.to.startsWith("pk:") ? paint.ext : paint.ink} {...halo}>
          {t}
        </text>
      ))}
      {back && (
        <text x={l.lx} y={l.ly + 16} textAnchor={l.anchor} fontFamily={MONO_FONT} fontSize={11} fill={lit ? paint.accent : paint.muted} {...halo}>
          ← {back}
        </text>
      )}
    </g>
  );
}

function Node({ n, p }: { n: GNode; p: GraphDrawProps }) {
  const { paint } = p;
  const lit = p.litNode(n);
  const outside = n.kind === "store" || n.kind === "package";
  const stroke = lit ? paint.accent : outside ? paint.ext : n.kind === "caller" ? paint.muted : paint.muted;
  const fill = outside ? paint["ext-soft"] : paint.surface;
  const name = n.kind === "caller" ? "Caller" : p.name(n.id);
  const sw = lit ? 2 : 1;
  const flow = p.kind === "dataflow";
  const px = flow ? 11.5 : 12.5;
  const label = fitMiddle(name, n.w - (!flow && n.id === p.rootId ? 88 : outside && flow ? 20 : 18), (t) => monoW(t, px));
  const lines = n.kind === "store" || n.kind === "package" ? [label] : wrapName(name, p.graph.nameChars);
  const second = n.kind === "store" ? STORE_WORD[n.store!] : n.kind === "package" && flow ? fitMiddle(n.fns.join(", "), n.w - 18, (t) => t.length * 5.6) : null;
  const round = n.kind === "store" && (n.store === "network" || n.store === "process") ? 18 : n.kind === "caller" ? n.h / 2 : 7;
  const isRoot = n.id === p.rootId;
  return (
    <g data-node={n.id} className="sg-node" opacity={fade(p, lit, n.ghost)}>
      {n.kind === "store" && (n.store === "files" || n.store === "database") ? (
        // A store, as data-flow diagrams draw it: open on the right.
        <>
          <rect x={n.x} y={n.y} width={n.w} height={n.h} fill={fill} />
          <path d={`M${n.x + n.w} ${n.y}H${n.x}V${n.y + n.h}H${n.x + n.w}M${n.x + 6} ${n.y}V${n.y + n.h}`} fill="none" stroke={stroke} strokeWidth={sw} />
        </>
      ) : (
        <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={round} fill={fill} stroke={stroke} strokeWidth={sw} strokeDasharray={n.kind === "package" ? "4 3" : undefined} />
      )}
      {flow ? (
        lines.map((t, i) => (
          <text key={i} x={n.x + n.w / 2} y={n.y + (second ? 17 : n.h / 2 + 4 - (lines.length - 1) * 7) + i * 14} textAnchor="middle" fontFamily={MONO_FONT} fontSize={px} fontWeight={isRoot ? 600 : 500} fill={paint.ink}>
            {t}
          </text>
        ))
      ) : (
        <text x={n.x + 12} y={n.y + 20} fontFamily={MONO_FONT} fontSize={px} fontWeight={600} fill={paint.ink}>
          {label}
        </text>
      )}
      {flow && second && (
        <text x={n.x + n.w / 2} y={n.y + 31} textAnchor="middle" fontFamily={BODY_FONT} fontSize={10.5} fill={paint.muted}>
          {second}
        </text>
      )}
      {!flow && isRoot && (
        <text x={n.x + n.w - 10} y={n.y + 19} textAnchor="end" fontFamily={BODY_FONT} fontSize={11} fill={paint.muted}>
          starts here
        </text>
      )}
      {!flow && (
        <>
          {(n.path !== null || second) && (
            <text x={n.x + 12} y={n.y + 35} fontFamily={BODY_FONT} fontSize={11} fill={paint.muted}>
              {second ?? fitMiddle(n.path || "top folder", n.w - 24, (t) => t.length * 5.9)}
            </text>
          )}
          {n.fns.slice(0, ARCH_FNS).map((f, i) => (
            <text key={f} x={n.x + 12} y={n.y + (n.kind === "package" ? 38 : 54) + i * 17} fontFamily={MONO_FONT} fontSize={11} fill={paint.ink}>
              {clip(f, Math.floor((n.w - 24) / 6.6))}
            </text>
          ))}
          {n.fns.length > ARCH_FNS && (
            <text x={n.x + 12} y={n.y + (n.kind === "package" ? 38 : 54) + ARCH_FNS * 17} fontFamily={BODY_FONT} fontSize={11} fill={paint.muted}>
              and {n.fns.length - ARCH_FNS} more
            </text>
          )}
        </>
      )}
    </g>
  );
}
