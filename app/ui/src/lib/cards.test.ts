import { describe, expect, it } from "vitest";
import type { FnLink } from "../ipc/bindings/FnLink";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import { asRead, groupCards, isRuntimeModule, outsideUses, relations, roleOf, symbolIndex, usesByName } from "./cards";
import { lifecycle } from "./testdata";

const card = (name: string, start: number, level: number, o: { exported?: boolean; externalCallers?: number; test?: boolean } = {}) => ({ name, start, level, exported: false, externalCallers: 0, test: false, ...o });

describe("roles and order", () => {
  it("a function is outside when it is exported or called from another file", () => {
    expect(roleOf(card("a", 1, 0, { exported: true }))).toBe("outside");
    expect(roleOf(card("b", 1, 0, { externalCallers: 2 }))).toBe("outside");
    expect(roleOf(card("c", 1, 0))).toBe("inside");
    expect(roleOf(card("tests.d", 1, 0, { test: true, exported: true }))).toBe("test");
  });

  it("puts what other files call first, then helpers with callers before what they call, then tests", () => {
    const cards = [
      card("leaf", 10, 0),
      card("mid", 20, 1),
      card("quiet", 30, 2, { exported: true }),
      card("busy", 40, 3, { externalCallers: 5 }),
      card("tests.t", 50, 1, { test: true }),
    ];
    const g = groupCards(cards, "role");
    expect(g.map((x) => x.role)).toEqual(["outside", "inside", "test"]);
    expect(g[0].cards.map((c) => c.name)).toEqual(["busy", "quiet"]);
    expect(g[1].cards.map((c) => c.name)).toEqual(["mid", "leaf"]);
    expect(g[2].cards.map((c) => c.name)).toEqual(["tests.t"]);
  });

  it("file order is one group in source order, and empty groups are left out", () => {
    const cards = [card("b", 20, 0), card("a", 10, 1)];
    const g = groupCards(cards, "file");
    expect(g).toHaveLength(1);
    expect(g[0].cards.map((c) => c.name)).toEqual(["a", "b"]);
    expect(groupCards(cards, "role").map((x) => x.role)).toEqual(["inside"]);
    expect(groupCards([], "file")).toEqual([]);
  });

  it("groups the prototype's file: two functions used from outside, the helpers below", () => {
    const g = groupCards(lifecycle.functions, "role");
    expect(g[0].role).toBe("outside");
    expect(g[0].cards.map((c) => c.name).sort()).toEqual(["runAgentHarnessLifecycleAttempt", "runAgentHarnessLifecycleFinalization"]);
    expect(g[1].cards).toHaveLength(10);
    // Every helper comes before the helpers it calls.
    const at = new Map(g[1].cards.map((c, i) => [c.name, i]));
    for (const c of g[1].cards) for (const callee of c.calls) if (at.has(callee)) expect(at.get(callee)!).toBeGreaterThan(at.get(c.name)!);
  });
});

describe("a file of tests", () => {
  it("reads like any other file: its functions are not all filed under tests", () => {
    const all = { functions: lifecycle.functions.map((f) => ({ ...f, test: true })) };
    expect(asRead(all).functions.every((f) => !f.test)).toBe(true);
    expect(groupCards(asRead(all).functions, "role").map((g) => g.role)).toEqual(["outside", "inside"]);
    // A file with code and tests keeps them apart.
    const mixed = { functions: lifecycle.functions.map((f, i) => ({ ...f, test: i === 0 })) };
    expect(asRead(mixed)).toBe(mixed);
    expect(asRead({ functions: [] }).functions).toEqual([]);
  });
});

describe("relations", () => {
  const link = (from: string, to: string, line: number, via: string | null = null): FnLink => ({ from, to, line, count: 1, confidence: "exact", via });

  it("lists calls and callers with the line of the call", () => {
    const r = relations([link("story", "file", 109), link("story", "tell", 116), link("body", "file", 330), link("make", "file", 400, "make.start")]);
    expect(r.calls.get("story")).toEqual([
      { name: "file", line: 109, count: 1, via: null, test: false },
      { name: "tell", line: 116, count: 1, via: null, test: false },
    ]);
    expect(r.callers.get("file")!.map((c) => [c.name, c.line, c.via])).toEqual([
      ["story", 109, null],
      ["body", 330, null],
      ["make", 400, "make.start"],
    ]);
    expect(r.calls.get("tell")).toBeUndefined();
  });

  it("puts callers that are tests last", () => {
    const r = relations([link("tests.a", "file", 900), link("story", "file", 109)], new Set(["tests.a"]));
    expect(r.callers.get("file")!.map((c) => [c.name, c.test])).toEqual([
      ["story", false],
      ["tests.a", true],
    ]);
  });

  it("agrees with the calls on the cards", () => {
    const r = relations(lifecycle.links);
    for (const c of lifecycle.functions) {
      expect((r.calls.get(c.name) ?? []).map((x) => x.name)).toEqual(c.calls);
      expect((r.callers.get(c.name) ?? []).map((x) => x.name).sort()).toEqual(c.calledBy.slice().sort());
    }
  });
});

describe("uses from other files", () => {
  const use: SymbolUse = {
    name: "run",
    kind: "function",
    line: 10,
    exported: true,
    files: 9,
    testFiles: 3,
    callers: 11,
    groups: [
      { folder: "src/a", test: false, files: 6, refs: [{ path: "src/a/x.ts", line: 4, by: "main", kind: "call" }, { path: "src/a/y.ts", line: 9, by: null, kind: "import" }] },
      { folder: "src/t", test: true, files: 3, refs: [{ path: "src/t/x.test.ts", line: 2, by: "it", kind: "call" }] },
      { folder: "src/b", test: false, files: 1, refs: [{ path: "src/b/z.ts", line: 7, by: "go", kind: "call" }] },
    ],
    moreGroups: 1,
    moreFiles: 2,
  };

  it("puts code before tests and counts what is not listed", () => {
    const o = outsideUses(use);
    expect(o.code.map((r) => r.path)).toEqual(["src/a/x.ts", "src/a/y.ts", "src/b/z.ts"]);
    expect(o.tests.map((r) => r.path)).toEqual(["src/t/x.test.ts"]);
    expect(o.unlisted).toBe(9 + 3 - 4);
    expect(outsideUses(undefined)).toEqual({ code: [], tests: [], files: 0, testFiles: 0, unlisted: 0 });
  });

  it("finds a card's uses by its qualified name", () => {
    const m = usesByName({ usedBy: { files: 9, testFiles: 3, symbols: [use], more: 0, whole: null } });
    expect(m.get("run")).toBe(use);
    expect(m.get("other")).toBeUndefined();
  });
});

describe("imported symbols", () => {
  it("treats the harness parameter as a runtime module and labels its members", () => {
    const harness = lifecycle.modules.find(isRuntimeModule)!;
    expect(harness.id).toContain("harness");
    const idx = symbolIndex(lifecycle);
    expect(idx.get("runAttempt")?.label).toBe("harness.runAttempt");
    expect(idx.get("emitTrustedDiagnosticEvent")?.label).toBe("emitTrustedDiagnosticEvent");
  });
});
