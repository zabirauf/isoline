// What the reader changed about a diagram: folds, hidden parts, names, order and notes. Kept as
// choices about calls and participants (never a picture), so they apply again to newer code.
import type { StoryTree } from "./storyTree";
import { ROOT, SEP } from "./storyTree";

export type Group = "folder" | "file" | "class" | "function";
export type Drawing = "sequence" | "dataflow" | "architecture";
export type Packages = "auto" | "each" | "together" | "none";

export interface Choices {
  v: 1;
  /** Calls opened from the root down, per drawing; null picks a depth that reads well. */
  levels: Record<Drawing, number | null>;
  /** How functions are gathered, per drawing; null picks one that gives about 3 to 8 parts. */
  group: Record<Drawing, Group | null>;
  /** Calls, blocks and runs opened (true) or folded (false) by hand. */
  open: Record<string, boolean>;
  hidden: string[];
  hiddenParts: string[];
  /** Participants that show the calls into them, and nothing of what they do. */
  foldedParts: string[];
  names: Record<string, string>;
  order: string[];
  notes: Record<string, string>;
  packages: Packages;
  /** Fold calls that stay inside a participant; null folds them when there are 3 or more. */
  foldSteps: boolean | null;
  /** Show every call. Otherwise each function shows the calls that matter and folds the rest. */
  all: boolean;
}

export const NO_CHOICES: Choices = {
  v: 1,
  levels: { sequence: null, dataflow: null, architecture: null },
  group: { sequence: null, dataflow: null, architecture: null },
  open: {},
  hidden: [],
  hiddenParts: [],
  foldedParts: [],
  names: {},
  order: [],
  notes: {},
  packages: "auto",
  foldSteps: null,
  all: false,
};

export const RUN = "run ";
const with_ = (xs: string[], x: string) => (xs.includes(x) ? xs : [...xs, x]);
const without = (xs: string[], x: string) => xs.filter((y) => y !== x);

export type Edit =
  | { t: "open"; key: string; open: boolean }
  | { t: "levels"; drawing: Drawing; levels: number }
  | { t: "group"; drawing: Drawing; group: Group }
  | { t: "hide" | "show"; key: string }
  | { t: "hidePart" | "showPart"; id: string }
  | { t: "showAll" }
  | { t: "foldPart"; id: string; folded: boolean; keys: string[] }
  | { t: "name"; id: string; name: string }
  | { t: "order"; ids: string[] }
  | { t: "note"; key: string; text: string }
  | { t: "packages"; packages: Packages }
  | { t: "foldSteps"; on: boolean }
  | { t: "all"; on: boolean };

export function applyEdit(c: Choices, e: Edit): Choices {
  switch (e.t) {
    case "open":
      return c.open[e.key] === e.open ? c : { ...c, open: { ...c.open, [e.key]: e.open } };
    case "levels":
      // A new depth is a fresh start: folds made by hand at another depth would look random.
      return { ...c, levels: { ...c.levels, [e.drawing]: e.levels }, open: {} };
    case "group":
      return { ...c, group: { ...c.group, [e.drawing]: e.group } };
    case "hide":
      return { ...c, hidden: with_(c.hidden, e.key) };
    case "show":
      return { ...c, hidden: without(c.hidden, e.key) };
    case "hidePart":
      return { ...c, hiddenParts: with_(c.hiddenParts, e.id) };
    case "showPart":
      return { ...c, hiddenParts: without(c.hiddenParts, e.id) };
    case "showAll":
      return { ...c, hidden: [], hiddenParts: [] };
    case "foldPart": {
      const open = { ...c.open };
      for (const k of e.keys) delete open[k];
      return { ...c, open, foldedParts: e.folded ? with_(c.foldedParts, e.id) : without(c.foldedParts, e.id) };
    }
    case "name": {
      const names = { ...c.names };
      if (e.name.trim()) names[e.id] = e.name.trim();
      else delete names[e.id];
      return { ...c, names };
    }
    case "order":
      return { ...c, order: e.ids };
    case "note": {
      const notes = { ...c.notes };
      if (e.text.trim()) notes[e.key] = e.text.trim();
      else delete notes[e.key];
      return { ...c, notes };
    }
    case "packages":
      return { ...c, packages: e.packages };
    case "foldSteps":
      return { ...c, foldSteps: e.on };
    case "all":
      return c.all === e.on ? c : { ...c, all: e.on };
  }
}

// ---------- undo ----------

export interface Undoable {
  past: Choices[];
  now: Choices;
  future: Choices[];
}
const UNDO_LIMIT = 200;

export const startUndo = (now: Choices): Undoable => ({ past: [], now, future: [] });

export function edit(u: Undoable, e: Edit): Undoable {
  const now = applyEdit(u.now, e);
  return now === u.now ? u : { past: [...u.past.slice(-UNDO_LIMIT + 1), u.now], now, future: [] };
}
export function undo(u: Undoable): Undoable {
  if (!u.past.length) return u;
  return { past: u.past.slice(0, -1), now: u.past[u.past.length - 1], future: [u.now, ...u.future] };
}
export function redo(u: Undoable): Undoable {
  if (!u.future.length) return u;
  return { past: [...u.past, u.now], now: u.future[0], future: u.future.slice(1) };
}

// ---------- saving ----------

export function encodeChoices(c: Choices): string {
  return JSON.stringify(c);
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
function record<T>(x: unknown, ok: (v: unknown) => v is T): Record<string, T> {
  if (!x || typeof x !== "object" || Array.isArray(x)) return {};
  return Object.fromEntries(Object.entries(x).filter((e): e is [string, T] => ok(e[1])));
}
const isStr = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const GROUPS: unknown[] = ["folder", "file", "class", "function"];

/** Reads saved choices; null when they were made by a newer version or are not choices at all. */
export function decodeChoices(state: string): Choices | null {
  let raw: unknown;
  try {
    raw = JSON.parse(state);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  const g = (r.group && typeof r.group === "object" ? r.group : {}) as Record<string, unknown>;
  const group = (d: Drawing) => (GROUPS.includes(g[d]) ? (g[d] as Group) : null);
  const l = (r.levels && typeof r.levels === "object" ? r.levels : {}) as Record<string, unknown>;
  const level = (d: Drawing) => (typeof l[d] === "number" && l[d] >= 1 && l[d] <= 9 ? Math.round(l[d]) : null);
  return {
    v: 1,
    levels: { sequence: level("sequence"), dataflow: level("dataflow"), architecture: level("architecture") },
    group: { sequence: group("sequence"), dataflow: group("dataflow"), architecture: group("architecture") },
    open: record(r.open, isBool),
    hidden: strings(r.hidden),
    hiddenParts: strings(r.hiddenParts),
    foldedParts: strings(r.foldedParts),
    names: record(r.names, isStr),
    order: strings(r.order),
    notes: record(r.notes, isStr),
    packages: r.packages === "each" || r.packages === "together" || r.packages === "none" ? r.packages : "auto",
    foldSteps: typeof r.foldSteps === "boolean" ? r.foldSteps : null,
    all: r.all === true,
  };
}

/** The call or block a choice is about (a run is named by its first call). */
export const keyOfChoice = (k: string): string => (k.startsWith(RUN) ? k.slice(RUN.length) : k);

/** Calls that must be loaded before the choices can be applied, outermost first. */
export function callsToLoad(c: Choices): string[] {
  const keys = new Set<string>();
  const all = [...Object.entries(c.open).filter(([, o]) => o).map(([k]) => keyOfChoice(k)), ...parentsOf([...Object.keys(c.open), ...c.hidden, ...Object.keys(c.notes)].map(keyOfChoice))];
  for (const k of all) if (k !== ROOT) keys.add(k);
  return [...keys].sort((a, b) => a.split(SEP).length - b.split(SEP).length);
}

function parentsOf(keys: string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const parts = k.split(SEP);
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join(SEP));
  }
  return out;
}

/**
 * Drops the choices whose call, block or participant is no longer in the story and says how many
 * there were. `parts` are the ids of every participant the story can have, in any grouping.
 */
export function prune(c: Choices, tree: StoryTree, parts: ReadonlySet<string>): { choices: Choices; dropped: number } {
  let dropped = 0;
  const has = (k: string) => tree.byKey.has(keyOfChoice(k));
  const list = (xs: string[], ok: (x: string) => boolean) => {
    const kept = xs.filter(ok);
    dropped += xs.length - kept.length;
    return kept;
  };
  const rec = <T>(r: Record<string, T>, ok: (x: string) => boolean): Record<string, T> => {
    const kept = Object.entries(r).filter(([k]) => ok(k));
    dropped += Object.keys(r).length - kept.length;
    return Object.fromEntries(kept);
  };
  const part = (id: string) => parts.has(id);
  const choices: Choices = {
    ...c,
    open: rec(c.open, has),
    hidden: list(c.hidden, has),
    notes: rec(c.notes, has),
    hiddenParts: list(c.hiddenParts, part),
    foldedParts: list(c.foldedParts, part),
    names: rec(c.names, part),
    // The order is only a preference; a participant that left it is not worth a message.
    order: c.order.filter(part),
  };
  return { choices, dropped };
}
