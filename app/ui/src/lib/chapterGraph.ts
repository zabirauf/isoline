// Layout of a chapter's small diagram: its changed symbols as boxes, callers above what they
// call. Only symbols with a call between them are drawn; the rest are listed beside it.
import type { ChapterLink } from "../ipc/bindings/ChapterLink";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import { breaksCallers } from "./chapters";
import { basename, fitMiddle } from "./format";

export const NODE_H = 38;
const GAP_X = 14;
const GAP_Y = 30;
const PAD = 2;
const GAP = "gap ";
const GAP_W = 6;
/** Size of the second line's text next to the first's. */
const SUB = 0.82;
const kindText = (s: ChapterSymbol) => `${s.change === "modified" ? "changed" : s.change} ${s.kind}`;
const MIN_W = 96;
const MAX_W = 220;
/** More than this is no longer small. */
export const MAX_NODES = 9;
export const MAX_ROWS = 4;

export interface GNode {
  sym: ChapterSymbol;
  label: string;
  /** Second line: the file, or what the symbol is when they all share one. */
  sub: string;
  x: number;
  y: number;
  w: number;
  row: number;
}
export interface GEdge {
  link: ChapterLink;
  d: string;
}
export interface ChapterGraph {
  nodes: GNode[];
  edges: GEdge[];
  width: number;
  height: number;
  /** Symbols that are not drawn, tests left out. */
  rest: ChapterSymbol[];
}

/** The row of each symbol: as far below its callers as the longest chain of calls says. A call back
 *  up a chain (recursion through others) does not count. `down` is the calls that do. */
function rowsOf(ids: string[], links: ChapterLink[]) {
  const row = new Map(ids.map((i) => [i, 0]));
  const out = new Map(ids.map((i) => [i, [] as string[]]));
  const incoming = new Map(ids.map((i) => [i, 0]));
  for (const l of links) {
    if (!row.has(l.from) || !row.has(l.to)) continue;
    out.get(l.from)!.push(l.to);
    incoming.set(l.to, incoming.get(l.to)! + 1);
  }
  const state = new Map<string, 1 | 2>();
  const topo: string[] = [];
  const down: [string, string][] = [];
  const visit = (i: string) => {
    state.set(i, 1);
    for (const t of out.get(i)!) {
      if (state.get(t) === 1) continue;
      down.push([i, t]);
      if (!state.has(t)) visit(t);
    }
    state.set(i, 2);
    topo.unshift(i);
  };
  for (const i of [...ids].sort((a, b) => incoming.get(a)! - incoming.get(b)!)) if (!state.has(i)) visit(i);
  for (const i of topo) for (const [a, b] of down) if (a === i) row.set(b, Math.max(row.get(b)!, row.get(i)! + 1));
  return { row, down };
}

export function layoutChapter(symbols: ChapterSymbol[], links: ChapterLink[], maxWidth: number, measure: (t: string) => number): ChapterGraph {
  const onlyTests = symbols.every((s) => s.test);
  const shown = symbols.filter((s) => onlyTests || !s.test);
  const byId = new Map(shown.map((s) => [s.id, s]));
  const all = links.filter((l) => l.from !== l.to && byId.has(l.from) && byId.has(l.to));

  // Room is kept for a few calls passing between the boxes.
  const inner = Math.max(MIN_W * 2, maxWidth - PAD * 2 - 60);
  const width = (i: string) => {
    const s = byId.get(i)!;
    const text = Math.max(measure(s.name), measure(basename(s.path)) * SUB, measure(kindText(s)) * SUB);
    return Math.min(MAX_W, inner, Math.max(MIN_W, Math.ceil(text) + 24 + (breaksCallers(s) ? 34 : 0)));
  };
  // A row wider than the page wraps.
  const wrap = (row: string[]) => {
    const lines: { ids: string[]; w: number }[] = [];
    for (const i of row) {
      const w = width(i);
      const cur = lines.at(-1);
      if (cur && cur.w + GAP_X + w <= inner) (cur.ids.push(i), (cur.w += GAP_X + w));
      else lines.push({ ids: [i], w });
    }
    return lines;
  };
  const inRows = (row: Map<string, number>) => {
    const rows: string[][] = [];
    for (const [i, r] of row) (rows[r] ??= []).push(i);
    return rows;
  };

  // The most connected symbol, then always one that has a call with those already picked, so what
  // is drawn hangs together; then the next group while there is room.
  const near = new Map<string, Set<string>>();
  for (const l of all) {
    for (const [a, b] of [
      [l.from, l.to],
      [l.to, l.from],
    ])
      near.set(a, (near.get(a) ?? new Set()).add(b));
  }
  const ids = [...near.keys()].sort((a, b) => near.get(b)!.size - near.get(a)!.size || shown.indexOf(byId.get(a)!) - shown.indexOf(byId.get(b)!));
  const picked = new Set<string>();
  const skip = new Set<string>();
  while (picked.size < MAX_NODES) {
    const free = ids.filter((i) => !picked.has(i) && !skip.has(i));
    const next = free.find((i) => [...near.get(i)!].some((n) => picked.has(n))) ?? (picked.size <= MAX_NODES - 2 ? free[0] : undefined);
    if (!next) break;
    const tall = inRows(rowsOf([...picked, next], all).row).reduce((n, r) => n + wrap(r).length, 0);
    if (tall <= MAX_ROWS) picked.add(next);
    else skip.add(next);
  }
  for (const i of [...picked]) if (![...near.get(i)!].some((n) => picked.has(n))) picked.delete(i);
  const rest = shown.filter((s) => !picked.has(s.id));
  if (picked.size === 0) return { nodes: [], edges: [], width: 0, height: 0, rest };
  const edges = all.filter((l) => picked.has(l.from) && picked.has(l.to));

  const order = shown.filter((s) => picked.has(s.id)).map((s) => s.id);
  const { row, down } = rowsOf(order, edges);

  const rows = inRows(row);
  const pos = new Map<string, number>();
  const place = (r: string[]) => r.forEach((i, k) => pos.set(i, (k + 0.5) / r.length));
  rows.forEach(place);
  const mean = (i: string, up: boolean) => {
    const v = down.filter(([a, b]) => (up ? b : a) === i).map(([a, b]) => pos.get(up ? a : b)!);
    return v.length ? v.reduce((x, y) => x + y, 0) / v.length : pos.get(i)!;
  };
  for (let k = 0; k < 4; k++) {
    const up = k % 2 === 0;
    for (const r of up ? rows : [...rows].reverse()) {
      const m = new Map(r.map((i) => [i, mean(i, up)]));
      r.sort((a, b) => m.get(a)! - m.get(b)!);
      place(r);
    }
  }

  const files = new Set([...picked].map((i) => byId.get(i)!.path)).size;
  const sub = (s: ChapterSymbol) => (files > 1 ? basename(s.path) : kindText(s));
  const lines = rows.flatMap(wrap);
  // A call that skips lines gets a gap to pass through in each of them, one per caller, so that it
  // never runs behind a box it has nothing to do with.
  const lineOf = new Map(lines.flatMap((l, r) => l.ids.map((i) => [i, r] as const)));
  for (const e of edges) {
    for (let r = lineOf.get(e.from)! + 1; r < lineOf.get(e.to)!; r++) {
      const gap = GAP + e.from;
      if (lines[r].ids.includes(gap)) continue;
      const share = (i: string) => (lines[lineOf.get(i)!].ids.indexOf(i) + 0.5) / lines[lineOf.get(i)!].ids.length;
      const at = (share(e.from) + share(e.to)) / 2;
      lines[r].ids.splice(Math.round(at * lines[r].ids.length), 0, gap);
      lines[r].w += GAP_W + GAP_X;
    }
  }
  const W = Math.max(...lines.map((l) => l.w));
  const nodes: GNode[] = [];
  const gaps = new Map<string, number>();
  lines.forEach((l, r) => {
    let x = PAD + (W - l.w) / 2;
    for (const i of l.ids) {
      if (i.startsWith(GAP)) {
        gaps.set(`${r} ${i.slice(GAP.length)}`, x + GAP_W / 2);
        x += GAP_W + GAP_X;
        continue;
      }
      const w = width(i);
      nodes.push({ sym: byId.get(i)!, label: fitMiddle(byId.get(i)!.name, w - 22 - (breaksCallers(byId.get(i)!) ? 34 : 0), measure), sub: fitMiddle(sub(byId.get(i)!), (w - 22) / SUB, measure), x, y: PAD + r * (NODE_H + GAP_Y), w, row: r });
      x += w + GAP_X;
    }
  });
  const at = new Map(nodes.map((n) => [n.sym.id, n]));
  // Several lines at one box spread along its side, in the order of their other ends.
  const port = (n: GNode, l: ChapterLink, side: "from" | "to") => {
    const other = side === "from" ? "to" : "from";
    const mine = edges.filter((e) => e[side] === n.sym.id).sort((a, b) => at.get(a[other])!.x - at.get(b[other])!.x);
    const span = Math.min(n.w - 24, (mine.length - 1) * 16);
    return n.x + n.w / 2 - span / 2 + (mine.length > 1 ? (span * mine.indexOf(l)) / (mine.length - 1) : 0);
  };
  const drawn = edges.map((l): GEdge => {
    const a = at.get(l.from)!;
    const b = at.get(l.to)!;
    const x1 = port(a, l, "from");
    const x2 = port(b, l, "to");
    if (b.row > a.row) {
      let d = `M${x1},${a.y + NODE_H}`;
      let from = [x1, a.y + NODE_H];
      const to = (x: number, y: number) => {
        const c = Math.min(34, (y - from[1]) / 2 + 4);
        d += ` C${from[0]},${from[1] + c} ${x},${y - c} ${x},${y}`;
        from = [x, y];
      };
      for (let r = a.row + 1; r < b.row; r++) {
        const x = gaps.get(`${r} ${l.from}`)!;
        const y = PAD + r * (NODE_H + GAP_Y);
        to(x, y);
        d += ` L${x},${y + NODE_H}`;
        from = [x, y + NODE_H];
      }
      to(x2, b.y - 1);
      return { link: l, d };
    }
    // Beside or back up: around the side of the boxes.
    const right = b.x + b.w / 2 >= a.x + a.w / 2;
    const sx = right ? a.x + a.w : a.x;
    const y1 = a.y + NODE_H / 2;
    const y2 = b.y + NODE_H / 2;
    const tx = b.row === a.row ? (right ? b.x - 1 : b.x + b.w + 1) : right ? b.x + b.w + 1 : b.x - 1;
    const bend = b.row === a.row ? 0 : right ? 24 : -24;
    const mx = Math.max(sx, tx);
    const mn = Math.min(sx, tx);
    const c = bend === 0 ? (sx + tx) / 2 : right ? mx + bend : mn + bend;
    return { link: l, d: `M${sx},${y1} C${c},${y1} ${c},${y2} ${tx},${y2}` };
  });
  return { nodes, edges: drawn, width: W + PAD * 2, height: lines.length * NODE_H + (lines.length - 1) * GAP_Y + PAD * 2, rest };
}
