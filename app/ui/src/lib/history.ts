// Where the reader is and where they have been. One list of entries with a cursor, as in a
// browser. Each entry keeps the place and how it looked when it was left (selection, scroll,
// opened steps), so Back and Forward show it as it was and not from the start.
import type { Diagram } from "../ipc/bindings/Diagram";
import type { PrRef } from "./prs";

export type Place =
  /** One folder of the map ("" for the root). */
  | { kind: "map"; path: string }
  | { kind: "file"; path: string; symbol?: string | null; line?: number | null }
  /** Where a reader picks something to follow. */
  | { kind: "flows" }
  /** What happens when a function runs. */
  | { kind: "flow"; path: string; unit: string; diagram?: Diagram | null }
  /** How one place reaches another. */
  | { kind: "connect"; from: string; to: string }
  /** What differs between two revisions, or in a pull request. */
  | { kind: "changes"; pr?: PrRef | null }
  /** The written overview, folder groups and languages. */
  | { kind: "about" };

export interface Entry {
  /** Names the visit: two visits of one place are two entries. */
  id: number;
  place: Place;
  /** What the page asked to have kept, in its own shape. Null until the entry is left. */
  view: unknown;
}

export interface History {
  entries: Entry[];
  at: number;
  next: number;
}

const LIMIT = 100;

export const startHistory = (place: Place): History => ({ entries: [{ id: 1, place, view: null }], at: 0, next: 2 });
export const current = (h: History): Entry => h.entries[h.at];
export const canBack = (h: History) => h.at > 0;
export const canForward = (h: History) => h.at < h.entries.length - 1;

export function samePlace(a: Place, b: Place): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "map" && b.kind === "map") return a.path === b.path;
  if (a.kind === "file" && b.kind === "file") return a.path === b.path && (a.symbol ?? null) === (b.symbol ?? null) && (a.line ?? null) === (b.line ?? null);
  if (a.kind === "flow" && b.kind === "flow") return a.path === b.path && a.unit === b.unit && a.diagram?.id === b.diagram?.id;
  if (a.kind === "connect" && b.kind === "connect") return a.from === b.from && a.to === b.to;
  if (a.kind === "changes" && b.kind === "changes") return a.pr?.number === b.pr?.number;
  return true;
}

const keep = (h: History, view: unknown): Entry[] => h.entries.map((e, i) => (i === h.at ? { ...e, view } : e));

/** Goes somewhere new. `view` is how the place being left looks. What was ahead is dropped. */
export function visit(h: History, place: Place, view: unknown): History {
  if (samePlace(current(h).place, place)) return h;
  const past = keep(h, view).slice(0, h.at + 1).slice(-(LIMIT - 1));
  return { entries: [...past, { id: h.next, place, view: null }], at: past.length, next: h.next + 1 };
}

/** The same visit under a more exact name (a folder that shows its only child, a search being typed). */
export function refine(h: History, place: Place): History {
  if (samePlace(current(h).place, place)) return h;
  return { ...h, entries: h.entries.map((e, i) => (i === h.at ? { ...e, place } : e)) };
}

/** Moves the cursor by `steps` (negative is back); null when there is nothing there. */
export function travel(h: History, steps: number, view: unknown): History | null {
  const at = h.at + steps;
  if (!steps || at < 0 || at >= h.entries.length) return null;
  return { ...h, entries: keep(h, view), at };
}

const lastPart = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** "lifecycle.ts, startAgentRun": an entry in the Back list and in the buttons' titles. */
export function describe(p: Place, repo = "the map"): string {
  switch (p.kind) {
    case "map":
      return p.path ? folderName(p.path) : repo;
    case "file":
      return p.symbol ? `${lastPart(p.path)}, ${p.symbol}` : lastPart(p.path);
    case "flows":
      return "Flows";
    case "flow":
      return p.diagram?.title ?? `Flow of ${p.unit}`;
    case "connect":
      return p.from && p.to ? `${lastPart(p.from.replace("#", "/"))} to ${lastPart(p.to.replace("#", "/"))}` : "Connect two places";
    case "changes":
      return p.pr ? `Pull request #${p.pr.number}` : "Changes";
    case "about":
      return "About this repo";
  }
}

/** `src/*` is the box that gathers a folder's small parts. */
export function folderName(path: string): string {
  return path.endsWith("/*") || path === "*" ? "smaller parts" : lastPart(path);
}

/** Which of the three places in the bar this belongs to. */
export type Area = "map" | "flows" | "changes";
export function areaOf(p: Place): Area {
  if (p.kind === "flows" || p.kind === "flow" || p.kind === "connect") return "flows";
  return p.kind === "changes" ? "changes" : "map";
}

export interface Crumb {
  label: string;
  /** Null for where the reader stands. */
  to: Place | null;
  /** Names from code are set in the code face. */
  code?: boolean;
}

/** The steps from the repo down to where the reader stands. */
export function trail(p: Place, repo: string): Crumb[] {
  const root: Crumb = { label: repo, to: { kind: "map", path: "" } };
  const folders = (path: string): Crumb[] => {
    const parts = path.split("/");
    return parts.map((_, i) => {
      const at = parts.slice(0, i + 1).join("/");
      return { label: folderName(at), to: { kind: "map", path: at } };
    });
  };
  const inFile = (path: string): Crumb[] => {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return [root, ...(dir ? folders(dir) : []), { label: lastPart(path), to: { kind: "file", path }, code: true }];
  };
  const flows: Crumb = { label: "Flows", to: { kind: "flows" } };
  const end = (cs: Crumb[]): Crumb[] => cs.map((c, i) => (i === cs.length - 1 ? { ...c, to: null } : c));
  switch (p.kind) {
    case "map":
      return end(p.path ? [root, ...folders(p.path)] : [root]);
    case "file":
      return end(inFile(p.path));
    case "flow":
      return end([...inFile(p.path), { label: p.unit, to: null, code: true }]);
    case "flows":
      return end([root, flows]);
    case "connect":
      return end([root, flows, { label: "Connect two places", to: null }]);
    case "changes":
      return end([root, { label: "Changes", to: { kind: "changes" } }, ...(p.pr ? [{ label: `#${p.pr.number} ${p.pr.title}`.trim(), to: null }] : [])]);
    case "about":
      return end([root, { label: "About this repo", to: null }]);
  }
}
