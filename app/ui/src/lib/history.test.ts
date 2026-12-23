import { describe, expect, it } from "vitest";
import { areaOf, canBack, canForward, current, describe as label, refine, startHistory, trail, travel, visit, type Place } from "./history";
import { DEFAULT_PREFS, loadPrefs, PREFS_KEY, savePrefs, type KeyValueStore } from "./prefs";

const map = (path: string): Place => ({ kind: "map", path });
const file = (path: string, symbol: string | null = null): Place => ({ kind: "file", path, symbol, line: null });

describe("history", () => {
  it("keeps each pull request as its own place under Changes", () => {
    const pr = (number: number): Place => ({ kind: "changes", pr: { number, title: "Fix" } });
    const h = visit(visit(startHistory({ kind: "changes" }), pr(7), null), pr(8), null);
    expect(h.entries.length).toBe(3);
    expect(visit(h, pr(8), null)).toBe(h);
    expect(label(pr(7))).toBe("Pull request #7");
    expect(trail(pr(7), "shop").map((c) => c.label)).toEqual(["shop", "Changes", "#7 Fix"]);
    expect(trail(pr(7), "shop")[1].to).toEqual({ kind: "changes" });
  });

  it("gives a place back as it looked when it was left", () => {
    let h = startHistory(map(""));
    h = visit(h, map("src"), { selected: "src" });
    h = visit(h, file("src/a.ts"), { selected: "src/a.ts", scroll: 40 });
    h = travel(h, -1, { tab: "code" })!;
    expect(current(h).place).toEqual(map("src"));
    expect(current(h).view).toEqual({ selected: "src/a.ts", scroll: 40 });
    h = travel(h, 1, { selected: null })!;
    expect(current(h).view).toEqual({ tab: "code" });
    expect(travel(h, 1, null)).toBe(null);
    h = travel(h, -2, null)!;
    expect(current(h).view).toEqual({ selected: "src" });
    expect(canBack(h)).toBe(false);
  });

  it("drops what was ahead when the reader goes somewhere new", () => {
    let h = visit(visit(startHistory(map("")), map("a"), 1), map("a/b"), 2);
    h = travel(h, -2, 3)!;
    expect(canForward(h)).toBe(true);
    h = visit(h, map("c"), 4);
    expect(canForward(h)).toBe(false);
    expect(h.entries.map((e) => (e.place as { path: string }).path)).toEqual(["", "c"]);
  });

  it("does not record the same place twice in a row, and tells two visits apart", () => {
    const h = visit(startHistory(map("")), map(""), "x");
    expect(h.entries).toHaveLength(1);
    const g = visit(visit(h, map("a"), null), map(""), null);
    expect(g.entries[0].id).not.toBe(g.entries[2].id);
  });

  it("renames a visit in place, and keeps the list short", () => {
    let h = visit(startHistory(map("")), map("only"), null);
    const id = current(h).id;
    h = refine(h, map("only/child"));
    expect(current(h)).toMatchObject({ id, place: map("only/child") });
    for (let i = 0; i < 300; i++) h = visit(h, map(`p${i}`), i);
    expect(h.entries).toHaveLength(100);
    expect(h.at).toBe(99);
    expect(current(travel(h, -1, null)!).view).toBe(299);
  });
});

describe("the trail", () => {
  const names = (p: Place) => trail(p, "app").map((c) => c.label);
  it("leads from the repo to where the reader stands", () => {
    expect(names(map(""))).toEqual(["app"]);
    expect(names(map("src/api"))).toEqual(["app", "src", "api"]);
    expect(names(map("src/*"))).toEqual(["app", "src", "smaller parts"]);
    expect(names(file("src/api/a.ts"))).toEqual(["app", "src", "api", "a.ts"]);
    expect(names({ kind: "flow", path: "src/a.ts", unit: "run" })).toEqual(["app", "src", "a.ts", "run"]);
    expect(names({ kind: "connect", from: "", to: "" })).toEqual(["app", "Flows", "Connect two places"]);
  });
  it("makes every step but the last one a way back up", () => {
    const t = trail({ kind: "flow", path: "src/a.ts", unit: "run" }, "app");
    expect(t.map((c) => c.to)).toEqual([map(""), map("src"), { kind: "file", path: "src/a.ts" }, null]);
  });
  it("names places in the Back list and puts each under one of three", () => {
    expect(label(file("src/a.ts", "run"))).toBe("a.ts, run");
    expect(label(map(""), "app")).toBe("app");
    expect(label({ kind: "connect", from: "a/b.ts#go", to: "c" })).toBe("go to c");
    expect(areaOf({ kind: "flow", path: "a", unit: "b" })).toBe("flows");
    expect(areaOf(file("a"))).toBe("map");
  });
});

describe("preferences", () => {
  const mem = (): KeyValueStore & { data: Record<string, string> } => {
    const data: Record<string, string> = {};
    return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
  };

  it("survive a save and a load", () => {
    const s = mem();
    expect(loadPrefs(s)).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS.guideSeen).toBe(false);
    savePrefs({ ...DEFAULT_PREFS, guideSeen: true, files: true }, s);
    expect(Object.keys(s.data)).toEqual([PREFS_KEY]);
    expect(loadPrefs(s)).toMatchObject({ guideSeen: true, files: true });
  });

  it("ignore bad values and keys that are gone", () => {
    const s = mem();
    s.setItem(PREFS_KEY, JSON.stringify({ detail: "glance", hintSeen: true, guideSeen: "yes", extra: 1 }));
    expect(loadPrefs(s)).toEqual(DEFAULT_PREFS);
    s.setItem(PREFS_KEY, "{not json");
    expect(loadPrefs(s)).toEqual(DEFAULT_PREFS);
    expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
  });
});
