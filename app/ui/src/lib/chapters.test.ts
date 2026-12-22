import { describe, expect, it } from "vitest";
import type { Chapter } from "../ipc/bindings/Chapter";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import type { FileChange } from "../ipc/bindings/FileChange";
import { breaksCallers, comparisonKey, guessHeight, isRead, loadReading, matchesFilter, readCount, saveReading, setRead, startChapter, waitsForClick, whyParts } from "./chapters";

const file = (path: string, over: Partial<FileChange> = {}): FileChange =>
  ({ path, oldPath: null, change: "modified", binary: false, additions: 3, deletions: 1, symbols: [], imports: [], module: "m", lang: "typescript", ...over }) as unknown as FileChange;
const chapter = (id: string, files: string[], over: Partial<Chapter> = {}): Chapter => ({ id, title: id, kind: "core", why: "", files, additions: 0, deletions: 0, symbols: [], links: [], uses: [], ...over });
const sym = (over: Partial<ChapterSymbol>): ChapterSymbol => ({ id: "a#f", name: "f", path: "a", kind: "function", change: "modified", signatureChanged: false, line: 1, outsideCallers: 0, test: false, ...over });

function storage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
}

describe("read marks", () => {
  const files = [file("a"), file("b")];
  it("marks and unmarks files", () => {
    const m = setRead({}, files, true);
    expect(readCount(m, files)).toBe(2);
    expect(readCount(setRead(m, [files[0]], false), files)).toBe(1);
  });
  it("counts a file as unread once its change is different", () => {
    const m = setRead({}, files, true);
    expect(isRead(m, file("a", { additions: 4 }))).toBe(false);
  });
  it("keeps marks per comparison", () => {
    const st = storage();
    const key = comparisonKey({ base: { sha: "b" }, head: { sha: "h" }, mergeBase: null } as never);
    saveReading(key, { marks: { a: "x" }, chapter: "c" }, st);
    expect(loadReading(key, st)).toEqual({ marks: { a: "x" }, chapter: "c" });
    expect(loadReading("other", st)).toEqual({ marks: {}, chapter: null });
  });
  it("drops the comparisons not opened for longest", () => {
    const st = storage();
    for (let i = 0; i < 60; i++) saveReading(`k${i}`, { marks: { a: "x" }, chapter: null }, st, i);
    expect(loadReading("k0", st).marks).toEqual({});
    expect(loadReading("k59", st).marks).toEqual({ a: "x" });
  });
  it("survives broken storage", () => {
    const st = storage();
    st.setItem("isoline.reading.v1", "{nope");
    expect(loadReading("k", st)).toEqual({ marks: {}, chapter: null });
  });
});

describe("startChapter", () => {
  const files = ["a", "b", "c"].map((p) => file(p));
  const byPath = new Map(files.map((f) => [f.path, f]));
  const cs = [chapter("a", ["a"]), chapter("b", ["b"]), chapter("c", ["c"])];
  it("starts at the first, returns to the one left open", () => {
    expect(startChapter(cs, byPath, { marks: {}, chapter: null })).toBe(0);
    expect(startChapter(cs, byPath, { marks: {}, chapter: "b" })).toBe(1);
  });
  it("goes on to the first unread one when that is finished", () => {
    expect(startChapter(cs, byPath, { marks: setRead({}, [files[0], files[1]], true), chapter: "b" })).toBe(2);
    expect(startChapter(cs, byPath, { marks: setRead({}, files, true), chapter: "b" })).toBe(1);
  });
});

describe("rules", () => {
  it("warns only when callers outside the change can break", () => {
    expect(breaksCallers(sym({ outsideCallers: 2 }))).toBe(false);
    expect(breaksCallers(sym({ outsideCallers: 2, signatureChanged: true }))).toBe(true);
    expect(breaksCallers(sym({ outsideCallers: 1, change: "deleted" }))).toBe(true);
    expect(breaksCallers(sym({ signatureChanged: true }))).toBe(false);
  });
  it("holds back lock files and very large diffs", () => {
    expect(waitsForClick(file("x/Cargo.lock", { additions: 300 }))).toBe(true);
    expect(waitsForClick(file("x/Cargo.lock"))).toBe(false);
    expect(waitsForClick(file("a.ts", { additions: 5000 }))).toBe(true);
    expect(waitsForClick(file("block.ts"))).toBe(false);
    expect(guessHeight(file("a.ts", { change: "added", additions: 100, deletions: 0 }))).toBeGreaterThan(1800);
  });
  it("turns chapter numbers into links", () => {
    expect(whyParts("Uses chapters 1 and 3. 12 files.", 5)).toEqual([{ text: "Uses chapters " }, { text: "1", chapter: 0 }, { text: " and " }, { text: "3", chapter: 2 }, { text: ". 12 files." }]);
    expect(whyParts("Nothing here.", 5)).toEqual([{ text: "Nothing here." }]);
    expect(whyParts("Uses chapter 9.", 2)).toEqual([{ text: "Uses chapter 9." }]);
  });
  it("filters by title, file and symbol", () => {
    const c = chapter("Add a thing", ["src/deep.ts"], { symbols: [sym({ name: "openDoor" })] });
    for (const q of ["", "THING", "deep", "opend"]) expect(matchesFilter(c, q)).toBe(true);
    expect(matchesFilter(c, "zzz")).toBe(false);
  });
});
