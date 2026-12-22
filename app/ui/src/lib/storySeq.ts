// The sequence drawing: a story tree and the reader's choices become participants and rows
// (messages, folded runs, fragments, returns), then positions. Nothing here touches the DOM.
import { middleEllipsis } from "./format";
import type { BlockKind } from "../ipc/bindings/BlockKind";
import type { Choices, Group } from "./storyEdits";
import { RUN } from "./storyEdits";
import { MAX_PARTS, MIN_PARTS, partIdOf, partOfCall, type Grouping, fileName } from "./storyParts";
import { callText, canOpen, clip, directCalls, givesBack, lastName, ROOT, type SBlock, type SCall, type SExit, type SNode, type StoryTree, type Match, matchOf, endsOnError, cleanLabel } from "./storyTree";

export type RowKind =
  /** The call that starts the story, from outside. */
  | "entry"
  | "call"
  /** A call that stays inside its participant. */
  | "self"
  /** A call whose target the index does not know. */
  | "lost"
  /** Calls folded into one row: the smaller ones, or internal and unknown ones. */
  | "steps"
  | "frame"
  | "section"
  | "frameEnd"
  | "exit"
  | "ret";

export interface Row {
  /** Selection key: the call or block key, or `run <first call>` for folded rows. */
  id: string;
  k: RowKind;
  from: string;
  to: string;
  text: string;
  /** Quiet second part: a doc sentence, or the names in a folded run. */
  sub: string | null;
  /** The call this row is, or the first of the ones it stands for. */
  call: SCall | null;
  /** Every call this row stands for. */
  calls: SCall[];
  block: SBlock | null;
  line: number;
  /** Function calls above this one that are open. */
  depth: number;
  /** Blocks around the row, for insets. */
  nest: number;
  openable: boolean;
  open: boolean;
  /** Calls inside when folded; null when that is not loaded yet. */
  inside: number | null;
  /** Fragment operator: `loop`, `alt`, `opt`, `try`, … */
  op: string;
  tone: Tone;
  /** Hidden by the reader, drawn faint while hidden parts are shown. */
  ghost: boolean;
  note: string | null;
  match: Match;
  /** The function ends here if this call fails (`?` in Rust). */
  fails: boolean;
}
export type Tone = "cond" | "loop" | "try" | "warn" | "method" | "plain";

export interface Counts {
  /** Calls drawn, folded ones included. */
  shown: number;
  /** Calls inside folded runs. */
  folded: number;
  unknown: number;
  packages: number;
  /** Calls not drawn because their caller is closed. */
  closed: number;
  hiddenCalls: number;
  hiddenParts: number;
  /** Folded because other calls of their function matter more. */
  smaller: number;
  /** Through an interface or a trait: the code that runs can be any implementation. */
  likely: number;
}

export interface Sequence {
  parts: string[];
  rows: Row[];
  counts: Counts;
}

export interface SeqOptions {
  tree: StoryTree;
  choices: Choices;
  grouping: Grouping;
  levels: number;
  foldSteps: boolean;
  /** Participants already on screen, in order: new ones go after them. */
  known?: string[];
  showHidden?: boolean;
  /** The calls that matter (`mainCalls`): the others are folded in place. Null shows every call. */
  main?: ReadonlySet<string> | null;
}

/** Whether a call shows what happens inside it. */
export function isOpen(c: SCall, choices: Choices, levels: number, grouping: Grouping, main: ReadonlySet<string> | null = null): boolean {
  if (c.key === ROOT) return true;
  if (!canOpen(c) || !c.children.length) return false;
  const byHand = choices.open[c.key];
  if (byHand !== undefined) return byHand;
  const to = partOfCall(c, grouping);
  if (to && choices.foldedParts.includes(to)) return false;
  // A smaller call shows what is inside it when the reader asks.
  if (main && !main.has(c.key)) return false;
  return c.depth < levels;
}

const TONE: Record<BlockKind, Tone> = { cond: "cond", loop: "loop", try: "try", catch: "warn", finally: "try", callback: "method", deferred: "method", inline: "plain" };

/** A block and the ones that belong with it: `if … else`, `match` arms, `try … catch`. */
interface Fragment {
  op: string;
  tone: Tone;
  sections: SBlock[];
  /** Condition of the first section, when the block it depends on has nothing to draw. */
  guard?: string;
}

const isElse = (kw: string) => kw === "else" || kw === "elif" || kw === "else if" || kw === "elsif";
const isArm = (kw: string) => kw === "match" || kw === "case" || kw === "default" || kw === "when";

export function continuesFragment(prev: SBlock, next: SBlock): boolean {
  const a = prev.item;
  const b = next.item;
  if (a.kind === "cond" && b.kind === "cond") return (isElse(b.kw) && !isArm(a.kw) && a.kw !== "&&" && a.kw !== "||" && a.kw !== "??") || (isArm(a.kw) && isArm(b.kw));
  return (a.kind === "try" || a.kind === "catch") && a.kw !== "with" && (b.kind === "catch" || b.kind === "finally");
}

function operator(blocks: SBlock[]): string {
  const b = blocks[0].item;
  switch (b.kind) {
    case "cond":
      return blocks.length > 1 ? "alt" : "opt";
    case "loop":
      return "loop";
    case "try":
      return b.kw === "with" ? "with" : "try";
    case "catch":
      return "catch";
    case "finally":
      return "finally";
    case "callback":
      return "callback";
    default:
      return "later";
  }
}

/** The condition of a block as a person would say it, without the outer parentheses. */
export function guardText(b: SBlock, first: boolean): string {
  const { kw, kind } = b.item;
  let l = b.item.label.replace(/\s+/g, " ").replace(/ \./g, ".").trim();
  if (kind === "loop" && /\(;;/.test(l)) return "until it stops";
  if (kind === "loop") {
    const m = /^(for|while) \((.*)\)$/.exec(l);
    if (m && balanced(m[2])) l = m[1] === "for" ? m[2] : `while ${m[2]}`;
    return clip(l.replace(/^for /, ""), 60);
  }
  if (l.startsWith("(") && l.endsWith(")") && balanced(l.slice(1, -1))) l = l.slice(1, -1);
  if (kind === "cond") {
    if (kw === "unless") return clip(`not ${l}`, 60);
    if (kw === "||") return clip(`if not ${l}`, 60);
    if (kw === "??") return clip(`${l} is missing`, 60);
    if (kw === "default") return "otherwise";
    if (kw === "else") return l ? clip(l, 60) : "otherwise";
    return clip(l, 60) || kw;
  }
  if (kind === "catch") return l ? clip(`${kw} ${l}`, 60) : `on error`;
  if (kind === "finally") return "finally";
  if (kind === "try") return first && l ? clip(l, 60) : "";
  return clip(l, 60);
}

/** The opposite of a condition: `!ready` -> `ready`. */
function negate(cond: string): string {
  return /^![\w$.?()[\]]+$/.test(cond) ? cond.slice(1) : /^[\w$.?()[\]]+$/.test(cond) ? `not ${cond}` : `not (${cond})`;
}

function balanced(s: string): boolean {
  let d = 0;
  for (const ch of s) {
    if (ch === "(") d++;
    else if (ch === ")" && --d < 0) return false;
  }
  return d === 0;
}

type Unit = { u: "one"; n: SCall } | { u: "run"; calls: SCall[]; quiet: boolean; fails: boolean } | { u: "frag"; f: Fragment } | { u: "exit"; n: SExit };

export function sequence(o: SeqOptions): Sequence {
  const { tree, choices, grouping, levels, foldSteps, showHidden = false } = o;
  const main = o.main ?? null;
  const hidden = new Set(choices.hidden);
  const hiddenParts = new Set(choices.hiddenParts);
  const counts: Counts = { shown: 0, folded: 0, unknown: 0, packages: 0, closed: 0, hiddenCalls: hidden.size, hiddenParts: hiddenParts.size, smaller: 0, likely: 0 };
  const rows: Row[] = [];
  const seen: string[] = [];
  const see = (id: string) => void (seen.includes(id) || seen.push(id));
  const rootPart = partIdOf(tree.root.target!, grouping);

  const to = (c: SCall) => partOfCall(c, grouping);
  const dropped = (c: SCall): boolean => {
    if (hidden.has(c.key)) return true;
    const p = to(c);
    if (p && p !== rootPart && hiddenParts.has(p)) return true;
    return c.item.resolution === "external" && choices.packages === "none";
  };
  const gone = (c: SCall) => dropped(c) && !(showHidden && !(c.item.resolution === "external" && choices.packages === "none"));
  const open = (c: SCall) => isOpen(c, choices, levels, grouping, main);

  // Does anything the reader can see inside `nodes` leave the participant?
  const leaves = (nodes: SNode[], at: string): boolean =>
    nodes.some((n) => {
      if (n.t === "exit") return false;
      if (n.t === "block") return leaves(n.children, at);
      if (gone(n) || n.item.resolution === "unknown") return false;
      return to(n) !== at || (open(n) && leaves(n.children, at));
    });
  // A call the reader wrote a note on keeps its own row, or the note would vanish into a fold.
  const noted = (c: SCall) => choices.notes[c.key] !== undefined;
  // With the calls that matter picked, everything else is quiet and nothing else is: a call that
  // matters is drawn also when it stays inside its participant or has no known target.
  const quietCall = (c: SCall, at: string) => !noted(c) && (main ? !main.has(c.key) : (c.item.resolution === "unknown" && !c.target) || (to(c) === at && !(open(c) && leaves(c.children, at))));
  const quietNode = (n: SNode, at: string): boolean => {
    if (n.t === "exit") return endsOnError(n);
    if (n.t === "call") return gone(n) || quietCall(n, at);
    // A fragment the reader opened, or noted, keeps its own row.
    if (choices.open[n.key]) return false;
    // One that can end the function is part of the story, not a detail of it.
    return n.children.every((x) => quietNode(x, at)) && directCalls(n.children).some((c) => !gone(c));
  };

  const units = (nodes: SNode[], at: string): Unit[] => {
    const out: Unit[] = [];
    let i = 0;
    while (i < nodes.length) {
      const n = nodes[i];
      if (n.t === "exit") {
        out.push({ u: "exit", n });
        i++;
        continue;
      }
      if (n.t === "call" && gone(n)) {
        i++;
        continue;
      }
      if (quietNode(n, at)) {
        const run: SNode[] = [];
        let j = i;
        while (j < nodes.length && quietNode(nodes[j], at)) run.push(nodes[j++]);
        const calls = directCalls(run).filter((c) => !gone(c));
        const runOpen = calls.length > 0 && choices.open[RUN + calls[0].key] === true;
        // One smaller call is folded too, or every other row would be one.
        const fold = main ? calls.length > 0 : foldSteps && calls.length > 1;
        if (fold && !runOpen) out.push({ u: "run", calls, quiet: true, fails: run.some((x) => x.t === "exit") });
        else for (const x of run) pushOne(x);
        i = j;
        continue;
      }
      if (n.t === "call") {
        // The same call again and again, or one package used several times in a row.
        const pkg = n.item.resolution === "external" ? to(n) : null;
        let j = i + 1;
        const calls = [n];
        const start = i;
        let fails = false;
        while (j < nodes.length) {
          const m = nodes[j];
          if (m.t === "exit" && endsOnError(m) && nodes[j + 1]?.t === "call") {
            fails = true;
            j++;
            continue;
          }
          if (m.t !== "call") break;
          if (!gone(m)) {
            if (noted(m) || noted(n)) break;
            if (pkg ? m.item.resolution !== "external" || to(m) !== pkg : m.ref !== n.ref) break;
            calls.push(m);
          }
          j++;
        }
        if (calls.length > 1 && choices.open[RUN + n.key] !== true) out.push({ u: "run", calls, quiet: false, fails });
        else for (const x of nodes.slice(start, j)) pushOne(x);
        i = j;
        continue;
      }
      i = pushFragment(i);
    }
    return out;

    function pushOne(x: SNode) {
      if (x.t === "exit") out.push({ u: "exit", n: x });
      else if (x.t === "call") {
        if (!gone(x)) out.push({ u: "one", n: x });
      } else if (x.t === "block") out.push(...inlineOr(x, [x]));
    }
    function pushFragment(from: number): number {
      const first = nodes[from] as SBlock;
      const sections = [first];
      let j = from + 1;
      while (j < nodes.length) {
        const m = nodes[j];
        if (m.t !== "block" || !continuesFragment(sections[sections.length - 1], m)) break;
        sections.push(m);
        j++;
      }
      out.push(...inlineOr(first, sections));
      return j;
    }
    function inlineOr(first: SBlock, sections: SBlock[]): Unit[] {
      // The body of a local function runs right here: no frame around it.
      if (first.item.kind === "inline") return units(first.children, at);
      const kept = sections.filter((s) => hasRows(s.children, at));
      if (!kept.length) return [];
      const lost = sections.indexOf(kept[0]);
      const guard = lost > 0 && isElse(kept[0].item.kw) && !kept[0].item.label ? (lost === 1 ? clip(negate(guardText(first, true)), 60) : "otherwise") : undefined;
      return [{ u: "frag", f: { op: operator(kept), tone: TONE[kept[0].item.kind], sections: kept, guard } }];
    }
  };
  const hasRows = (nodes: SNode[], at: string): boolean => nodes.some((n) => (n.t === "exit" ? !endsOnError(n) : n.t === "call" ? !gone(n) : hasRows(n.children, at)));

  const row = (r: Partial<Row> & Pick<Row, "id" | "k" | "from" | "to">, depth: number, nest: number): Row => {
    const full: Row = { text: "", sub: null, call: null, calls: [], block: null, line: 0, openable: false, open: false, inside: 0, op: "", tone: "plain", ghost: false, note: null, match: "exact", fails: false, ...r, depth, nest };
    if (full.call && !full.note) full.note = choices.notes[full.id] ?? choices.notes[full.call.key] ?? null;
    rows.push(full);
    return full;
  };

  const inside = (c: SCall): number | null => (c.more ? null : directCalls(c.children).length);
  const closedCalls = (c: SCall): number => {
    let n = 0;
    const walk = (nodes: SNode[]) => nodes.forEach((x) => (x.t === "exit" ? 0 : (x.t === "call" && n++, walk(x.children))));
    walk(c.children);
    return n;
  };
  const count = (c: SCall) => {
    counts.shown++;
    if (c.item.resolution === "unknown") counts.unknown++;
    else if (c.item.resolution === "external") counts.packages++;
    if (matchOf(c) === "name") counts.likely++;
  };

  const emit = (nodes: SNode[], at: string, depth: number, nest: number) => {
    let last: Row | null = null;
    for (const x of units(nodes, at)) {
      if (x.u === "exit") {
        const e = x.n;
        if (endsOnError(e)) {
          if (last) last.fails = true;
          continue;
        }
        // Returns of inner functions are implied by their return arrow; only failures matter.
        if (depth > 0 && e.item.kind === "return") continue;
        // The last thing a function does is return; saying so adds nothing.
        if (e.item.kind === "return" && nest === 0) continue;
        const label = clip(e.item.label, 56);
        row({ id: e.key, k: "exit", from: at, to: at, text: e.item.kind === "throw" ? `throws ${label}`.trim() : label ? `returns ${label}` : "returns", line: e.item.line, tone: e.item.kind === "throw" ? "warn" : "plain" }, depth, nest);
        continue;
      }
      if (x.u === "run") {
        x.calls.forEach(count);
        // What a folded call does inside is not drawn either: it is counted with the closed calls.
        for (const c of x.calls) counts.closed += closedCalls(c);
        const first = x.calls[0];
        const names = [...new Set(x.calls.map((c) => shortCall(c)))];
        if (x.quiet) {
          const unknown = x.calls.filter((c) => c.item.resolution === "unknown").length;
          const internal = x.calls.length - unknown;
          counts.folded += x.calls.length;
          if (main) counts.smaller += x.calls.length;
          const words = main ? `${x.calls.length} smaller ${x.calls.length === 1 ? "call" : "calls"}` : [internal ? `${internal} internal ${internal === 1 ? "step" : "steps"}` : "", unknown ? `${unknown} unknown ${unknown === 1 ? "call" : "calls"}` : ""].filter(Boolean).join(", ");
          last = row({ id: RUN + first.key, k: "steps", from: at, to: at, text: words, sub: names.join(", "), call: first, calls: x.calls, line: first.item.line, openable: true, inside: x.calls.length, fails: x.fails, tone: internal && !main ? "method" : "plain" }, depth, nest);
        } else {
          const p = to(first)!;
          see(p);
          counts.folded += x.calls.length;
          const same = names.length === 1;
          last = row({ id: RUN + first.key, k: p === at ? "self" : "call", from: at, to: p, text: same ? `${names[0]}() ×${x.calls.length}` : clip(names.join(", "), 48), sub: same ? docOf(first) : `${x.calls.length} calls`, call: first, calls: x.calls, line: first.item.line, openable: true, inside: x.calls.length, match: matchOf(first), fails: x.fails, ghost: dropped(first) }, depth, nest);
        }
        continue;
      }
      if (x.u === "frag") {
        fragment(x.f, at, depth, nest);
        continue;
      }
      last = one(x.n, at, depth, nest);
    }
  };

  const fragment = (f: Fragment, at: string, depth: number, nest: number) => {
    const first = f.sections[0];
    const calls = f.sections.flatMap((s) => directCalls(s.children)).filter((c) => !gone(c));
    // Only exits inside: a guard. One line says it.
    if (!calls.length) {
      for (const s of f.sections) {
        const exits = exitsIn(s.children).filter((e) => depth === 0 || e.item.kind === "throw");
        const e = exits[exits.length - 1];
        if (!e) continue;
        const label = clip(e.item.label, 44);
        row({ id: s.key, k: "exit", from: at, to: at, block: s, op: "opt", text: `${(s === first && f.guard) || guardText(s, true) || s.item.kw}: ${e.item.kind === "throw" ? "throws" : "returns"}${label ? ` ${label}` : ""}`, line: s.item.line, tone: e.item.kind === "throw" ? "warn" : "cond" }, depth, nest);
      }
      return;
    }
    const allQuiet = (foldSteps || !!main) && f.sections.every((s) => directCalls(s.children).every((c) => gone(c) || quietCall(c, at)));
    const isShown = choices.open[first.key] ?? !allQuiet;
    row({ id: first.key, k: "frame", from: at, to: at, block: first, op: f.op, text: f.guard ?? guardText(first, true), tone: f.tone, line: first.item.line, openable: true, open: isShown, calls, call: null, inside: calls.length, sub: isShown ? null : [...new Set(calls.map(shortCall))].join(", ") }, depth, nest);
    if (isShown) {
      f.sections.forEach((s, i) => {
        if (i > 0) row({ id: s.key, k: "section", from: at, to: at, block: s, op: f.op, text: guardText(s, false), tone: TONE[s.item.kind], line: s.item.line }, depth, nest);
        emit(s.children, at, depth, nest + 1);
      });
    } else calls.forEach((c) => (count(c), counts.folded++, (counts.closed += closedCalls(c)), main && !main.has(c.key) && counts.smaller++));
    row({ id: `${first.key} end`, k: "frameEnd", from: at, to: at, op: f.op, tone: f.tone, open: isShown }, depth, nest);
  };

  /** Without a sentence about it, the file tells one `run` from another. */
  const where = (c: SCall): string | null => (grouping.group === "folder" && c.target && c.target.path !== c.parent?.target?.path ? `in ${fileName(c.target.path)}` : null);

  const one = (c: SCall, at: string, depth: number, nest: number): Row => {
    count(c);
    const p = to(c);
    const ghost = dropped(c);
    const base = { id: c.key, call: c, calls: [c], line: c.item.line, ghost, match: matchOf(c), text: callText(c), sub: docOf(c) ?? where(c) };
    if (p === null) {
      return row({ ...base, k: "lost", from: at, to: at, sub: c.item.external ? `on ${c.item.external}` : null }, depth, nest);
    }
    see(p);
    const isShown = open(c);
    const mine = row({ ...base, k: p === at ? "self" : "call", from: at, to: p, openable: canOpen(c), open: isShown, inside: inside(c) }, depth, nest);
    if (!isShown) {
      counts.closed += closedCalls(c);
      return mine;
    }
    const before = rows.length;
    emit(c.children, p, depth + 1, nest);
    const back = givesBack(c.target);
    // The return arrow closes an opened call. Without a type there is nothing to say.
    if (p !== at && rows.length > before) row({ id: `${c.key} ret`, k: "ret", from: p, to: at, text: back ? clip(back, 44) : "", call: null, line: c.item.line, ghost }, depth, nest);
    return mine;
  };

  see(rootPart);
  const root = tree.root;
  row({ id: ROOT, k: "entry", from: rootPart, to: rootPart, text: callText(root), sub: null, call: root, calls: [root], line: root.item.line, open: true }, 0, 0);
  emit(root.children, rootPart, 0, 0);
  const back = givesBack(root.target);
  if (back) row({ id: `${ROOT} ret`, k: "ret", from: rootPart, to: "", text: clip(back, 60), line: root.target!.end }, 0, 0);

  // The start first, then what the reader or the screen already ordered, then new ones: repo
  // code in the order it is reached, packages at the right.
  const known = (o.known ?? []).filter((id) => seen.includes(id));
  const fresh = seen.filter((id) => !known.includes(id));
  const parts = known.length ? [...known, ...fresh] : [...fresh.filter((id) => !id.startsWith("pk:")), ...fresh.filter((id) => id.startsWith("pk:"))];
  return { parts, rows, counts };
}

function exitsIn(nodes: SNode[], out: SExit[] = []): SExit[] {
  for (const n of nodes) {
    if (n.t === "exit") {
      if (!endsOnError(n)) out.push(n);
    } else if (n.t === "block") exitsIn(n.children, out);
  }
  return out;
}

export function shortCall(c: SCall): string {
  return c.target ? lastName(c.target.name) : clip(cleanLabel(c.item.label).replace(/^(this|self)\./, ""), 28);
}

function docOf(c: SCall): string | null {
  const d = c.target?.doc?.replace(/\s+/g, " ").trim();
  if (!d) return null;
  const m = /^(.+?[.!?])(\s|$)/.exec(d);
  return m ? m[1] : d;
}

/** Whether to fold internal steps when the reader has not said: with 1 or 2 participants they are the story. */
export const foldByDefault = (parts: number): boolean => parts >= MIN_PARTS;

// ---------- positions ----------

export const ROW_H = { entry: 38, call: 35, self: 30, lost: 28, steps: 26, frame: 28, section: 26, frameEnd: 10, exit: 24, ret: 24, retQuiet: 6, note: 20 } as const;

/** How far down its row a message's arrow is. */
export const ARROW = { call: 25, self: 21 } as const;

export interface PlacedRow extends Row {
  y: number;
  h: number;
  /** Open activations on the two lifelines, for the offset of the arrow's ends. */
  fromBars: number;
  toBars: number;
}
export interface Bar {
  part: string;
  y1: number;
  y2: number;
  level: number;
  id: string;
}
export interface FrameBox {
  id: string;
  y1: number;
  y2: number;
  nest: number;
  tone: Tone;
  sections: { y: number; tone: Tone }[];
}
export interface SeqLayout {
  rows: PlacedRow[];
  bars: Bar[];
  frames: FrameBox[];
  x: Map<string, number>;
  gap: number;
  width: number;
  height: number;
  headW: number;
}

export const HEAD_MAX = 156;
export const HEAD_H = 46;
const GAP_MIN = 104;
const GAP_MAX = 172;
/** Room for the caller's arrow on the left and for labels past the last lifeline. */
export const LEFT = 86;
const RIGHT = 190;

export function rowHeight(r: Row): number {
  const note = r.note ? ROW_H.note : 0;
  if (r.k === "frame") return ROW_H.frame;
  if (r.k === "frameEnd") return r.open ? ROW_H.frameEnd : 4;
  if (r.k === "ret") return r.text ? ROW_H.ret : ROW_H.retQuiet;
  return ROW_H[r.k] + note;
}

export function layoutSequence(s: Sequence, available: number): SeqLayout {
  const n = s.parts.length;
  const gap = n > 1 ? Math.max(GAP_MIN, Math.min(GAP_MAX, Math.floor((available - LEFT - RIGHT) / (n - 1)))) : GAP_MAX;
  const x = new Map(s.parts.map((id, i) => [id, LEFT + i * gap]));
  const width = Math.max(available, LEFT + (n - 1) * gap + RIGHT);

  const rows: PlacedRow[] = [];
  const bars: Bar[] = [];
  const frames: FrameBox[] = [];
  const active = new Map<string, number>();
  const level = (p: string) => active.get(p) ?? 0;
  const openCalls: { row: PlacedRow; bar: Bar }[] = [];
  const openFrames: FrameBox[] = [];
  let y = 8;
  /** Ends the bars of calls whose rows are over: the next row is at `depth`. */
  const closeTo = (depth: number, at: number) => {
    while (openCalls.length && openCalls[openCalls.length - 1].row.depth >= depth) {
      const { bar } = openCalls.pop()!;
      bar.y2 = at;
      active.set(bar.part, level(bar.part) - 1);
    }
  };
  for (const r of s.rows) {
    const h = rowHeight(r);
    const isRet = r.k === "ret";
    if (!isRet && r.k !== "entry") closeTo(r.depth, y);
    const p: PlacedRow = { ...r, y, h, fromBars: level(r.from), toBars: level(r.to) };
    rows.push(p);
    const arrow = y + ARROW[r.k === "self" ? "self" : "call"];
    if (r.k === "entry" || r.k === "call" || r.k === "self") {
      const bar: Bar = { part: r.to, y1: arrow, y2: arrow + 9, level: level(r.to), id: r.id };
      if (r.k !== "self" || r.open) bars.push(bar);
      if (r.k === "entry" || r.open) {
        active.set(r.to, level(r.to) + 1);
        openCalls.push({ row: p, bar });
        if (r.k === "entry") p.depth = -1;
      }
    } else if (r.k === "frame") {
      const f: FrameBox = { id: r.id, y1: y + 3, y2: y, nest: r.nest, tone: r.tone, sections: [] };
      frames.push(f);
      openFrames.push(f);
    } else if (r.k === "section") openFrames[openFrames.length - 1]?.sections.push({ y: y + 2, tone: r.tone });
    else if (r.k === "frameEnd") {
      const f = openFrames.pop();
      if (f) f.y2 = y + h - 4;
    } else if (isRet) closeTo(r.depth, y + (r.text ? 17 : 4));
    y += h;
  }
  closeTo(-2, y);
  return { rows, bars, frames, x, gap, width, height: y + 16, headW: Math.min(HEAD_MAX, gap - 10) };
}

/** A long name on two lines, broken where the name itself has a seam. */
export function wrapName(name: string, chars: number): string[] {
  if (name.length <= chars) return [name];
  let cut = -1;
  for (let i = 1; i <= Math.min(chars, name.length - 1); i++) if (/[a-z0-9][A-Z]|[-_./:][^-_./:]/.test(name.slice(i - 1, i + 1))) cut = i;
  if (cut < chars / 3) cut = chars;
  const rest = name.slice(cut);
  return [name.slice(0, cut), rest.length > chars ? middleEllipsis(rest, chars) : rest];
}

/** Rows that touch a vertical window, by binary search. */
export function rowsIn(rows: PlacedRow[], top: number, bottom: number): [number, number] {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (rows[m].y + rows[m].h < top) lo = m + 1;
    else hi = m;
  }
  const first = lo;
  hi = rows.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (rows[m].y <= bottom) lo = m + 1;
    else hi = m;
  }
  return [first, lo];
}

const STEPS = new Set<RowKind>(["entry", "call", "self", "lost", "steps", "frame", "exit"]);
/** Rows the reader steps through. */
export const isStep = (r: Row): boolean => STEPS.has(r.k);

// ---------- how to start ----------

const BUSY = 46;
const THIN = 7;
/** Columns a pane of ordinary width shows without scrolling sideways. */
const FITS = 6;
/** Which grouping to prefer when several read equally well: a type's name says the most. */
const GROUP_COST: Record<Group, number> = { class: 0, file: 0.3, folder: 0.8, function: 1.6 };

export interface View {
  grouping: Grouping;
  levels: number;
  foldSteps: boolean;
}

/** Packages get a column each while the drawing stays within 8, else they share one. */
export function groupingFor(tree: StoryTree, choices: Choices, group: Group, folderDepth: number, levels: number, main: ReadonlySet<string> | null = null): Grouping {
  const each: Grouping = { group, folderDepth, mergePackages: false };
  if (choices.packages !== "auto") return { ...each, mergePackages: choices.packages === "together" };
  const parts = sequence({ tree, choices: { ...choices, open: {} }, grouping: each, levels, foldSteps: false, main }).parts;
  const packages = parts.filter((p) => p.startsWith("pk:")).length;
  return { ...each, mergePackages: packages > 1 && parts.length > MAX_PARTS };
}

/**
 * How to draw the story before the reader has a say: what the start does plus one level, with a
 * grouping that gives 3 to 8 participants. A long start opens no calls; a start that only hands
 * over opens further. What the reader has already set is kept.
 */
export function chooseView(tree: StoryTree, choices: Choices, folderDepth: number, maxLevels: number, main: ReadonlySet<string> | null = null): View {
  const depths = choices.levels.sequence !== null ? [choices.levels.sequence] : [2, 1, 3, 4].filter((l) => l === 1 || l <= Math.max(2, maxLevels));
  const groups: Group[] = choices.group.sequence ? [choices.group.sequence] : ["class", "file", "folder", "function"];
  let best: { cost: number; view: View } | null = null;
  for (const levels of depths) {
    for (const group of groups) {
      const grouping = groupingFor(tree, choices, group, folderDepth, levels, main);
      const plain = { tree, choices: { ...choices, open: {} }, grouping, levels, main };
      const ids = sequence({ ...plain, foldSteps: false }).parts;
      const parts = ids.length;
      const alone = ids.filter((id) => !id.startsWith("pk:")).length < 2;
      const foldSteps = choices.foldSteps ?? foldByDefault(parts);
      const rows = sequence({ ...plain, foldSteps }).rows.filter(isStep).length;
      const cost =
        (parts < MIN_PARTS ? (MIN_PARTS - parts) * 2 : Math.max(0, parts - FITS) * 0.35 + Math.max(0, parts - MAX_PARTS) * 0.5) +
        (rows > BUSY ? 1 + (rows - BUSY) / 12 : rows < THIN ? (THIN - rows) * 0.5 : 0) +
        (levels === 1 ? 1.2 : (levels - 2) * 1) +
        // One column of repo code among packages hides who does what.
        (alone ? 2 : 0) +
        GROUP_COST[group];
      if (!best || cost < best.cost) best = { cost, view: { grouping, levels, foldSteps } };
    }
  }
  return best!.view;
}
