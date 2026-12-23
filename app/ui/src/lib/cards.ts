// Order, roles and relations of one file's function cards.
// The backend sends the calls between cards (`FileView.links`, read from each function's story)
// and who uses the file (`FileView.usedBy`); these helpers shape them for the reading list.
import type { FnCard } from "../ipc/bindings/FnCard";
import type { FnLink } from "../ipc/bindings/FnLink";
import type { FileView } from "../ipc/bindings/FileView";
import type { ImportModule } from "../ipc/bindings/ImportModule";
import type { ImportSym } from "../ipc/bindings/ImportSym";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import type { UseRef } from "../ipc/bindings/UseRef";

export type Order = "role" | "file";

/** What a function is to the rest of the repo. */
export type Role = "outside" | "inside" | "test";

type RoleCard = Pick<FnCard, "exported" | "externalCallers" | "test">;

/** Exported or called from another file: part of what the file offers. Otherwise a helper. */
export function roleOf(c: RoleCard): Role {
  if (c.test) return "test";
  return c.exported || c.externalCallers > 0 ? "outside" : "inside";
}

export interface CardGroup<T> {
  role: Role | "all";
  title: string;
  subtitle: string;
  cards: T[];
}

const GROUPS: [Role, string, string][] = [
  ["outside", "Used from outside", "exported or called from other files, most called first"],
  ["inside", "Used only here", "helpers, each before what it calls"],
  ["test", "Tests", "not counted as callers above"],
];

/**
 * The reading list. By role: what other files use first (most callers first), then the helpers
 * (callers before what they call), then tests. By file: one group in source order.
 */
export function groupCards<T extends RoleCard & Pick<FnCard, "level" | "start">>(cards: T[], order: Order): CardGroup<T>[] {
  if (order === "file") return cards.length ? [{ role: "all", title: "In file order", subtitle: "as the code reads", cards: cards.slice().sort((a, b) => a.start - b.start) }] : [];
  return GROUPS.map(([role, title, subtitle]) => {
    const list = cards.filter((c) => roleOf(c) === role);
    if (role === "outside") list.sort((a, b) => b.externalCallers - a.externalCallers || b.level - a.level || a.start - b.start);
    else if (role === "inside") list.sort((a, b) => b.level - a.level || a.start - b.start);
    else list.sort((a, b) => a.start - b.start);
    return { role, title, subtitle, cards: list };
  }).filter((g) => g.cards.length > 0);
}

/** One end of a call between two cards: the other card, and the line of the first call. */
export interface Rel {
  name: string;
  line: number;
  count: number;
  /** The unit inside the caller that makes the call, when it is not the card itself. */
  via: string | null;
  /** The other card is a test. */
  test: boolean;
}

export interface Relations {
  calls: Map<string, Rel[]>;
  callers: Map<string, Rel[]>;
}

/** Calls and callers of every card, in the order the backend lists the links, tests last. */
export function relations(links: FnLink[], tests: ReadonlySet<string> = new Set()): Relations {
  const calls = new Map<string, Rel[]>();
  const callers = new Map<string, Rel[]>();
  const push = (m: Map<string, Rel[]>, k: string, r: Rel) => {
    const l = m.get(k);
    if (l) l.push(r);
    else m.set(k, [r]);
  };
  for (const l of links) {
    push(calls, l.from, { name: l.to, line: l.line, count: l.count, via: l.via, test: tests.has(l.to) });
    push(callers, l.to, { name: l.from, line: l.line, count: l.count, via: l.via, test: tests.has(l.from) });
  }
  for (const m of [calls, callers]) for (const l of m.values()) l.sort((a, b) => Number(a.test) - Number(b.test));
  return { calls, callers };
}

/** Uses of one symbol from other files: code first, then tests, as the backend ordered them. */
export interface Outside {
  code: UseRef[];
  tests: UseRef[];
  files: number;
  testFiles: number;
  /** Files that use it and are not in `code` or `tests`: the lists are capped. */
  unlisted: number;
}

export function outsideUses(use: SymbolUse | undefined): Outside {
  if (!use) return { code: [], tests: [], files: 0, testFiles: 0, unlisted: 0 };
  const code = use.groups.filter((g) => !g.test).flatMap((g) => g.refs);
  const tests = use.groups.filter((g) => g.test).flatMap((g) => g.refs);
  return { code, tests, files: use.files, testFiles: use.testFiles, unlisted: use.files + use.testFiles - code.length - tests.length };
}

/**
 * The view as the page reads it. In a file that is all tests, "test" tells nothing apart: its
 * functions are grouped and drawn like any others.
 */
export function asRead<V extends Pick<FileView, "functions">>(view: V): V {
  if (!view.functions.length || !view.functions.every((f) => f.test)) return view;
  return { ...view, functions: view.functions.map((f) => ({ ...f, test: false })) };
}

/** Used symbols by qualified name. */
export function usesByName(view: Pick<FileView, "usedBy">): Map<string, SymbolUse> {
  return new Map(view.usedBy.symbols.map((s) => [s.name, s]));
}

/** A module reached through a parameter (every symbol is a member), not an import. */
export function isRuntimeModule(m: ImportModule): boolean {
  return m.symbols.length > 0 && m.symbols.every((s) => s.member);
}

/** "harness" for "harness (AgentHarness param)": the receiver a member symbol is reached through. */
export function receiverOf(m: ImportModule): string {
  return m.id.split(/[\s(]/)[0] || m.id;
}

export interface SymInfo {
  module: ImportModule;
  sym: ImportSym;
  /** Label as written in code: `harness.classify` for members. */
  label: string;
}

/** Imported name → the module it comes from. */
export function symbolIndex(view: Pick<FileView, "modules">): Map<string, SymInfo> {
  const out = new Map<string, SymInfo>();
  for (const m of view.modules) {
    for (const s of m.symbols) {
      if (!out.has(s.name)) out.set(s.name, { module: m, sym: s, label: s.member ? `${receiverOf(m)}.${s.name}` : s.name });
    }
  }
  return out;
}

/** Lower-cased text a card matches against in the filter. */
export function searchText(c: FnCard): string {
  const s = c.summary;
  return [c.name, s?.desc ?? c.doc ?? "", ...(s?.algo ?? []), ...(s?.notes.map((n) => n.text) ?? []), ...c.uses, ...c.typeUses, ...c.calls].join(" ").toLowerCase();
}
