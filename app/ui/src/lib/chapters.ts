// Reading a comparison chapter by chapter: what has been read (kept per comparison in
// localStorage), how far along a chapter is, and the small rules the view follows.
import type { Chapter } from "../ipc/bindings/Chapter";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import type { Comparison } from "../ipc/bindings/Comparison";
import type { FileChange } from "../ipc/bindings/FileChange";
import type { ImpactItem } from "../ipc/bindings/ImpactItem";

/** Path of each file read, with what the file's change looked like then. */
export type Marks = Record<string, string>;

export interface Reading {
  marks: Marks;
  /** The chapter last open. */
  chapter: string | null;
}

const KEY = "isoline.reading.v1";
const KEPT = 40;

/** One comparison, by the commits it compares. */
export const comparisonKey = (c: Pick<Comparison, "base" | "head" | "mergeBase">) => `${c.mergeBase ?? c.base.sha}..${c.head.sha}`;

/** A file's change in a few characters. In the working tree a file can change after it was read;
 *  then this differs and the file counts as unread again. */
export function markOf(f: FileChange): string {
  let h = 0;
  const add = (n: number) => (h = (Math.imul(h, 31) + n) | 0);
  for (const s of f.symbols) {
    for (const ch of s.name + (s.signatureAfter ?? "")) add(ch.codePointAt(0)!);
    add(s.after?.start ?? -1);
    add(s.after?.end ?? -1);
  }
  return `${f.change[0]}${f.additions}-${f.deletions}-${(h >>> 0).toString(36)}`;
}

type Store = Record<string, Reading & { at: number }>;

function readStore(storage: Storage): Store {
  try {
    const v: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Store) : {};
  } catch {
    return {};
  }
}

export function loadReading(key: string, storage: Storage = localStorage): Reading {
  const r = readStore(storage)[key];
  return { marks: r?.marks && typeof r.marks === "object" ? r.marks : {}, chapter: typeof r?.chapter === "string" ? r.chapter : null };
}

/** Saves one comparison's state and drops the ones not opened for longest. */
export function saveReading(key: string, r: Reading, storage: Storage = localStorage, now = Date.now()) {
  const all = readStore(storage);
  all[key] = { ...r, at: now };
  const kept = Object.entries(all)
    .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
    .slice(0, KEPT);
  try {
    storage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage full or unavailable: the state lasts until the view closes */
  }
}

export const isRead = (marks: Marks, f: FileChange) => marks[f.path] === markOf(f);

export function setRead(marks: Marks, files: FileChange[], read: boolean): Marks {
  const next = { ...marks };
  for (const f of files) {
    if (read) next[f.path] = markOf(f);
    else delete next[f.path];
  }
  return next;
}

/** The files of a chapter, in its order. */
export function filesOf(c: Chapter, byPath: Map<string, FileChange>): FileChange[] {
  return c.files.flatMap((p) => byPath.get(p) ?? []);
}

export const readCount = (marks: Marks, files: FileChange[]) => files.reduce((n, f) => n + (isRead(marks, f) ? 1 : 0), 0);

/** Where to continue: the chapter left open, unless it is all read and another is not. */
export function startChapter(chapters: Chapter[], byPath: Map<string, FileChange>, r: Reading): number {
  const open = (c: Chapter) => readCount(r.marks, filesOf(c, byPath)) < c.files.length;
  const last = chapters.findIndex((c) => c.id === r.chapter);
  if (last >= 0 && open(chapters[last])) return last;
  const next = chapters.findIndex(open);
  return next >= 0 ? next : Math.max(0, last);
}

/** Changed or deleted, and unchanged code still calls it. */
export const breaksCallers = (s: ChapterSymbol) => s.outsideCallers > 0 && (s.signatureChanged || s.change === "deleted");

/** The comparison's list of callers for a symbol. Impact paths are on the base side. */
export function impactOf(s: ChapterSymbol, impact: ImpactItem[], byPath: Map<string, FileChange>): ImpactItem | null {
  const old = byPath.get(s.path)?.oldPath ?? s.path;
  return impact.find((i) => i.symbol === s.name && i.path === old) ?? null;
}

const LOCK = /(^|\/)([^/]+\.lock|package-lock\.json|pnpm-lock\.yaml|go\.sum)$/;
export const LARGE_LINES = 1500;

/** Diffs that wait for a click: they would slow the page, and few people read them. */
export const waitsForClick = (f: FileChange) => f.additions + f.deletions > (LOCK.test(f.path) ? 60 : LARGE_LINES);

const LINE = 19;
/** Height of a diff before it is drawn, so that the scrollbar is about right. */
export function guessHeight(f: FileChange): number {
  const lines = f.change === "added" || f.change === "deleted" ? f.additions + f.deletions : (f.additions + f.deletions) * 1.1 + 12;
  return Math.round(Math.max(3, lines) * LINE + 12);
}

export interface WhyPart {
  text: string;
  /** Index of the chapter this part names. */
  chapter?: number;
}

/** `Uses chapters 1 and 3.` with the numbers as parts of their own, so they can be links. */
export function whyParts(why: string, count: number): WhyPart[] {
  const out: WhyPart[] = [];
  let at = 0;
  for (const m of why.matchAll(/\bchapters? (\d+(?:(?:, | and )\d+)*)/gi)) {
    const start = m.index + m[0].length - m[1].length;
    for (const n of m[1].matchAll(/\d+/g)) {
      const i = Number(n[0]) - 1;
      if (i < 0 || i >= count) continue;
      const from = start + n.index;
      if (from > at) out.push({ text: why.slice(at, from) });
      out.push({ text: n[0], chapter: i });
      at = from + n[0].length;
    }
  }
  if (at < why.length) out.push({ text: why.slice(at) });
  return out;
}

export function matchesFilter(c: Chapter, q: string): boolean {
  const t = q.trim().toLowerCase();
  return !t || c.title.toLowerCase().includes(t) || c.files.some((f) => f.toLowerCase().includes(t)) || c.symbols.some((s) => s.name.toLowerCase().includes(t));
}
