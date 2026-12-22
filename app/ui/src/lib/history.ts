// Location history: every go-to-definition and file open pushes where the reader was; plain
// focus clicks do not. Back and Forward walk the stack (spec section 2, "History").
import type { Diagram } from "../ipc/bindings/Diagram";

/** What the main area shows. `file` reads its path from the open file. */
export type Page =
  | { kind: "file" }
  /** One folder of the map ("" for the root). */
  | { kind: "map"; path: string }
  /** What happens when a function runs. */
  | { kind: "story"; path: string; unit: string; diagram?: Diagram | null }
  /** How one place reaches another. */
  | { kind: "paths"; from: string; to: string }
  /** Languages, tiers and every module. */
  | { kind: "about" }
  | { kind: "compare" };

export interface Location {
  /** Not set for a file. */
  page?: Exclude<Page, { kind: "file" }>;
  path: string;
  /** Symbol to focus (a card name). */
  symbol: string | null;
  line: number | null;
  /** The card that was selected, restored on Back. */
  selection: string | null;
  /** Scroll offset of the reading list, restored on Back. */
  scroll: number;
}

export interface History {
  back: Location[];
  forward: Location[];
}

export const EMPTY_HISTORY: History = { back: [], forward: [] };
const LIMIT = 100;

/** Records `from` before navigating somewhere new; clears the forward stack. */
export function push(h: History, from: Location): History {
  const last = h.back[h.back.length - 1];
  if (last && sameSpot(last, from)) return { back: h.back, forward: [] };
  return { back: [...h.back, from].slice(-LIMIT), forward: [] };
}

/** Goes back: returns the destination and the new stacks, with `current` saved for Forward. */
export function goBack(h: History, current: Location): { to: Location; history: History } | null {
  const to = h.back[h.back.length - 1];
  if (!to) return null;
  return { to, history: { back: h.back.slice(0, -1), forward: [...h.forward, current] } };
}

export function goForward(h: History, current: Location): { to: Location; history: History } | null {
  const to = h.forward[h.forward.length - 1];
  if (!to) return null;
  return { to, history: { back: [...h.back, current], forward: h.forward.slice(0, -1) } };
}

/** A place that is not a file. */
export function pageLocation(page: Exclude<Page, { kind: "file" }>): Location {
  return { page, path: "", symbol: null, line: null, selection: null, scroll: 0 };
}

export function samePage(a: Page, b: Page): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "map" && b.kind === "map") return a.path === b.path;
  if (a.kind === "story" && b.kind === "story") return a.path === b.path && a.unit === b.unit && a.diagram?.id === b.diagram?.id;
  if (a.kind === "paths" && b.kind === "paths") return a.from === b.from && a.to === b.to;
  return true;
}

function sameSpot(a: Location, b: Location) {
  if (a.page || b.page) return !!a.page && !!b.page && samePage(a.page, b.page);
  return a.path === b.path && a.selection === b.selection && a.symbol === b.symbol && Math.abs(a.scroll - b.scroll) < 2;
}

/** "lifecycle.ts · startAgentRun": the title of a Back or Forward button. */
export function describe(l: Location): string {
  if (l.page) {
    if (l.page.kind === "map") return l.page.path ? `the map of ${l.page.path}` : "the map";
    if (l.page.kind === "story") return l.page.diagram?.title ?? `the story of ${l.page.unit}`;
    return { paths: "the path search", about: "about this repo", compare: "the comparison" }[l.page.kind];
  }
  const file = l.path.slice(l.path.lastIndexOf("/") + 1);
  const what = l.selection ?? l.symbol;
  return what ? `${file} · ${what}` : file;
}
