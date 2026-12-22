import { describe, expect, it } from "vitest";
import type { FnLink } from "../ipc/bindings/FnLink";
import { boxLabel, layoutInside, pickInside } from "./inside";
import { lifecycle } from "./testdata";

const card = (name: string, start: number, level: number, o: { exported?: boolean; externalCallers?: number; test?: boolean } = {}) => ({ name, start, level, exported: false, externalCallers: 0, test: false, ...o });
const link = (from: string, to: string): FnLink => ({ from, to, line: 1, count: 1, confidence: "exact", via: null });

describe("what is drawn", () => {
  const cards = [card("entry", 1, 2, { exported: true, externalCallers: 3 }), card("mid", 10, 1), card("leaf", 20, 0), card("alone", 30, 0), card("tests.t", 40, 1, { test: true })];
  const links = [link("entry", "mid"), link("mid", "leaf"), link("entry", "leaf"), link("tests.t", "leaf")];

  it("draws functions that call each other, and counts tests and loners", () => {
    const p = pickInside(cards, links);
    expect(p.nodes.map((n) => n.name)).toEqual(["entry", "mid", "leaf"]);
    expect(p.links).toHaveLength(3);
    expect([p.tests, p.alone, p.cut]).toEqual([1, 1, 0]);
    expect(p.nodes[0]).toMatchObject({ outside: true, users: 0 });
    expect(pickInside(cards, links, new Map([["entry", 2]])).nodes[0].users).toBe(2);
    expect(p.nodes[1].outside).toBe(false);
  });

  it("past the limits drops the lowest, most called helpers first and counts them", () => {
    // api -> a, b, c (level 1), each -> util (level 0, called by all) and its own leaf.
    const many = [card("api", 1, 2, { exported: true }), card("a", 10, 1), card("b", 20, 1), card("c", 30, 1), card("util", 40, 0), card("la", 50, 0), card("lb", 60, 0), card("lc", 70, 0)];
    const ls = [link("api", "a"), link("api", "b"), link("api", "c"), link("a", "util"), link("b", "util"), link("c", "util"), link("a", "la"), link("b", "lb"), link("c", "lc")];
    expect(pickInside(many, ls).cut).toBe(0);
    // Room for six lines: the shared helper goes first, and takes three lines with it.
    const p = pickInside(many, ls, new Map(), 30, 6);
    expect(p.nodes.map((n) => n.name)).toEqual(["api", "a", "b", "c", "la", "lb", "lc"]);
    expect(p.cut).toBe(1);
    // Room for four boxes: the leaves go, last in the file first; the top stays.
    const q = pickInside(many, ls, new Map(), 4, 45);
    expect(q.nodes.map((n) => n.name)).toEqual(["api", "a", "b", "c"]);
    expect(q.cut).toBe(4);
    for (const l of q.links) expect(q.nodes.some((n) => n.name === l.from) && q.nodes.some((n) => n.name === l.to)).toBe(true);
  });

  it("keeps what other files use as long as anything else can go", () => {
    const cards = [card("top", 1, 1), card("pub", 10, 0, { externalCallers: 4 }), card("x", 20, 0), card("y", 30, 0)];
    const p = pickInside(cards, [link("top", "pub"), link("top", "x"), link("top", "y")], new Map(), 2, 45);
    expect(p.nodes.map((n) => n.name)).toEqual(["top", "pub"]);
  });
});

describe("layout", () => {
  it("puts every function above what it calls, inside the width, without overlap", () => {
    const p = pickInside(lifecycle.functions, lifecycle.links);
    expect(p.nodes.length).toBeGreaterThan(5);
    for (const width of [320, 640, 1100]) {
      const L = layoutInside(p, width);
      const at = new Map(L.boxes.map((b) => [b.name, b]));
      expect(L.boxes).toHaveLength(p.nodes.length);
      for (const l of p.links) expect(at.get(l.from)!.y + at.get(l.from)!.h).toBeLessThanOrEqual(at.get(l.to)!.y);
      for (const b of L.boxes) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        if (b.w <= width) expect(b.x + b.w).toBeLessThanOrEqual(L.width + 0.5);
        expect(b.y + b.h).toBeLessThanOrEqual(L.height);
      }
      for (const a of L.boxes) for (const b of L.boxes) if (a !== b && a.y === b.y) expect(a.x + a.w <= b.x || b.x + b.w <= a.x).toBe(true);
      expect(L.edges).toHaveLength(p.links.length);
    }
  });

  it("wraps a row that is wider than the pane", () => {
    const cards = [card("top", 1, 1), ...Array.from({ length: 12 }, (_, i) => card(`helperNumber${i}`, 10 + i, 0))];
    const p = pickInside(cards, cards.slice(1).map((c) => link("top", c.name)));
    const L = layoutInside(p, 400);
    const ys = new Set(L.boxes.filter((b) => b.row === 1).map((b) => b.y));
    expect(ys.size).toBeGreaterThan(1);
  });

  it("draws a call inside a cycle as a loop under the row", () => {
    const p = pickInside([card("a", 1, 0), card("b", 2, 0), card("c", 3, 1)], [link("a", "b"), link("b", "a"), link("c", "a")]);
    const L = layoutInside(p, 600);
    expect(L.edges).toHaveLength(3);
    expect(L.boxes.find((b) => b.name === "a")!.y).toBe(L.boxes.find((b) => b.name === "b")!.y);
  });

  it("cuts a long name in the middle", () => {
    expect(boxLabel("short")).toBe("short");
    const l = boxLabel("runAgentHarnessLifecycleFinalization", 20);
    expect(l).toHaveLength(20);
    expect(l).toContain("…");
    expect(l.startsWith("runAgent")).toBe(true);
    expect(l.endsWith("zation")).toBe(true);
  });
});
