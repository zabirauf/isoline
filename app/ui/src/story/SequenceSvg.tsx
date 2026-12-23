// The rows of a sequence diagram as SVG: lifelines, activation bars, fragments and messages.
// Used on screen (only the rows in view) and for export (all of them, with fixed colors).
import { memo } from "react";
import { describePart } from "../lib/storyParts";
import { clip, ROOT } from "../lib/storyTree";
import { ARROW, HEAD_H, isStep, LEFT, wrapName, type PlacedRow, type SeqLayout } from "../lib/storySeq";
import { DASH, LOST_DASH, BODY_FONT, bodyFit, MONO_FONT, monoW, toneOf, type Paint } from "./paint";

const BAR = 8;
const STEP = 4;
const INSET = 7;

export interface SeqDrawProps {
  layout: SeqLayout;
  parts: string[];
  from: number;
  to: number;
  top: number;
  bottom: number;
  paint: Paint;
  /** Row the reader is on, and rows that belong to a wider selection. */
  current: string | null;
  lit: (r: PlacedRow) => boolean;
  dim: boolean;
  busy: string | null;
}

/** Edge of the innermost activation bar on a lifeline, on the side a message leaves from. */
function edge(x: number, bars: number, side: 1 | -1): number {
  if (bars <= 0) return x;
  return x + (bars - 1) * STEP + (side * BAR) / 2;
}

export const SequenceSvg = memo(function SequenceSvg(p: SeqDrawProps) {
  const { layout: L, paint, top, bottom } = p;
  const rows = L.rows.slice(p.from, p.to);
  return (
    <>
      {rows.map((r) => (isStep(r) ? <rect key={`b${r.id}`} className="sq-hit" data-row={r.id} x={0} y={r.y + 1} width={L.width} height={r.h - 1} fill={r.id === p.current ? paint["accent-soft"] : "transparent"} /> : null))}
      {L.frames.map((f) => {
        if (f.y2 < top || f.y1 > bottom) return null;
        const t = toneOf(paint, f.tone);
        const x = 4 + f.nest * INSET;
        return (
          <g key={f.id} pointerEvents="none">
            <rect x={x} y={f.y1} width={L.width - 2 * x} height={Math.max(4, f.y2 - f.y1)} rx={7} fill={t.soft} fillOpacity={0.28} stroke={t.line} strokeOpacity={0.55} />
            {f.sections.map((s) => (
              <line key={s.y} x1={x} x2={L.width - x} y1={s.y} y2={s.y} stroke={t.line} strokeOpacity={0.55} strokeDasharray="5 4" />
            ))}
          </g>
        );
      })}
      {p.parts.map((id) => (
        <line key={id} x1={L.x.get(id)} x2={L.x.get(id)} y1={Math.max(0, top)} y2={Math.min(L.height, bottom)} stroke={id.startsWith("pk:") ? paint.ext : paint.muted} strokeOpacity={0.4} strokeDasharray="3 4" pointerEvents="none" />
      ))}
      {L.bars.map((b) =>
        b.y2 < top || b.y1 > bottom ? null : <rect key={`${b.id}|`} x={L.x.get(b.part)! + b.level * STEP - BAR / 2} y={b.y1} width={BAR} height={Math.max(6, b.y2 - b.y1)} rx={1.5} fill={b.part.startsWith("pk:") ? paint["ext-soft"] : paint.surface} stroke={b.part.startsWith("pk:") ? paint.ext : paint.muted} strokeOpacity={0.8} pointerEvents="none" />,
      )}
      {rows.map((r) => (
        <RowG key={r.id} r={r} L={L} paint={paint} lit={p.lit(r)} dim={p.dim} busy={p.busy === r.id} current={p.current === r.id} />
      ))}
    </>
  );
});

function Head({ x, y, dir, color, open }: { x: number; y: number; dir: 1 | -1; color: string; open?: boolean }) {
  const b = x - dir * 7;
  return open ? <path d={`M${b} ${y - 4}L${x} ${y}L${b} ${y + 4}`} fill="none" stroke={color} /> : <path d={`M${b} ${y - 4}L${x} ${y}L${b} ${y + 4}Z`} fill={color} />;
}

function RowG({ r, L, paint, lit, dim, busy, current }: { r: PlacedRow; L: SeqLayout; paint: Paint; lit: boolean; dim: boolean; busy: boolean; current: boolean }) {
  const xf = L.x.get(r.from) ?? LEFT;
  const xt = L.x.get(r.to) ?? 0;
  const y = r.y;
  const arrow = y + ARROW.call;
  const halo = { stroke: current ? paint["accent-soft"] : paint.bg, strokeWidth: 4, strokeLinejoin: "round" as const, paintOrder: "stroke" as const };
  const ink = lit ? paint.accent : paint.ink;
  const wire = lit ? paint.accent : r.to.startsWith("pk:") ? paint.ext : paint.ink;
  const opacity = r.ghost ? 0.4 : dim && !lit ? 0.35 : 1;
  const right = L.width - 14;

  /** Label, the count of calls inside, then the quiet text, in the space there is. */
  const words = (x: number, base: number, o: { bold?: boolean; muted?: boolean; size?: number } = {}) => {
    const size = o.size ?? 12;
    const chip = r.openable && !r.open ? (busy ? "…" : r.inside === null ? "+" : `+${r.inside}`) : r.openable ? "−" : null;
    const text = clip(r.text, Math.max(8, Math.floor((right - x - (chip ? monoW(chip, 10.5) + 17 : 0)) / (size * 0.6))));
    let at = x + monoW(text, size) + 7;
    const chipX = at;
    if (chip) at += monoW(chip, 10.5) + 18;
    const marks = [r.match === "name" ? "likely" : "", r.call?.item.awaited && (r.k === "call" || r.k === "self") ? "await" : "", r.call?.item.via === "command" ? "sent as a command" : "", r.fails ? "ends here on error" : "", r.call?.item.recursive ? "calls itself again" : ""].filter(Boolean).join(" · ");
    const marksX = at;
    if (marks) at += marks.length * 5.7 + 8;
    const room = bodyFit(right - at, 11.5);
    const sub = r.sub && room >= 12 ? clip(r.sub, room) : null;
    return (
      <>
        <text x={x} y={base} fontFamily={MONO_FONT} fontSize={size} fontWeight={o.bold ? 600 : 500} fill={o.muted && !lit ? paint.muted : ink} {...halo}>
          {text}
        </text>
        {chip && (
          <g className="sq-toggle" data-toggle={r.id}>
            <rect x={chipX} y={base - 11} width={monoW(chip, 10.5) + 10} height={15} rx={4} fill={paint.surface} stroke={paint.line} />
            <text x={chipX + 5} y={base} fontFamily={MONO_FONT} fontSize={10.5} fontWeight={600} fill={paint.accent}>
              {chip}
            </text>
          </g>
        )}
        {marks && (
          <text x={marksX} y={base} fontFamily={BODY_FONT} fontSize={11} fontStyle="italic" fill={paint.muted} {...halo}>
            {marks}
          </text>
        )}
        {sub && (
          <text x={at} y={base} fontFamily={BODY_FONT} fontSize={11.5} fill={paint.muted} {...halo}>
            {sub}
          </text>
        )}
      </>
    );
  };

  let body: React.ReactNode = null;
  switch (r.k) {
    case "entry":
      body = (
        <>
          <line x1={8} x2={xt - BAR / 2 - 1} y1={arrow} y2={arrow} stroke={wire} strokeWidth={1.4} />
          <Head x={xt - BAR / 2} y={arrow} dir={1} color={wire} />
          {words(12, y + 16, { bold: true })}
        </>
      );
      break;
    case "call": {
      const dir = xt >= xf ? 1 : -1;
      const a = edge(xf, r.fromBars, dir);
      const b = edge(xt, r.toBars + 1, dir === 1 ? -1 : 1);
      body = (
        <>
          <line x1={a} x2={b - dir * 2} y1={arrow} y2={arrow} stroke={wire} strokeWidth={lit ? 1.8 : 1.3} strokeDasharray={DASH[r.match]} />
          <Head x={b} y={arrow} dir={dir} color={wire} />
          {words(Math.min(a, b) + 9, y + 16)}
        </>
      );
      break;
    }
    case "self": {
      const a = edge(xf, r.fromBars, 1);
      const end = y + ARROW.self;
      body = (
        <>
          <path d={`M${a} ${end - 13}H${a + 15}Q${a + 20} ${end - 13} ${a + 20} ${end - 8}V${end - 5}Q${a + 20} ${end} ${a + 15} ${end}H${a + (r.open ? 6 : 2)}`} fill="none" stroke={wire} strokeWidth={lit ? 1.8 : 1.3} strokeDasharray={DASH[r.match]} />
          <Head x={a + (r.open ? STEP : 0)} y={end} dir={-1} color={wire} />
          {words(a + 28, end - 2)}
        </>
      );
      break;
    }
    case "lost": {
      const a = edge(xf, r.fromBars, 1);
      const m = y + 14;
      body = (
        <>
          <line x1={a} x2={a + 26} y1={m} y2={m} stroke={paint.muted} strokeWidth={1.4} strokeDasharray={LOST_DASH} strokeLinecap="round" />
          <Head x={a + 26} y={m} dir={1} color={paint.muted} open />
          <circle cx={a + 34} cy={m} r={6.5} fill={paint.surface} stroke={paint.muted} strokeDasharray="2 2" />
          <text x={a + 34} y={m + 3.5} textAnchor="middle" fontFamily={MONO_FONT} fontSize={9.5} fill={paint.muted}>
            ?
          </text>
          {words(a + 47, m + 4, { muted: true })}
        </>
      );
      break;
    }
    case "steps": {
      const a = edge(xf, r.fromBars, 1);
      body = (
        <>
          {[-5, 0, 5].map((d) => (
            <circle key={d} cx={a + 9} cy={y + 13 + d} r={1.6} fill={lit ? paint.accent : paint.muted} />
          ))}
          {words(a + 18, y + 17, { muted: true, size: 11.5 })}
        </>
      );
      break;
    }
    case "frame":
    case "section": {
      const t = toneOf(paint, r.tone);
      const x = 4 + r.nest * INSET;
      const opW = r.k === "frame" ? monoW(r.op, 11) + 16 : 0;
      const tx = x + opW + (r.k === "frame" ? 8 : 10);
      const room = Math.floor((right - tx - 60) / 6.9);
      const guard = r.text ? clip(r.text, room) : "";
      const after = tx + (guard ? monoW(guard, 11.5) + 22 : 0);
      const chip = r.openable ? (r.open ? "−" : `+${r.inside}`) : null;
      const sub = !r.open && r.sub ? clip(r.sub, Math.max(0, bodyFit(right - after - 40, 11.5))) : null;
      const base = y + (r.k === "frame" ? 18 : 17);
      body = (
        <>
          {r.k === "frame" && (
            <>
              <path d={`M${x} ${y + 10}Q${x} ${y + 3} ${x + 7} ${y + 3}H${x + opW}V${y + 17}L${x + opW - 6} ${y + 23}H${x}Z`} fill={t.soft} stroke={t.line} strokeOpacity={0.55} />
              <text x={x + 8} y={base - 1} fontFamily={MONO_FONT} fontSize={11} fontWeight={600} fill={t.line}>
                {r.op}
              </text>
            </>
          )}
          {guard && (
            <text x={tx} y={base} fontFamily={MONO_FONT} fontSize={11.5} fill={lit ? paint.accent : paint.ink} {...halo}>
              [{guard}]
            </text>
          )}
          {chip && (
            <g className="sq-toggle" data-toggle={r.id}>
              <rect x={after} y={base - 11} width={monoW(chip, 10.5) + 10} height={15} rx={4} fill={paint.surface} stroke={paint.line} />
              <text x={after + 5} y={base} fontFamily={MONO_FONT} fontSize={10.5} fontWeight={600} fill={paint.accent}>
                {chip}
              </text>
            </g>
          )}
          {sub && (
            <text x={after + 34} y={base} fontFamily={BODY_FONT} fontSize={11.5} fill={paint.muted} {...halo}>
              {sub}
            </text>
          )}
        </>
      );
      break;
    }
    case "exit": {
      const a = edge(xf, r.fromBars, 1);
      const color = r.tone === "warn" ? paint.warn : paint.muted;
      const x = a + 18;
      const op = r.op ? `${r.op} ` : "";
      body = (
        <>
          <path d={r.tone === "warn" ? `M${a + 6} ${y + 8}l7 8m0 -8l-7 8` : `M${a + 13} ${y + 12}H${a + 6}m3 -3l-3 3l3 3`} stroke={color} fill="none" strokeWidth={1.3} />
          <text x={x} y={y + 16} fontFamily={MONO_FONT} fontSize={11.5} fill={lit ? paint.accent : color} {...halo}>
            {op && <tspan fontWeight={600}>{op}</tspan>}
            {clip(r.text, Math.floor((right - x) / 6.9) - op.length)}
          </text>
        </>
      );
      break;
    }
    case "ret": {
      if (!r.text) break;
      const out = r.id === `${ROOT} ret`;
      const dir = !out && xt >= xf ? 1 : -1;
      const a = edge(xf, r.fromBars, dir);
      const b = out ? 8 : edge(xt, r.toBars, dir === 1 ? -1 : 1);
      const lx = out ? 14 : Math.min(a, b) + 11;
      body = (
        <>
          <line x1={a} x2={b + (dir === 1 ? -2 : 2)} y1={y + 17} y2={y + 17} stroke={paint.muted} strokeDasharray="5 4" />
          <Head x={b} y={y + 17} dir={dir} color={paint.muted} open />
          <text x={lx} y={y + 12} fontFamily={MONO_FONT} fontSize={11} fill={paint.muted} {...halo}>
            {clip(r.text, Math.floor((right - lx) / 6.6))}
          </text>
        </>
      );
      break;
    }
    case "frameEnd":
      break;
  }
  if (!body) return null;
  const noteX = r.k === "call" ? Math.min(xf, xt) + 14 : xf + 30;
  return (
    <g opacity={opacity} data-row={r.id} pointerEvents={isStep(r) ? undefined : "none"}>
      {body}
      {r.note && (
        <g>
          <rect x={noteX} y={y + r.h - 20} width={Math.min(right - noteX, r.note.length * 6.1 + 16)} height={17} rx={4} fill={paint.surface} stroke={paint.muted} strokeDasharray="3 2" />
          <text x={noteX + 8} y={y + r.h - 7.5} fontFamily={BODY_FONT} fontSize={11.5} fill={paint.ink}>
            {clip(r.note, bodyFit(right - noteX - 16, 11))}
          </text>
        </g>
      )}
    </g>
  );
}

/** Participant boxes for an exported drawing; on screen they are buttons. */
export function SeqHeads({ layout: L, parts, name, paint }: { layout: SeqLayout; parts: string[]; name: (id: string) => string; paint: Paint }) {
  return (
    <>
      {parts.map((id) => {
        const w = L.headW;
        const x = L.x.get(id)! - w / 2;
        const pkg = id.startsWith("pk:");
        const lines = wrapName(name(id), Math.floor((w - 14) / 6.9));
        return (
          <g key={id}>
            <rect x={x} y={2} width={w} height={HEAD_H - 6} rx={7} fill={pkg ? paint["ext-soft"] : paint.surface} stroke={pkg ? paint.ext : paint.muted} strokeOpacity={0.7} />
            {lines.map((t, i) => (
              <text key={i} x={x + w / 2} y={(lines.length === 1 ? 26 : 19) + i * 14} textAnchor="middle" fontFamily={MONO_FONT} fontSize={11.5} fontWeight={600} fill={paint.ink}>
                {t}
              </text>
            ))}
          </g>
        );
      })}
    </>
  );
}

export const partTitle = (id: string): string => {
  const p = describePart(id);
  return p.path !== null ? `${p.name}\n${p.path || "the top folder"}` : p.name;
};
