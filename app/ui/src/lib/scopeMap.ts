// Layout of the scope map: one folder's parts as rows of boxes, users on top. Pure functions, no
// DOM. Links between rows that are not neighbours are routed through the gaps between boxes, so a
// line never seems to end at a box it only passes.
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeView } from "../ipc/bindings/ScopeView";

/** How much a box shows: two lines of description, one, or its name only. */
export type Density = "full" | "medium" | "small";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Visual line; a row that does not fit the width takes several. */
  line: number;
}

export interface MapLayout {
  rects: Map<string, Rect>;
  /** Boxes of each visual line, left to right. */
  lines: string[][];
  width: number;
  height: number;
  density: Density;
  /** Where the parts without any link start; they sit under the rest, outside the order. */
  apartY: number | null;
}

/** A short drawing stands a little below the top edge instead of leaving all the room under it. */
export function lowered(l: MapLayout, viewH: number): MapLayout {
  const by = Math.round(Math.min(110, Math.max(0, (viewH - l.height) * 0.3)));
  if (!by) return l;
  return { ...l, rects: new Map([...l.rects].map(([id, r]) => [id, { ...r, y: r.y + by }])), height: l.height + by, apartY: l.apartY === null ? null : l.apartY + by };
}

const SIZES: { density: Density; h: number; gap: number }[] = [
  { density: "full", h: 80, gap: 48 },
  { density: "medium", h: 62, gap: 38 },
  // Rows closer together, before the descriptions are given up.
  { density: "medium", h: 60, gap: 28 },
  { density: "small", h: 38, gap: 28 },
];
/** Narrowest box: wide enough for a few words of description, or for a name when room is short. */
const WORDS_W = 176;
const MIN_W = 136;
const MAX_W = 320;
const GAP_X = 24;
const MAX_GAP_Y = 80;
/** Between two lines of the same row: closer than rows are. */
const WRAP_GAP = 28;
/** Room at both sides for links that pass a full row. */
const SIDE = 18;
/** Room above the first line for links between boxes of that line. */
const TOP = 18;
/** And below the last: the note under a box that most others use. */
const BOTTOM = 20;

type Counts = Pick<ScopeLink, "imports" | "calls"> & Partial<Pick<ScopeLink, "other">>;

/** Places where one part reaches another: imports, calls, and links of any other kind. */
export const linkWeight = (l: Counts): number => l.imports + l.calls + (l.other ?? []).reduce((n, k) => n + k.count, 0);

/**
 * The kind of a link that holds no import and no plain call: the parts reach each other some
 * other way, such as a command sent to another process. Drawn apart from the rest, because it
 * is not a call that a reader can follow in one program. `null` for an ordinary link.
 */
export function linkKind(l: Counts): string | null {
  const other = l.other ?? [];
  if (!other.length || l.imports + l.calls > 0) return null;
  return [...other].sort((a, b) => b.count - a.count)[0].kind;
}

const KIND_NOUNS: Record<string, [one: string, many: string]> = {
  command: ["command", "commands"],
  "cross-language": ["call into another language", "calls into another language"],
  rpc: ["remote call", "remote calls"],
  route: ["route", "routes"],
  event: ["event", "events"],
};

/** A link kind in words: "commands", "1 command". A kind the app has no words for keeps its name. */
export function kindNoun(kind: string, n = 2): string {
  const known = KIND_NOUNS[kind];
  if (known) return known[n === 1 ? 0 : 1];
  const plain = kind.replace(/[-_]+/g, " ");
  return n === 1 ? `${plain} link` : `${plain} links`;
}

type LayoutBox = Pick<ScopeBox, "id" | "row">;
type LayoutLink = Pick<ScopeLink, "from" | "to" | "imports" | "calls"> & Partial<Pick<ScopeLink, "other">>;

/** Rows in order, each sorted so that linked boxes sit near each other. Same input, same order. */
export function orderRows(boxes: LayoutBox[], links: LayoutLink[]): string[][] {
  const byRow = new Map<number, string[]>();
  for (const b of boxes) byRow.set(b.row, [...(byRow.get(b.row) ?? []), b.id]);
  const rows = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  const pos = new Map<string, number>();
  const rowOf = new Map<string, number>();
  const place = (row: string[], r: number) => row.forEach((id, i) => (pos.set(id, (i + 0.5) / row.length), rowOf.set(id, r)));
  rows.forEach(place);
  const near = new Map<string, { id: string; w: number }[]>();
  for (const l of links) {
    if (!pos.has(l.from) || !pos.has(l.to)) continue;
    const w = Math.log2(1 + linkWeight(l));
    near.set(l.from, [...(near.get(l.from) ?? []), { id: l.to, w }]);
    near.set(l.to, [...(near.get(l.to) ?? []), { id: l.from, w }]);
  }
  const sweep = (r: number, side: -1 | 1) => {
    const want = new Map(
      rows[r].map((id) => {
        let sum = 0;
        let w = 0;
        for (const n of near.get(id) ?? []) {
          const d = rowOf.get(n.id)! - r;
          if (Math.sign(d) !== side) continue;
          const k = n.w / Math.abs(d);
          sum += pos.get(n.id)! * k;
          w += k;
        }
        return [id, w ? sum / w : pos.get(id)!];
      }),
    );
    rows[r].sort((a, b) => want.get(a)! - want.get(b)! || pos.get(a)! - pos.get(b)!);
    place(rows[r], r);
  };
  for (let i = 0; i < 4; i++) {
    for (let r = 1; r < rows.length; r++) sweep(r, -1);
    for (let r = rows.length - 2; r >= 0; r--) sweep(r, 1);
  }
  return rows;
}

/** Splits a row into lines of nearly equal length, at most `max` each. */
export function wrapRow(row: string[], max: number): string[][] {
  const n = Math.ceil(row.length / max);
  const out: string[][] = [];
  for (let i = 0, at = 0; i < n; i++) {
    const size = Math.ceil((row.length - at) / (n - i));
    out.push(row.slice(at, at + size));
    at += size;
  }
  return out;
}

/** Places every box. The result is as wide as asked, and taller than asked only when the smallest
    boxes do not fit. */
export function layoutScope(boxes: LayoutBox[], links: LayoutLink[], width: number, height: number): MapLayout {
  const inner = Math.max(MIN_W, width - SIDE * 2);
  const linked = new Set(links.flatMap((l) => [l.from, l.to]));
  const apart = linked.size ? boxes.filter((b) => !linked.has(b.id)) : [];
  // Without links there is no order to show: one row, wrapped.
  const rows = orderRows(linked.size ? boxes.filter((b) => linked.has(b.id)) : boxes.map((b) => ({ id: b.id, row: 0 })), links);
  if (apart.length) rows.push(apart.map((b) => b.id));
  const wrapAt = (min: number) => {
    const max = Math.max(1, Math.floor((inner + GAP_X) / (min + GAP_X)));
    return rows.map((r) => wrapRow(r, max));
  };
  const need = (rs: string[][][], s: { h: number; gap: number }) => {
    const n = rs.reduce((k, r) => k + r.length, 0);
    return TOP + BOTTOM + n * s.h + (rs.length - 1) * s.gap + (n - rs.length) * WRAP_GAP;
  };
  // Descriptions are worth more than wide rows: wrap early while they still fit the height.
  const wide = wrapAt(WORDS_W);
  const tight = wrapAt(MIN_W);
  const tries = [wide, tight].flatMap((rs) => SIZES.slice(0, 2).map((size) => ({ rs, size }))).concat(SIZES.slice(2).flatMap((size) => [wide, tight].map((rs) => ({ rs, size }))));
  const { rs: wrapped, size } = tries.find((t) => need(t.rs, t.size) <= height) ?? tries[tries.length - 1];
  const lines = wrapped.flat();
  const rects = new Map<string, Rect>();
  if (!lines.length) return { rects, lines, width, height, density: "full", apartY: null };
  const widest = Math.max(...lines.map((l) => l.length));
  const fit = (n: number) => Math.floor(Math.min(MAX_W, (inner - GAP_X * (n - 1)) / n));
  // Shorter lines get wider boxes, within reason, so that they can say more.
  const widthOf = (n: number) => Math.min(fit(n), Math.round(fit(widest) * 1.5));
  const between = wrapped.length - 1;
  const least = need(wrapped, size);
  const gap = between ? Math.min(MAX_GAP_Y, size.gap + Math.max(0, height - least) / between) : 0;
  const total = least + between * (gap - size.gap);
  let y = TOP + Math.max(0, Math.min(28, (height - total) / 2));
  let line = 0;
  let apartY: number | null = null;
  for (const row of wrapped) {
    if (apart.length && row === wrapped[wrapped.length - 1]) apartY = Math.round(y);
    row.forEach((ids, i) => {
      if (i) y += WRAP_GAP;
      const w = widthOf(ids.length);
      const lw = ids.length * w + (ids.length - 1) * GAP_X;
      let x = Math.round((width - lw) / 2);
      for (const id of ids) {
        rects.set(id, { x, y: Math.round(y), w, h: size.h, line });
        x += w + GAP_X;
      }
      line++;
      y += size.h;
    });
    y += gap;
  }
  return { rects, lines, width, height: Math.max(height, Math.ceil(y - gap - 0.01) + BOTTOM), density: size.density, apartY };
}

export interface Route {
  key: string;
  from: string;
  to: string;
  d: string;
  /** Arrow head: its point and the way it faces. */
  tip: { x: number; y: number; down: boolean };
  /** Where the link leaves its first box. */
  tail: { x: number; y: number; down: boolean };
}

export const linkKey = (from: string, to: string): string => `${from}\n${to}`;

const HEAD = 6;

/** Straight run at the far end of an active box's links, where the count sits. */
const LEAD = 21;

/** Paths for the links drawn together. `active`: the box whose links they are, if any. */
export function routeLinks(layout: MapLayout, links: { from: string; to: string }[], active: string | null = null): Route[] {
  const cx = (r: Rect) => r.x + r.w / 2;
  interface Work {
    from: string;
    to: string;
    a: Rect;
    b: Rect;
    /** Gaps passed on the way, one per line between the two boxes. */
    via: { line: number; x: number; room: number; key: string }[];
    x1: number;
    x2: number;
  }
  const work: Work[] = [];
  for (const l of links) {
    const a = layout.rects.get(l.from);
    const b = layout.rects.get(l.to);
    if (!a || !b || a === b) continue;
    const via: Work["via"] = [];
    const step = Math.sign(b.line - a.line);
    let x = cx(a);
    for (let k = a.line + step; step !== 0 && k !== b.line; k += step) {
      const left = Math.abs(b.line - k) + 1;
      const want = x + (cx(b) - x) / left;
      const g = gapNear(layout, k, want);
      via.push({ line: k, ...g });
      x = g.x;
    }
    work.push({ from: l.from, to: l.to, a, b, via, x1: cx(a), x2: cx(b) });
  }
  // Links through one gap run side by side.
  const lanes = new Map<string, { v: Work["via"][number]; from: number }[]>();
  for (const w of work) w.via.forEach((v, i) => lanes.set(v.key, [...(lanes.get(v.key) ?? []), { v, from: i ? w.via[i - 1].x : cx(w.a) }]));
  for (const list of lanes.values()) {
    if (list.length < 2) continue;
    list.sort((p, q) => p.from - q.from);
    const pitch = Math.min(7, list[0].v.room / list.length);
    list.forEach((e, i) => (e.v.x += (i - (list.length - 1) / 2) * pitch));
  }
  // Ends on one side of a box are spread in the order of where they go.
  const ports = new Map<string, { w: Work; end: 1 | 2; toward: number }[]>();
  const add = (id: string, down: boolean, w: Work, end: 1 | 2, toward: number) => {
    const k = `${id}\n${down}`;
    ports.set(k, [...(ports.get(k) ?? []), { w, end, toward }]);
  };
  for (const w of work) {
    const same = w.a.line === w.b.line;
    const down = w.b.line > w.a.line;
    add(w.from, down, w, 1, w.via[0]?.x ?? cx(w.b));
    add(w.to, same ? false : !down, w, 2, w.via[w.via.length - 1]?.x ?? cx(w.a));
  }
  for (const list of ports.values()) {
    list.sort((p, q) => p.toward - q.toward || p.end - q.end);
    const r = list[0].end === 1 ? list[0].w.a : list[0].w.b;
    const pitch = Math.min(active === null ? 16 : 38, (r.w - 28) / Math.max(1, list.length - 1));
    list.forEach((p, i) => (p.w[p.end === 1 ? "x1" : "x2"] = cx(r) + (i - (list.length - 1) / 2) * pitch));
  }
  return work.map((w) => {
    const { a, b, x1, x2 } = w;
    const base = { key: linkKey(w.from, w.to), from: w.from, to: w.to };
    if (a.line === b.line) {
      const rise = Math.min(34, 16 + Math.abs(x2 - x1) * 0.06);
      return { ...base, d: `M${f(x1)} ${a.y}C${f(x1)} ${f(a.y - rise)} ${f(x2)} ${f(b.y - rise)} ${f(x2)} ${b.y - HEAD}`, tip: { x: x2, y: b.y, down: true }, tail: { x: x1, y: a.y, down: false } };
    }
    const down = b.line > a.line;
    const y1 = down ? a.y + a.h : a.y;
    const y2 = down ? b.y : b.y + b.h;
    const s = down ? 1 : -1;
    const lead1 = active !== null && w.from !== active ? LEAD * s : 0;
    const lead2 = active !== null && w.to !== active ? LEAD * s : 0;
    let d = `M${f(x1)} ${y1}`;
    let px = x1;
    let py = y1 + lead1;
    if (lead1) d += `L${f(x1)} ${py}`;
    for (const v of w.via) {
      const r = layout.rects.get(layout.lines[v.line][0])!;
      const enter = down ? r.y : r.y + r.h;
      const leave = down ? r.y + r.h : r.y;
      d += curve(px, py, v.x, enter) + `L${f(v.x)} ${leave}`;
      px = v.x;
      py = leave;
    }
    const end = y2 - HEAD * s;
    d += lead2 ? curve(px, py, x2, y2 - lead2) + `L${f(x2)} ${end}` : curve(px, py, x2, end);
    return { ...base, d, tip: { x: x2, y: y2, down }, tail: { x: x1, y: y1, down } };
  });
}

const f = (n: number) => String(Math.round(n * 10) / 10);
function curve(x1: number, y1: number, x2: number, y2: number): string {
  const k = (y2 - y1) * 0.55;
  return `C${f(x1)} ${f(y1 + k)} ${f(x2)} ${f(y2 - k)} ${f(x2)} ${f(y2)}`;
}

/** The free space in a line that is nearest to x: between two boxes, or outside them. */
function gapNear(layout: MapLayout, line: number, x: number): { x: number; room: number; key: string } {
  const rs = layout.lines[line].map((id) => layout.rects.get(id)!);
  const first = rs[0];
  const last = rs[rs.length - 1];
  const out = [
    { x: Math.max(8, Math.min(x, first.x - 14)), room: SIDE - 4, key: `${line}:L` },
    { x: Math.min(layout.width - 8, Math.max(x, last.x + last.w + 14)), room: SIDE - 4, key: `${line}:R` },
  ];
  for (let i = 1; i < rs.length; i++) out.push({ x: rs[i].x - GAP_X / 2, room: GAP_X - 6, key: `${line}:${i}` });
  return out.reduce((best, g) => (Math.abs(g.x - x) < Math.abs(best.x - x) ? g : best));
}

/**
 * One link for each part, drawn when nothing is selected. Not simply the strongest: nearly every
 * part leans on the same few foundations, and drawing that says nothing and crosses everything.
 * So a link counts for less the more parts use its target and the more rows it spans. A part that
 * would be left without a line gets its main user. Never a link against the order.
 */
export function mainLinks(boxes: LayoutBox[], links: ScopeLink[]): ScopeLink[] {
  const row = new Map(boxes.map((b) => [b.id, b.row]));
  const users = usersOf(links);
  const score = (l: ScopeLink) => linkWeight(l) / (users.get(l.to) ?? 1) / Math.max(1, (row.get(l.to) ?? 0) - (row.get(l.from) ?? 0));
  const ranked = links.filter((l) => !l.upward).sort((a, b) => score(b) - score(a));
  const keep = new Set<ScopeLink>();
  for (const b of boxes) {
    const l = ranked.find((x) => x.from === b.id);
    if (l) keep.add(l);
  }
  const touched = new Set([...keep].flatMap((l) => [l.from, l.to]));
  for (const b of boxes) {
    if (touched.has(b.id)) continue;
    const l = ranked.find((x) => x.to === b.id);
    if (l) keep.add(l);
  }
  return ranked.filter((l) => keep.has(l));
}

/** How many parts use each part, in the order of the map. */
export function usersOf(links: ScopeLink[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const l of links) if (!l.upward) n.set(l.to, (n.get(l.to) ?? 0) + 1);
  return n;
}

export interface Relations {
  uses: ScopeLink[];
  usedBy: ScopeLink[];
  ids: Set<string>;
}

/** One box's links, strongest first. */
export function relationsOf(id: string, links: ScopeLink[]): Relations {
  const by = (a: ScopeLink, b: ScopeLink) => linkWeight(b) - linkWeight(a) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
  const uses = links.filter((l) => l.from === id).sort(by);
  const usedBy = links.filter((l) => l.to === id).sort(by);
  return { uses, usedBy, ids: new Set([id, ...uses.map((l) => l.to), ...usedBy.map((l) => l.from)]) };
}

export type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/** The box an arrow key moves to: along the line, or the nearest one in the next line. */
export function neighbour(layout: MapLayout, id: string, key: Arrow): string | null {
  const r = layout.rects.get(id);
  if (!r) return null;
  const line = layout.lines[r.line];
  if (key === "ArrowLeft") return line[line.indexOf(id) - 1] ?? null;
  if (key === "ArrowRight") return line[line.indexOf(id) + 1] ?? null;
  const next = layout.lines[r.line + (key === "ArrowDown" ? 1 : -1)];
  if (!next) return null;
  const dist = (n: string) => Math.abs(layout.rects.get(n)!.x - r.x);
  return next.reduce((best, n) => (dist(n) < dist(best) ? n : best));
}

const within = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");

/** The box of a view that holds a path (the box one opens to get there). */
export function boxHolding(view: Pick<ScopeView, "boxes">, path: string): ScopeBox | null {
  return (
    view.boxes.find((b) => b.kind !== "group" && within(path, b.id)) ??
    view.boxes.find((b) => b.kind === "group" && (b.id === path || b.members.some((m) => within(path, m)))) ??
    null
  );
}

/** The folder a box id stands for: group ids end in a pattern ("src/*", "src/agent-*"). */
export const folderOf = (id: string): string => (id.includes("*") ? id.slice(0, Math.max(0, id.lastIndexOf("/"))) : id);

/** A path as seen from a folder: "src/a/b.ts" in "src" reads "a/b.ts". */
export function relativeTo(path: string, dir: string): string {
  const d = folderOf(dir);
  return d && path.startsWith(d + "/") ? path.slice(d.length + 1) : path;
}

/** Group members carry no kind: a last segment with an extension is taken as a file. */
export const looksLikeFile = (path: string): boolean => /[^/]\.[A-Za-z0-9]{1,6}$/.test(path);

export interface BoxLine {
  /** What stands before the text when it is not the authors' own sentence. */
  label: string | null;
  text: string;
  /** Names, set in the code font. */
  names: boolean;
  /** For the tooltip: where the text is from. */
  source: string;
}

/** Where a sentence was read: "README.md", "the first comment of lib.rs", "package.json". */
export function docSource(from: string | null): string | null {
  if (!from) return null;
  const name = from.slice(from.lastIndexOf("/") + 1);
  if (/^readme(\.|$)/i.test(name) || /^(package\.json|cargo\.toml|pyproject\.toml|agents\.md|claude\.md)$/i.test(name)) return name;
  return `the first comment of ${name}`;
}

/**
 * What a box says under its name. The authors' own sentence when there is one; if not, what the
 * folder holds, or the names that other code uses most. Never a sentence the app made up.
 * `width`: characters that fit one line; `lines`: lines to fill.
 */
export function boxLine(b: Pick<ScopeBox, "doc" | "docFrom" | "parts" | "keySymbols" | "kind" | "starts" | "children">, width: number, lines: number): BoxLine | null {
  if (b.doc) return { label: null, text: b.doc, names: false, source: `From ${docSource(b.docFrom) ?? "its own files"}` };
  if (b.kind === "folder" && b.parts.length > 0) {
    const label = "Holds";
    const text = fitNames(b.parts, width - 3, lines, label.length + 1);
    // Cut short, or the folder has more parts than are named here.
    const more = text.split(", ").length < Math.max(b.parts.length, b.children);
    return { label, text: more ? `${text}, …` : text, names: false, source: "No description in this folder: these are its main parts" };
  }
  if (b.kind === "file" && b.starts) return { label: null, text: "A program starts here.", names: false, source: "No comment at the top of this file. The index found a program start in it" };
  if (b.keySymbols.length) {
    const label = "Most used";
    return { label, text: fitNames(b.keySymbols.map((k) => k.name), Math.floor(width * 0.92), lines, label.length + 1), names: true, source: "No description here: these are the names other code uses most" };
  }
  return null;
}

/** "Start here" in two lists: places where something starts, and functions that are only much used. */
export function startLists(entries: EntryPoint[]): { starts: EntryPoint[]; used: EntryPoint[] } {
  return { starts: entries.filter((e) => e.kind !== "used"), used: entries.filter((e) => e.kind === "used") };
}

/** What kind of start an entry is, in a few words. */
export function startText(e: Pick<EntryPoint, "kind" | "usedBy">): string {
  switch (e.kind) {
    case "main":
      return "Program start";
    case "command":
      return "Command";
    case "handler":
      return "Runs on a request or an event";
    case "export":
      return e.usedBy > 0 ? "Starts a part of the program" : "Exported, and no call to it was found here";
    case "used":
      return e.usedBy === 1 ? "Called from 1 place outside" : `Called from ${e.usedBy} places outside`;
  }
}

/** As many whole names as fit in some lines of `perLine` characters; at least one, cut if need be.
    `taken`: characters of the first line that a label before the names uses. */
export function fitNames(names: string[], perLine: number, lines: number, taken = 0): string {
  const out: string[] = [];
  let line = 1;
  let used = taken;
  for (const n of names) {
    const next = out.length ? used + 2 + n.length : used + n.length;
    if (next > perLine && out.length) {
      if (++line > lines || n.length > perLine) break;
      used = n.length;
    } else used = next;
    out.push(n);
  }
  return out.join(", ");
}

/** 940, 1.2k, 48k, 1.3M. */
export function fmtCompact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 9950) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
