// The calls between one file's functions as rows of boxes, each function above what it calls.
// Which functions are drawn, and where: pure geometry, drawn by file/Inside.tsx.
import type { FnCard } from "../ipc/bindings/FnCard";
import type { FnLink } from "../ipc/bindings/FnLink";
import { roleOf } from "./cards";

/** Boxes and lines in one drawing. Past either, the lowest helpers are left out and counted. */
export const MAX_BOXES = 30;
export const MAX_LINKS = 45;
/** Below this many calls a sentence says it better than a drawing. */
export const MIN_LINKS = 3;

type Card = Pick<FnCard, "name" | "level" | "start" | "exported" | "externalCallers" | "test">;

export interface InsideNode {
  name: string;
  level: number;
  start: number;
  /** Exported or called from other files. */
  outside: boolean;
  /** Files of code, not tests, that use it. */
  users: number;
}

export interface InsidePick {
  nodes: InsideNode[];
  links: FnLink[];
  /** Left out, and counted: tests, functions with no call to or from another function here, and
   *  the helpers that did not fit. */
  tests: number;
  alone: number;
  cut: number;
}

/**
 * The functions worth drawing: those that call, or are called by, another function of the file.
 * `users` says how many files of code use each one from outside.
 *
 * A drawing with too many boxes or lines says nothing, so past the limits the lowest helpers
 * go first, the most called before the others: a helper ten functions call adds ten lines and
 * no structure. What other files use is kept as long as anything else can go.
 */
export function pickInside(cards: Card[], links: FnLink[], users: ReadonlyMap<string, number> = new Map(), max = MAX_BOXES, maxLinks = MAX_LINKS): InsidePick {
  const code = new Map(cards.filter((c) => !c.test).map((c) => [c.name, c]));
  let kept = links.filter((l) => code.has(l.from) && code.has(l.to) && l.from !== l.to);
  let names = new Set(kept.flatMap((l) => [l.from, l.to]));
  const connected = names.size;
  while (names.size > max || kept.length > maxLinks) {
    const fanIn = new Map<string, number>();
    for (const l of kept) fanIn.set(l.to, (fanIn.get(l.to) ?? 0) + 1);
    const rank = (n: string) => {
      const c = code.get(n)!;
      return [roleOf(c) === "outside" ? 1 : 0, c.level, -(fanIn.get(n) ?? 0), -c.start];
    };
    const victim = [...names].reduce((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const d = x.findIndex((v, i) => v !== y[i]);
      return d >= 0 && y[d] < x[d] ? b : a;
    });
    kept = kept.filter((l) => l.from !== victim && l.to !== victim);
    names = new Set(kept.flatMap((l) => [l.from, l.to]));
  }
  const nodes = [...names]
    .map((n) => code.get(n)!)
    .sort((a, b) => a.start - b.start)
    .map((c) => ({ name: c.name, level: c.level, start: c.start, outside: roleOf(c) === "outside", users: users.get(c.name) ?? 0 }));
  return { nodes, links: kept, tests: cards.length - code.size, alone: code.size - connected, cut: connected - nodes.length };
}

export interface Box {
  name: string;
  /** The name as drawn: long ones are cut in the middle. */
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  row: number;
}

export interface Edge {
  from: string;
  to: string;
  d: string;
}

export interface InsideLayout {
  boxes: Box[];
  edges: Edge[];
  width: number;
  height: number;
}

export const BOX_H = 26;
const CHAR_W = 6.95;
const PAD = 10;
const GAP_X = 10;
/** Between two levels, and between the lines of one level that did not fit the width. */
const GAP_LEVEL = 34;
const GAP_WRAP = 10;
const MAX_CHARS = 26;
const BADGE_W = 20;

/** `Teller.render`, or `runAgentHarness…Finalization` when the name is too long for a box. */
export function boxLabel(name: string, max = MAX_CHARS): string {
  if (name.length <= max) return name;
  const head = Math.ceil((max - 1) * 0.6);
  return `${name.slice(0, head)}…${name.slice(name.length - (max - 1 - head))}`;
}

/**
 * Rows by level, highest on top, so every call points down (calls inside a cycle stay in one
 * row). Boxes in a row are ordered by where their neighbours in the row above sit, which keeps
 * most lines short; a row wider than `width` wraps.
 */
export function layoutInside(pick: InsidePick, width: number): InsideLayout {
  const W = Math.max(240, width);
  const levels = [...new Set(pick.nodes.map((n) => n.level))].sort((a, b) => b - a);
  const rowOf = new Map(levels.map((l, i) => [l, i]));
  const rows: InsideNode[][] = levels.map(() => []);
  for (const n of pick.nodes) rows[rowOf.get(n.level)!].push(n);
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const l of pick.links) {
    (up.get(l.to) ?? up.set(l.to, []).get(l.to)!).push(l.from);
    (down.get(l.from) ?? down.set(l.from, []).get(l.from)!).push(l.to);
  }
  // Order: two sweeps of the barycentre method, from the top and back.
  const pos = new Map<string, number>();
  rows.forEach((r) => r.forEach((n, i) => pos.set(n.name, r.length > 1 ? i / (r.length - 1) : 0.5)));
  const sweep = (order: number[], near: Map<string, string[]>) => {
    for (const ri of order) {
      const r = rows[ri];
      const key = (n: InsideNode) => {
        const ns = (near.get(n.name) ?? []).filter((x) => pos.has(x));
        return ns.length ? ns.reduce((s, x) => s + pos.get(x)!, 0) / ns.length : pos.get(n.name)!;
      };
      const keyed = r.map((n) => [n, key(n)] as const).sort((a, b) => a[1] - b[1] || a[0].start - b[0].start);
      keyed.forEach(([n], i) => pos.set(n.name, keyed.length > 1 ? i / (keyed.length - 1) : 0.5));
      rows[ri] = keyed.map(([n]) => n);
    }
  };
  const idx = rows.map((_, i) => i);
  sweep(idx.slice(1), up);
  sweep(idx.slice(0, -1).reverse(), down);
  sweep(idx.slice(1), up);

  const boxes: Box[] = [];
  let y = 8;
  rows.forEach((r, ri) => {
    // Break the row into lines that fit, then centre each line.
    const lines: Box[][] = [[]];
    let x = 0;
    for (const n of r) {
      const label = boxLabel(n.name);
      const w = Math.round(label.length * CHAR_W + PAD * 2 + (n.users > 0 ? BADGE_W : 0));
      if (x > 0 && x + w > W) {
        lines.push([]);
        x = 0;
      }
      lines[lines.length - 1].push({ name: n.name, label, x, y: 0, w, h: BOX_H, row: ri });
      x += w + GAP_X;
    }
    lines.forEach((line, li) => {
      const total = line.reduce((s, b) => s + b.w, 0) + GAP_X * (line.length - 1);
      const left = Math.max(0, (W - total) / 2);
      for (const b of line) {
        b.x = Math.round(b.x + left);
        b.y = y;
        boxes.push(b);
      }
      y += BOX_H + (li < lines.length - 1 ? GAP_WRAP : 0);
    });
    y += ri < rows.length - 1 ? GAP_LEVEL : 0;
  });
  const at = new Map(boxes.map((b) => [b.name, b]));
  // Each line leaves and arrives at its own point along the box, in the order of the boxes at
  // the other end, so lines of one box fan out instead of lying on each other.
  const mid = (n: string) => {
    const b = at.get(n);
    return b ? b.x + b.w / 2 : 0;
  };
  const port = (box: Box, others: string[], other: string) => {
    const sorted = [...new Set(others)].filter((n) => at.has(n)).sort((p, q) => mid(p) - mid(q));
    const i = sorted.indexOf(other);
    const span = Math.min(box.w * 0.6, (sorted.length - 1) * 9);
    return box.x + box.w / 2 + (sorted.length > 1 ? (i / (sorted.length - 1) - 0.5) * span : 0);
  };
  const edges: Edge[] = pick.links.flatMap((l) => {
    const a = at.get(l.from);
    const b = at.get(l.to);
    if (!a || !b) return [];
    const x1 = Math.round(port(a, down.get(l.from) ?? [], l.to) * 10) / 10;
    const x2 = Math.round(port(b, up.get(l.to) ?? [], l.from) * 10) / 10;
    if (b.y > a.y) {
      const y1 = a.y + a.h;
      const y2 = b.y - 3;
      const bend = Math.max(12, (y2 - y1) / 2);
      return [{ from: l.from, to: l.to, d: `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}` }];
    }
    // A call inside a cycle, to the same row or a line above: a loop under the boxes.
    const y1 = a.y + a.h;
    const y2 = b.y + b.h + 3;
    const dip = Math.max(y1, y2) + 14;
    return [{ from: l.from, to: l.to, d: `M${x1},${y1} C${x1},${dip} ${x2},${dip} ${x2},${y2}` }];
  });
  return { boxes, edges, width: W, height: y + 12 };
}
