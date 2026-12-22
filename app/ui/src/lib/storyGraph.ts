// The data-flow and architecture drawings: the same calls as the sequence, gathered into boxes
// and arrows. Data flow shows what is passed and returned; architecture shows which folders and
// packages the story crosses. Positions are worked out here, so tests can check them.
import type { ParamInfo } from "../ipc/bindings/ParamInfo";
import type { Choices } from "./storyEdits";
import { ALL_PACKAGES, describePart, packageOf, partIdOf, partOfCall, storeOf, type Grouping, type StoreKind } from "./storyParts";
import { isOpen, shortCall, wrapName } from "./storySeq";
import { clip, givesBack, paramName, realParams, targetId, type SCall, type SNode, type StoryTree, type Match, matchOf } from "./storyTree";

export const CALLER = "caller";

export interface SeenCall {
  call: SCall;
  from: string;
  to: string | null;
  ghost: boolean;
}

/** The calls on screen at this depth, in order, with the parts they join. With `main`, only the
 *  calls that matter; `left` then counts the smaller ones that were passed over. */
export function seenCalls(tree: StoryTree, choices: Choices, grouping: Grouping, levels: number, showHidden = false, main: ReadonlySet<string> | null = null, left: { smaller: number } = { smaller: 0 }): SeenCall[] {
  const hidden = new Set(choices.hidden);
  const hiddenParts = new Set(choices.hiddenParts);
  const root = partIdOf(tree.root.target!, grouping);
  const out: SeenCall[] = [];
  const walk = (nodes: SNode[], at: string) => {
    for (const n of nodes) {
      if (n.t === "exit") continue;
      if (n.t === "block") {
        walk(n.children, at);
        continue;
      }
      if (n.item.resolution === "external" && choices.packages === "none") continue;
      const to = partOfCall(n, grouping);
      const ghost = hidden.has(n.key) || (!!to && to !== root && hiddenParts.has(to));
      if (ghost && !showHidden) continue;
      // A call the reader opened or wrote a note on is drawn, however small.
      if (main && !main.has(n.key) && choices.open[n.key] !== true && choices.notes[n.key] === undefined) {
        left.smaller++;
        continue;
      }
      out.push({ call: n, from: at, to, ghost });
      if (to && isOpen(n, choices, levels, grouping, main)) walk(n.children, to);
    }
  };
  walk(tree.root.children, root);
  return out;
}

export interface GNode {
  id: string;
  kind: "caller" | "repo" | "store" | "package";
  store: StoreKind | null;
  path: string | null;
  /** Functions of this part that the story runs, or the package's functions it calls. */
  fns: string[];
  /** `path#name` of the repo functions among them. */
  targets: string[];
  ghost: boolean;
  layer: number;
  /** Row on screen: a layer with many boxes takes several (architecture). */
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface GLink {
  id: string;
  from: string;
  to: string;
  calls: SCall[];
  /** Data passed along the arrow, as `name: type`; for packages, the functions called. */
  passes: string[];
  /** Types that come back. */
  returns: string[];
  /** The surest match of its calls. */
  match: Match;
  ghost: boolean;
  /** The arrow the layout follows; others to the same box are drawn quietly. */
  main: boolean;
  path: string;
  /** Tip of the arrowhead and the direction it arrives from, in radians. */
  tip: { x: number; y: number; a: number };
  /** Where the label goes, and which side of the point it is on. */
  lx: number;
  ly: number;
  anchor: "start" | "end" | "middle";
}
export interface Graph {
  nodes: GNode[];
  links: GLink[];
  width: number;
  height: number;
  /** Characters a label and a line of a box's name have room for (data flow). */
  labelChars: number;
  nameChars: number;
  /** Calls left out of the drawing. */
  unknown: number;
  internal: number;
}

export const linkId = (from: string, to: string) => `${from} → ${to}`;

function paramData(p: ParamInfo): string {
  const t = p.typeText?.replace(/\s+/g, " ").trim();
  return t ? `${paramName(p)}: ${clip(t, 26)}` : paramName(p);
}

/** `a: A, b: B +2`: as many whole items as fit. */
export function joinData(items: string[], max: number): string {
  let out = "";
  for (let i = 0; i < items.length; i++) {
    const next = out ? `${out}, ${items[i]}` : items[i];
    const left = items.length - i - 1;
    if (next.length + (left ? 4 : 0) > max) return out ? `${out} +${items.length - i}` : clip(items[i], max) + (left ? ` +${left}` : "");
    out = next;
  }
  return out;
}

/** The same on two lines, for when one is not enough. */
export function dataLines(items: string[], max: number): string[] {
  const one = joinData(items, max);
  if (items.length < 2 || !/ \+\d+$/.test(one)) return one ? [one] : [];
  let n = 1;
  while (n < items.length && items.slice(0, n + 1).join(", ").length < max) n++;
  return [`${clip(items.slice(0, n).join(", "), max - 1)},`, joinData(items.slice(n), max)];
}

const addTo = (xs: string[], x: string) => void (xs.includes(x) || xs.push(x));

function gather(tree: StoryTree, seen: SeenCall[], grouping: Grouping, mapPackage: (c: SCall) => string): { nodes: GNode[]; links: GLink[]; unknown: number; internal: number } {
  const nodes = new Map<string, GNode>();
  const links = new Map<string, GLink>();
  const node = (id: string, c: SCall): GNode => {
    let n = nodes.get(id);
    if (!n) {
      const p = describePart(id);
      const store = id.startsWith("pk:") && id !== ALL_PACKAGES ? storeOf(id.slice(3)) : null;
      n = { id, kind: p.kind === "repo" ? "repo" : store ? "store" : "package", store, path: p.path, fns: [], targets: [], ghost: false, layer: 0, row: 0, x: 0, y: 0, w: 0, h: 0 };
      nodes.set(id, n);
    }
    addTo(n.fns, id === ALL_PACKAGES ? packageOf(c) : shortCall(c));
    if (c.target) addTo(n.targets, targetId(c.target));
    return n;
  };
  let unknown = 0;
  let internal = 0;
  node(partIdOf(tree.root.target!, grouping), tree.root);
  for (const s of seen) {
    if (s.to === null) {
      unknown++;
      continue;
    }
    const to = s.call.target ? s.to : mapPackage(s.call);
    if (to === s.from) {
      internal++;
      node(to, s.call);
      continue;
    }
    const n = node(to, s.call);
    const id = linkId(s.from, to);
    let l = links.get(id);
    if (!l) {
      l = { id, from: s.from, to, calls: [], passes: [], returns: [], match: "name", ghost: true, main: false, path: "", tip: { x: 0, y: 0, a: 0 }, lx: 0, ly: 0, anchor: "end" };
      links.set(id, l);
    }
    l.calls.push(s.call);
    if (s.call.target) {
      for (const p of realParams(s.call.target.params)) addTo(l.passes, paramData(p));
      const back = givesBack(s.call.target);
      if (back) addTo(l.returns, clip(back, 34));
    } else addTo(l.passes, shortCall(s.call));
    const m = matchOf(s.call);
    if (m === "exact" || (m === "import" && l.match === "name")) l.match = m;
    if (!s.ghost) l.ghost = false;
    n.ghost = false;
  }
  for (const n of nodes.values()) {
    const into = [...links.values()].filter((l) => l.to === n.id);
    n.ghost = into.length > 0 && into.every((l) => l.ghost);
  }
  return { nodes: [...nodes.values()], links: [...links.values()], unknown, internal };
}

/** Distance from the start, following links in call order. */
function layers(nodes: GNode[], links: GLink[], root: string): void {
  const at = new Map<string, number>([[root, 0]]);
  const queue = [root];
  while (queue.length) {
    const id = queue.shift()!;
    for (const l of links)
      if (l.from === id && !at.has(l.to)) {
        at.set(l.to, at.get(id)! + 1);
        l.main = true;
        queue.push(l.to);
      }
  }
  for (const n of nodes) n.layer = at.get(n.id) ?? 1;
}

// ---------- data flow ----------

const mono = (s: string, px: number) => s.length * px;
const FLOW_ROW = 64;
const FLOW_H = 40;

/**
 * The caller on top of the start, then left to right: the start, what it calls, and the packages it reaches in the last
 * column. Every branch has rows of its own, so arrows never cross a box on their way.
 */
export function dataFlow(tree: StoryTree, seen: SeenCall[], grouping: Grouping, names: (id: string) => string, available = 1200): Graph {
  // Labels give way before the drawing does: shorter ones in a narrow pane, down to a point.
  let g = flowAt(tree, seen, grouping, names, 38, 26);
  for (const [label, name] of [[32, 24], [28, 21], [24, 18], [20, 16]] as const) {
    if (g.width <= available * 1.08) break;
    g = flowAt(tree, seen, grouping, names, label, name);
  }
  return g;
}

/** Room above the start for the caller and what it passes. */
const FLOW_TOP = 14 + FLOW_H + 62;
/** Characters for what the caller passes: nothing else is on its row. */
export const CALLER_CHARS = 52;

function flowAt(tree: StoryTree, seen: SeenCall[], grouping: Grouping, names: (id: string) => string, labelChars: number, nameChars: number): Graph {
  const g = gather(tree, seen, grouping, (c) => (storeOf(packageOf(c)) ? `pk:${packageOf(c)}` : ALL_PACKAGES));
  const rootId = partIdOf(tree.root.target!, grouping);
  layers(g.nodes, g.links, rootId);
  const last = Math.max(...g.nodes.filter((n) => n.kind === "repo").map((n) => n.layer)) + 1;
  for (const n of g.nodes) if (n.kind !== "repo") n.layer = last;

  const root = tree.root.target!;
  const caller: GNode = { id: CALLER, kind: "caller", store: null, path: null, fns: [], targets: [], ghost: false, layer: 0, row: 0, x: 0, y: 0, w: 0, h: 0 };
  const back = givesBack(root);
  // The caller sits above the start, so the columns are left for what the story does.
  const start: GLink = { id: linkId(CALLER, rootId), from: CALLER, to: rootId, calls: [tree.root], passes: realParams(root.params).map(paramData), returns: back ? [clip(back, 34)] : [], match: "exact", ghost: false, main: true, path: "", tip: { x: 0, y: 0, a: 0 }, lx: 0, ly: 0, anchor: "start" };
  const nodes = [caller, ...g.nodes];
  const links = [start, ...g.links];

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, string[]>();
  for (const l of g.links) if (l.main) kids.set(l.from, [...(kids.get(l.from) ?? []), l.to]);
  let nextRow = 0;
  const place = (id: string): number => {
    const mine = (kids.get(id) ?? []).map(place);
    const row = mine.length ? mine[0] : nextRow++;
    byId.get(id)!.y = FLOW_TOP + row * FLOW_ROW;
    return row;
  };
  place(rootId);
  caller.y = 14;

  const cols = Math.max(...nodes.map((n) => n.layer)) + 1;
  const labelW = Array.from({ length: cols }, (_, i) =>
    Math.max(56, ...g.links.filter((l) => l.main && byId.get(l.to)!.layer === i).flatMap((l) => [...dataLines(l.passes, labelChars), `← ${joinData(l.returns, labelChars)}`].map((t) => mono(t, 6.6) + 24))),
  );
  let x = 14;
  for (let i = 0; i < cols; i++) {
    const col = nodes.filter((n) => n.layer === i);
    if (i > 0) x += labelW[i] + 22;
    const w = Math.max(76, ...col.flatMap((n) => wrapName(n.kind === "caller" ? "Caller" : names(n.id), nameChars).map((t) => mono(t, 6.95) + 22)));
    for (const n of col) Object.assign(n, { x, w, h: FLOW_H });
    x += w;
  }
  for (const l of links) {
    const a = byId.get(l.from)!;
    const b = byId.get(l.to)!;
    const sy = a.y + a.h / 2;
    const ty = b.y + b.h / 2;
    const sx = a.x + a.w;
    if (l === start) {
      const cx = a.x + a.w / 2;
      const top = a.y + a.h;
      Object.assign(l, { path: `M${cx} ${top}V${b.y - 2}`, tip: { x: cx, y: b.y - 1, a: Math.PI / 2 }, lx: cx + 12, ly: (top + b.y) / 2 });
      x = Math.max(x, cx + 12 + Math.max(...dataLines(l.passes, CALLER_CHARS).map((t) => mono(t, 6.6)), 0));
      continue;
    }
    if (l.main) {
      const cx = sx + 16;
      l.path = sy === ty ? `M${sx} ${sy}H${b.x - 2}` : `M${sx} ${sy}H${cx - 8}Q${cx} ${sy} ${cx} ${sy + 8}V${ty - 8}Q${cx} ${ty} ${cx + 8} ${ty}H${b.x - 2}`;
      l.tip = { x: b.x - 1, y: ty, a: 0 };
    } else if (b.layer > a.layer) {
      l.path = `M${sx} ${sy + 6}C${sx + 60} ${sy + 6} ${b.x - 70} ${ty + 8} ${b.x - 2} ${ty + 8}`;
      l.tip = { x: b.x - 1, y: ty + 8, a: 0 };
    } else if (b.layer === a.layer) {
      // Within a column: around the right side, where no box is.
      const r = Math.max(sx, b.x + b.w) + 34;
      l.path = `M${sx} ${sy + 8}C${r} ${sy + 8} ${r} ${ty + 8} ${b.x + b.w + 3} ${ty + 8}`;
      l.tip = { x: b.x + b.w + 1, y: ty + 8, a: Math.PI };
    } else {
      l.path = `M${a.x} ${sy + 10}C${a.x - 40} ${sy + 10} ${b.x + b.w / 2} ${sy} ${b.x + b.w / 2} ${b.y + b.h + 3}`;
      l.tip = { x: b.x + b.w / 2, y: b.y + b.h + 1, a: -Math.PI / 2 };
    }
    l.lx = l.main ? b.x - 14 : b.layer === a.layer ? sx + 34 : (sx + b.x) / 2;
    l.ly = l.main ? ty : (sy + ty) / 2;
    l.anchor = l.main ? "end" : b.layer === a.layer ? "start" : "middle";
  }
  return { nodes, links, width: x + 20, height: FLOW_TOP + Math.max(1, nextRow) * FLOW_ROW, labelChars, nameChars, unknown: g.unknown, internal: g.internal };
}

// ---------- architecture ----------

export const ARCH_W = 206;
const ARCH_GAP_X = 34;
const ARCH_GAP_Y = 74;
export const ARCH_FNS = 3;

type Curve = [number, number, number, number, number, number, number, number];
/** From one row down to the next, straight out of one box and straight into the other. */
function drop(x1: number, y1: number, x2: number, y2: number): Curve {
  const c = Math.max(12, (y2 - y1) * 0.5);
  return [x1, y1, x1, y1 + c, x2, y2 - c, x2, y2];
}
const curve = (p: Curve) => `M${p[0]} ${p[1]}C${p[2]} ${p[3]} ${p[4]} ${p[5]} ${p[6]} ${p[7]}`;

/** Top to bottom: where the story starts, the folders it reaches, and packages at the bottom. */
export function architecture(tree: StoryTree, seen: SeenCall[], grouping: Grouping, available: number, eachPackage = true): Graph {
  // A few packages each get a box. Of many, only those that hold or carry data do.
  const plain = new Set(seen.filter((s) => s.call.item.resolution === "external" && !storeOf(packageOf(s.call))).map((s) => packageOf(s.call)));
  const gatherPlain = !eachPackage && plain.size > 3;
  const g = gather(tree, seen, grouping, (c) => (grouping.mergePackages || (gatherPlain && !storeOf(packageOf(c))) ? ALL_PACKAGES : `pk:${packageOf(c)}`));
  layers(g.nodes, g.links, partIdOf(tree.root.target!, grouping));
  const deepest = Math.max(...g.nodes.filter((n) => n.kind === "repo").map((n) => n.layer));
  for (const n of g.nodes) if (n.kind !== "repo") n.layer = deepest + 1;

  const perRow = Math.max(2, Math.floor((available - 40 + ARCH_GAP_X) / (ARCH_W + ARCH_GAP_X)));
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const width = Math.max(available, perRow * (ARCH_W + ARCH_GAP_X) + 40);
  let y = 16;
  let row = 0;
  for (let i = 0; i <= deepest + 1; i++) {
    const all = g.nodes.filter((n) => n.layer === i);
    // Close to what calls them: the mean position of their callers above.
    const pull = (n: GNode) => {
      const xs = g.links.filter((l) => l.to === n.id && byId.get(l.from)!.layer < i).map((l) => byId.get(l.from)!.x);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : width / 2;
    };
    const sorted = i ? all.map((n) => [pull(n), n] as const).sort((a, b) => a[0] - b[0]).map((e) => e[1]) : all;
    for (let k = 0; k < sorted.length; k += perRow) {
      const line = sorted.slice(k, k + perRow);
      const w = line.length * ARCH_W + (line.length - 1) * ARCH_GAP_X;
      let x = (width - w) / 2;
      let h = 0;
      for (const n of line) {
        const fns = Math.min(n.fns.length, ARCH_FNS) + (n.fns.length > ARCH_FNS ? 1 : 0);
        Object.assign(n, { x, y, w: ARCH_W, h: (n.kind === "package" ? 32 : 46) + fns * 17 + 8, row });
        h = Math.max(h, n.h);
        x += ARCH_W + ARCH_GAP_X;
      }
      y += h + ARCH_GAP_Y;
      row++;
    }
  }

  // Arrows leave and enter in the order of the boxes at their other end, so they rarely cross.
  const down = (l: GLink) => byId.get(l.from)!.row < byId.get(l.to)!.row;
  const port = (l: GLink, end: "from" | "to") => {
    const n = byId.get(l[end])!;
    const other = end === "from" ? "to" : "from";
    const same = g.links.filter((m) => m[end] === l[end] && down(m) === down(l)).sort((a, b) => byId.get(a[other])!.x - byId.get(b[other])!.x || a.id.localeCompare(b.id));
    return n.x + (n.w * (same.indexOf(l) + 1)) / (same.length + 1);
  };
  // An arrow that skips a row goes between its boxes, never behind one.
  const lanes = new Map<string, number>();
  const gapIn = (r: number, x: number): { x: number; top: number; bottom: number } => {
    const boxes = g.nodes.filter((n) => n.row === r).sort((a, b) => a.x - b.x);
    const spots = [boxes[0].x - ARCH_GAP_X / 2, ...boxes.map((n) => n.x + n.w + ARCH_GAP_X / 2)];
    const at = spots.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
    const key = `${r} ${at}`;
    const n = lanes.get(key) ?? 0;
    lanes.set(key, n + 1);
    return { x: at + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 7, top: boxes[0].y - 6, bottom: Math.max(...boxes.map((n) => n.y + n.h)) + 6 };
  };
  const labels: { x: number; y: number; w: number }[] = [];
  for (const l of g.links) {
    const a = byId.get(l.from)!;
    const b = byId.get(l.to)!;
    const x1 = port(l, "from");
    const x2 = port(l, "to");
    let p: Curve;
    let path = "";
    if (a.row < b.row) {
      let from = { x: x1, y: a.y + a.h };
      const y2 = b.y - 3;
      const parts: Curve[] = [];
      for (let r = a.row + 1; r < b.row; r++) {
        const t = (r - a.row) / (b.row - a.row);
        const gap = gapIn(r, x1 + (x2 - x1) * t);
        parts.push(drop(from.x, from.y, gap.x, gap.top), [gap.x, gap.top, gap.x, gap.top, gap.x, gap.bottom, gap.x, gap.bottom]);
        from = { x: gap.x, y: gap.bottom };
      }
      p = drop(from.x, from.y, x2, y2);
      path = [...parts, p].map((q, i) => (i ? curve(q).replace(/^M[^C]*/, "") : curve(q))).join("");
      l.tip = { x: x2, y: y2, a: Math.PI / 2 };
    } else {
      if (a.row === b.row) {
        const right = a.x < b.x;
        const y0 = a.y + 22 + (right ? 0 : 14);
        const s = right ? a.x + a.w : a.x;
        const e = right ? b.x - 3 : b.x + b.w + 3;
        const lift = Math.abs(e - s) > ARCH_GAP_X + 4 ? -46 : 0;
        p = [s, y0, s + (right ? 20 : -20), y0 + lift, e - (right ? 20 : -20), y0 + lift, e, y0];
      } else {
        // Back up: out of the side and around.
        const side = a.x + a.w / 2 >= b.x + b.w / 2 ? 1 : -1;
        const s = side > 0 ? a.x + a.w : a.x;
        const e = side > 0 ? b.x + b.w + 3 : b.x - 3;
        const far = side > 0 ? Math.max(s, e) + 46 : Math.min(s, e) - 46;
        p = [s, a.y + 20, far, a.y + 10, far, b.y + 34, e, b.y + 26];
      }
      path = curve(p);
      l.tip = { x: p[6], y: p[7], a: Math.atan2(p[7] - p[5], p[6] - p[4]) };
    }
    l.path = path;
    l.anchor = "middle";
    const w = 20 + `calls ${l.calls.length}`.length * 6.4;
    const point = (t: number) => {
      const u = 1 - t;
      const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      return { x: k[0] * p[0] + k[1] * p[2] + k[2] * p[4] + k[3] * p[6], y: k[0] * p[1] + k[1] * p[3] + k[2] * p[5] + k[3] * p[7] };
    };
    const clear = (q: { x: number; y: number }) =>
      labels.every((o) => Math.abs(o.x - q.x) > (o.w + w) / 2 + 4 || Math.abs(o.y - q.y) > 20) && g.nodes.every((n) => q.x + w / 2 < n.x || q.x - w / 2 > n.x + n.w || q.y + 10 < n.y || q.y - 10 > n.y + n.h);
    const spots = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.15, 0.85].map(point);
    const at = spots.find(clear) ?? spots[0];
    labels.push({ ...at, w });
    l.lx = at.x;
    l.ly = at.y;
  }
  return { nodes: g.nodes, links: g.links, width, height: y - ARCH_GAP_Y + 24, labelChars: 0, nameChars: 0, unknown: g.unknown, internal: g.internal };
}

// ---------- types across the drawing ----------

const TYPE_NAME = /\b[A-Z][A-Za-z0-9_]{2,}\b/g;
const COMMON = new Set(["Promise", "Result", "Option", "Vec", "Array", "Map", "Set", "HashMap", "HashSet", "BTreeMap", "Arc", "Box", "Record", "Partial", "Readonly", "ReadonlyArray", "ReadonlySet", "ReadonlyMap", "String", "Optional", "List", "Dict", "Iterable", "Iterator", "None", "Self", "Mutex", "RwLock", "Path", "PathBuf", "Cow", "Rc", "RefCell", "Union", "Callable", "Any", "Omit", "Pick", "Error"]);

/** Names of the story's own types in a list of signatures. */
export function typesIn(texts: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const m of t?.match(TYPE_NAME) ?? []) if (!COMMON.has(m)) addTo(out, m);
  return out;
}

/** Whether a call passes or returns a type. */
export function carries(c: SCall, type: string): boolean {
  const t = c.target;
  return !!t && typesIn([...t.params.map((p) => p.typeText), t.returns]).includes(type);
}
