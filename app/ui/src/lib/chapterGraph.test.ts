import { describe, expect, it } from "vitest";
import type { ChapterLink } from "../ipc/bindings/ChapterLink";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import { layoutChapter, MAX_NODES, MAX_ROWS } from "./chapterGraph";

const s = (name: string, over: Partial<ChapterSymbol> = {}): ChapterSymbol => ({ id: name, name, path: "a.ts", kind: "function", change: "modified", signatureChanged: false, line: 1, outsideCallers: 0, test: false, ...over });
const l = (from: string, to: string, added = false): ChapterLink => ({ from, to, added });
const measure = (t: string) => t.length * 7;
const lay = (syms: ChapterSymbol[], links: ChapterLink[], w = 800) => layoutChapter(syms, links, w, measure);
const y = (g: ReturnType<typeof lay>, n: string) => g.nodes.find((x) => x.sym.id === n)!.y;

describe("layoutChapter", () => {
  it("puts callers above what they call", () => {
    const g = lay([s("low"), s("mid"), s("top")], [l("top", "mid"), l("mid", "low"), l("top", "low")]);
    expect(y(g, "top")).toBeLessThan(y(g, "mid"));
    expect(y(g, "mid")).toBeLessThan(y(g, "low"));
    expect(g.edges).toHaveLength(3);
  });
  it("copes with calls in a circle and to itself", () => {
    const g = lay([s("a"), s("b")], [l("a", "b"), l("b", "a"), l("a", "a")]);
    expect(g.nodes).toHaveLength(2);
    expect(g.edges).toHaveLength(2);
    expect(g.edges.every((e) => !e.d.includes("NaN"))).toBe(true);
  });
  it("lists symbols without a call instead of drawing them, and leaves tests out", () => {
    const g = lay([s("a"), s("b"), s("alone"), s("t", { test: true })], [l("a", "b"), l("t", "a")]);
    expect(g.nodes.map((n) => n.sym.id).sort()).toEqual(["a", "b"]);
    expect(g.rest.map((x) => x.id)).toEqual(["alone"]);
  });
  it("draws nothing without calls", () => {
    expect(lay([s("a")], []).nodes).toHaveLength(0);
    expect(lay([], []).rest).toHaveLength(0);
  });
  it("stays small, and no drawn symbol is without a call", () => {
    const syms = Array.from({ length: 60 }, (_, i) => s(`f${i}`));
    const links = syms.slice(1).map((x, i) => l(`f${i % 7}`, x.id));
    const g = lay(syms, links);
    expect(g.nodes.length).toBeLessThanOrEqual(MAX_NODES);
    expect(g.nodes.length + g.rest.length).toBe(60);
    for (const n of g.nodes) expect(g.edges.some((e) => e.link.from === n.sym.id || e.link.to === n.sym.id)).toBe(true);
  });
  it("takes a call that skips a row around the boxes between", () => {
    const g = lay([s("top"), s("mid"), s("low")], [l("top", "mid"), l("mid", "low"), l("top", "low")]);
    const mid = g.nodes.find((n) => n.sym.id === "mid")!;
    const long = g.edges.find((e) => e.link.from === "top" && e.link.to === "low")!;
    const x = Number(/ L([\d.]+),/.exec(long.d)![1]);
    expect(x < mid.x || x > mid.x + mid.w).toBe(true);
  });
  it("does not grow tall: the rest of a long chain is listed", () => {
    const syms = Array.from({ length: 10 }, (_, i) => s(`f${i}`));
    const g = lay(syms, syms.slice(1).map((x, i) => l(`f${i}`, x.id)));
    expect(new Set(g.nodes.map((n) => n.y)).size).toBeLessThanOrEqual(MAX_ROWS);
    expect(g.nodes.length).toBeGreaterThan(1);
    expect(g.nodes.length + g.rest.length).toBe(10);
  });
  it("fits the width and never lets boxes overlap", () => {
    const syms = Array.from({ length: 11 }, (_, i) => s(`aVeryLongFunctionNameNumber${i}`));
    const g = lay(syms, syms.slice(1).map((x) => l(syms[0].id, x.id)), 420);
    expect(g.width).toBeLessThanOrEqual(420);
    for (const a of g.nodes) for (const b of g.nodes) if (a !== b && a.y === b.y) expect(a.x + a.w <= b.x || b.x + b.w <= a.x).toBe(true);
  });
});
