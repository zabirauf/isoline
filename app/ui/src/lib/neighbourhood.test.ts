import { describe, expect, it } from "vitest";
import type { DepGroup } from "../ipc/bindings/DepGroup";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import { depCount, depSummary, fileFacts, folderLine, openAtStart, splitUses, useCount } from "./neighbourhood";
import { lifecycle } from "./testdata";

const use = (name: string, files: number, testFiles = 0, o: Partial<SymbolUse> = {}): SymbolUse => ({ name, kind: "function", line: 1, exported: true, files, testFiles, callers: files, groups: [], moreGroups: 0, moreFiles: 0, ...o });

describe("uses", () => {
  it("counts code and tests apart", () => {
    expect(useCount({ files: 7, testFiles: 1 })).toBe("7 files · 1 test file");
    expect(useCount({ files: 0, testFiles: 21 })).toBe("21 test files");
    expect(useCount({ files: 1, testFiles: 0 })).toBe("1 file");
  });

  it("separates used symbols from exports with no use found", () => {
    const { used, unused } = splitUses({ symbols: [use("a", 2), use("b", 0, 3), use("c", 0)], whole: null });
    expect(used.map((s) => s.name)).toEqual(["a", "b"]);
    expect(unused.map((s) => s.name)).toEqual(["c"]);
  });

  it("places the file itself by its users: code that loads it whole comes before a function only tests call", () => {
    const whole = use("", 1, 3, { kind: null });
    expect(splitUses({ symbols: [use("run", 0, 18)], whole }).used.map((s) => s.name)).toEqual(["", "run"]);
    expect(splitUses({ symbols: [use("a", 4), use("b", 1, 3), use("c", 0, 1)], whole }).used.map((s) => s.name)).toEqual(["a", "b", "", "c"]);
  });

  it("opens a short list whole, else only the first", () => {
    expect([...openAtStart([use("a", 1), use("b", 1)])]).toEqual(["a", "b"]);
    expect([...openAtStart([use("a", 1), use("b", 1), use("c", 1)])]).toEqual(["a"]);
  });

  it("names the folders on one line, tests last", () => {
    const u = use("run", 4, 3, {
      groups: [
        { folder: "src/a", test: false, files: 3, refs: [] },
        { folder: "", test: false, files: 1, refs: [] },
        { folder: "src/t", test: true, files: 3, refs: [] },
      ],
      moreGroups: 2,
      moreFiles: 5,
    });
    expect(folderLine(u)).toBe("src/a 3 · repo root 1 · 2 more folders 5 · tests 3");
  });
});

describe("dependencies", () => {
  const item = (name: string, path: string | null) => ({ name, path, names: [], typeOnly: false, line: 1, calls: 0, byCall: false });
  const groups: DepGroup[] = [
    { folder: "src/a", kind: "repo", items: [item("x.ts", "src/a/x.ts"), item("y.ts", "src/a/y.ts")] },
    { folder: "src/b", kind: "repo", items: [item("z.ts", "src/b/z.ts")] },
    { folder: "", kind: "package", items: [item("react", null)] },
    { folder: "", kind: "unresolved", items: [item("./gone", null)] },
  ];

  it("counts files, folders, packages and what did not resolve", () => {
    expect(depCount(groups)).toEqual({ files: 3, folders: 2, packages: 1, unresolved: 1 });
    expect(depSummary(groups)).toBe("3 files in 2 folders · 1 package · 1 not resolved");
    expect(depSummary([groups[2]])).toBe("1 package");
    expect(depSummary([])).toBe("");
  });
});

describe("what the code shows", () => {
  it("says the size, what other files use most, and a function that is most of the file", () => {
    const fn = (name: string, start: number, end: number, test = false) => ({ ...lifecycle.functions[0], name, start, end, test });
    const facts = fileFacts({
      tier: "full",
      lines: 653,
      types: [],
      functions: [fn("runReplyAgent", 75, 649), fn("logObservedDeliveryError", 651, 653), fn("tests.x", 1, 2, true)],
      usedBy: { files: 1, testFiles: 21, symbols: [use("runReplyAgent", 1, 21)], more: 0, whole: null },
    });
    expect(facts).toEqual(["2 functions in 653 lines.", "Most used from other files: runReplyAgent (1 file).", "runReplyAgent is 575 of those lines."]);
  });

  it("says nothing it does not know", () => {
    expect(fileFacts({ tier: "text", lines: 12, types: [], functions: [], usedBy: { files: 0, testFiles: 0, symbols: [], more: 0, whole: null } })).toEqual([]);
    expect(fileFacts(lifecycle)[0]).toMatch(/^12 functions and 4 types in /);
  });
});
