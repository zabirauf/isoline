import { describe, expect, it } from "vitest";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import { boxHolding, boxLine, docSource, fitNames, fmtCompact, kindNoun, layoutScope, lowered, linkKind, linkWeight, looksLikeFile, neighbour, orderRows, relationsOf, relativeTo, routeLinks, mainLinks, startLists, startText, wrapRow, type MapLayout } from "./scopeMap";

const b = (id: string, row: number) => ({ id, row });
const l = (from: string, to: string, imports = 1, upward = false): ScopeLink => ({ from, to, imports, calls: 0, other: [], upward });
const chain = Array.from({ length: 6 }, (_, i) => b(`r${i}`, i));
const down = chain.slice(1).map((x, i) => l(`r${i}`, x.id));

/** Every number pair of a path, to check where it goes. */
const points = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));

function overlaps(m: MapLayout): boolean {
  const rs = [...m.rects.values()];
  return rs.some((p, i) => rs.slice(i + 1).some((q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h));
}

describe("rows", () => {
  it("keeps the engine's rows and puts linked boxes near each other", () => {
    const rows = orderRows([b("a", 0), b("z", 0), b("x", 3), b("y", 3)], [l("a", "y", 9), l("z", "x", 9)]);
    expect(rows.map((r) => [...r].sort())).toEqual([["a", "z"], ["x", "y"]]);
    expect(rows[0].indexOf("a")).toBe(rows[1].indexOf("y"));
  });
  it("gives the same order for the same input", () => {
    const boxes = "abcdefgh".split("").map((c, i) => b(c, i % 3));
    const ls = [l("a", "e"), l("d", "b", 4), l("g", "h", 2), l("a", "h", 8)];
    expect(orderRows(boxes, ls)).toEqual(orderRows(boxes, ls));
  });
  it("wraps into even lines", () => {
    expect(wrapRow([..."abcdefg"], 5).map((x) => x.length)).toEqual([4, 3]);
    expect(wrapRow([..."abc"], 5)).toEqual([["a", "b", "c"]]);
  });
});

describe("layout", () => {
  it("fits the area, with less detail when there is less room", () => {
    expect(layoutScope(chain, down, 800, 800)).toMatchObject({ density: "full", height: 800 });
    expect(layoutScope(chain, down, 800, 600).density).toBe("medium");
    const s = layoutScope(chain, down, 800, 450);
    expect(s).toMatchObject({ density: "small", height: 450 });
    for (const r of s.rects.values()) expect(r.y + r.h).toBeLessThanOrEqual(450);
  });
  it("lowers a short drawing a little, and leaves a full one alone", () => {
    const l = layoutScope(chain, down, 800, 800);
    const low = lowered(l, l.height + 200);
    const id = l.lines[0][0];
    expect(low.rects.get(id)!.y - l.rects.get(id)!.y).toBe(60);
    expect(low.height).toBe(l.height + 60);
    expect(lowered(l, l.height)).toBe(l);
  });

  it("keeps the descriptions while rows can stand closer", () => {
    // Six rows of the usual boxes need 576: at 540 the rows move together before the text goes.
    const m = layoutScope(chain, down, 800, 540);
    expect(m).toMatchObject({ density: "medium", height: 540 });
    const [a, c] = [m.rects.get("r0")!, m.rects.get("r1")!];
    expect(c.y - (a.y + a.h)).toBeGreaterThanOrEqual(28);
    expect(layoutScope(chain, down, 800, 500).density).toBe("small");
  });
  it("never asks for a scroll bar when the boxes fit", () => {
    for (let h = 440; h < 900; h++) expect(layoutScope(chain, down, 564, h).height).toBe(h);
  });
  it("grows taller rather than overlapping", () => {
    const many = Array.from({ length: 60 }, (_, i) => b(`b${i}`, i % 2));
    const m = layoutScope(many, many.slice(1).map((x) => l("b0", x.id)), 500, 400);
    expect(m.height).toBeGreaterThan(400);
    expect(overlaps(m)).toBe(false);
    for (const r of m.rects.values()) expect(r.x >= 0 && r.x + r.w <= 500).toBe(true);
  });
  it("puts parts without links under the rest, outside the order", () => {
    const m = layoutScope([b("docs", 0), b("a", 0), b("c", 1)], [l("a", "c")], 600, 600);
    expect(m.lines).toEqual([["a"], ["c"], ["docs"]]);
    expect(m.apartY).toBe(m.rects.get("docs")!.y);
    expect(layoutScope([b("a", 0), b("c", 3)], [], 600, 600)).toMatchObject({ apartY: null, lines: [["a", "c"]] });
  });
  it("handles no boxes and one box", () => {
    expect(layoutScope([], [], 600, 400).lines).toEqual([]);
    const r = layoutScope([b("a", 0)], [], 600, 400).rects.get("a")!;
    expect(r.x + r.w / 2).toBeCloseTo(300, 0);
  });
});

describe("routes", () => {
  const boxes = [b("top", 0), b("m1", 1), b("m2", 1), b("m3", 1), b("low", 2)];
  const m = layoutScope(boxes, [l("top", "m1"), l("top", "m2"), l("top", "m3"), l("m2", "low")], 900, 600);
  it("passes between the boxes of the rows on the way", () => {
    const [r] = routeLinks(m, [l("top", "low")]);
    const inRow = points(r.d).filter((p) => p.y >= m.rects.get("m1")!.y && p.y <= m.rects.get("m1")!.y + m.rects.get("m1")!.h);
    expect(inRow.length).toBeGreaterThan(0);
    for (const p of inRow) for (const id of ["m1", "m2", "m3"]) expect(p.x > m.rects.get(id)!.x && p.x < m.rects.get(id)!.x + m.rects.get(id)!.w).toBe(false);
    expect(r.tip).toMatchObject({ y: m.rects.get("low")!.y, down: true });
  });
  it("enters from below when it goes back up", () => {
    const [r] = routeLinks(m, [l("low", "m1", 1, true)]);
    const box = m.rects.get("m1")!;
    expect(r.tip).toMatchObject({ y: box.y + box.h, down: false });
  });
  it("arcs above a line for boxes side by side, inside the picture", () => {
    const [r] = routeLinks(m, [l("m1", "m3")]);
    expect(Math.min(...points(r.d).map((p) => p.y))).toBeLessThan(m.rects.get("m1")!.y);
    const flat = layoutScope([b("a", 0), b("c", 0)], [], 900, 600);
    expect(Math.min(...points(routeLinks(flat, [l("a", "c")])[0].d).map((p) => p.y))).toBeGreaterThanOrEqual(-16);
  });
  it("gives each link its own end on a box, and skips unknown boxes", () => {
    const rs = routeLinks(m, [l("top", "m1"), l("top", "m2"), l("top", "m3"), l("top", "gone")]);
    expect(rs).toHaveLength(3);
    expect(new Set(rs.map((r) => r.tail.x)).size).toBe(3);
  });
});

describe("links", () => {
  const boxes = [b("a", 0), b("b", 1), b("c", 2), b("d", 2)];
  const ls = [l("a", "b", 5), l("a", "c", 9), l("a", "d", 2), l("b", "c", 3), l("c", "a", 50, true)];
  it("draws one link for each part, none against the order, and leaves no linked part alone", () => {
    expect(mainLinks(boxes, ls).map((x) => x.from + x.to).sort()).toEqual(["ab", "ad", "bc"]);
  });
  it("prefers a telling link to one that every part has", () => {
    const parts = [b("cli", 0), b("server", 1), b("agent", 2), b("infra", 3)];
    const uses = [l("cli", "server", 5), l("server", "agent", 9), l("cli", "infra", 12), l("server", "infra", 12), l("agent", "infra", 12)];
    expect(mainLinks(parts, uses).map((x) => `${x.from}>${x.to}`).sort()).toEqual(["agent>infra", "cli>server", "server>agent"]);
  });
  it("lists one part's links, strongest first", () => {
    const r = relationsOf("c", ls);
    expect(r.usedBy.map((x) => x.from)).toEqual(["a", "b"]);
    expect(r.uses.map((x) => x.to)).toEqual(["a"]);
    expect([...r.ids].sort()).toEqual(["a", "b", "c"]);
  });
});

describe("link kinds", () => {
  const cmd: ScopeLink = { from: "ui", to: "backend", imports: 0, calls: 0, other: [{ kind: "command", count: 12 }], upward: false };
  it("counts links of every kind as places", () => {
    expect(linkWeight(cmd)).toBe(12);
    expect(linkWeight({ imports: 2, calls: 3, other: [{ kind: "command", count: 4 }] })).toBe(9);
    expect(linkWeight({ imports: 2, calls: 3 })).toBe(5);
  });
  it("names a link only when no import or call joins the parts", () => {
    expect(linkKind(cmd)).toBe("command");
    expect(linkKind({ ...cmd, calls: 1 })).toBeNull();
    expect(linkKind(l("a", "b"))).toBeNull();
    expect(linkKind({ imports: 0, calls: 0, other: [{ kind: "rpc", count: 1 }, { kind: "command", count: 5 }] })).toBe("command");
  });
  it("says a kind in words, also one it has never heard of", () => {
    expect(kindNoun("command")).toBe("commands");
    expect(kindNoun("command", 1)).toBe("command");
    expect(kindNoun("cross-language")).toBe("calls into another language");
    expect(kindNoun("json_rpc")).toBe("json rpc links");
    expect(kindNoun("json_rpc", 1)).toBe("json rpc link");
  });
  it("places and draws a part that is reached only by a command", () => {
    const boxes = [b("ui", 0), b("backend", 1), b("scripts", 0)];
    const m = layoutScope(boxes, [cmd], 600, 600);
    expect(m.lines).toEqual([["ui"], ["backend"], ["scripts"]]);
    expect(mainLinks(boxes, [cmd])).toEqual([cmd]);
    expect(routeLinks(m, [cmd])).toHaveLength(1);
  });
});

describe("what a box says", () => {
  const box = (over: Partial<ScopeBox>): ScopeBox => ({ id: "app", name: "app", kind: "folder", row: 0, files: 1, lines: 1, testFiles: 0, doc: null, docFrom: null, parts: [], flows: 0, starts: false, keySymbols: [], members: [], children: 0, fanIn: 0, fanOut: 0, ...over });
  const sym = (name: string) => ({ name, path: "a.ts", line: 1, kind: "function" as const, usedBy: 1 });
  it("uses the authors' sentence and says where it is from", () => {
    const say = boxLine(box({ doc: "Runs the shop.", docFrom: "app/README.md", parts: ["ui"], keySymbols: [sym("open")] }), 40, 2)!;
    expect(say).toMatchObject({ label: null, text: "Runs the shop.", source: "From README.md" });
    expect(docSource("crates/core/src/lib.rs")).toBe("the first comment of lib.rs");
    expect(docSource("app/package.json")).toBe("package.json");
    expect(docSource(null)).toBeNull();
  });
  it("names the parts of a folder that has no sentence, not two symbols", () => {
    const say = boxLine(box({ parts: ["ui", "src-tauri", "scripts"], children: 3, keySymbols: [sym("RouteId"), sym("pathForRoute")] }), 40, 1)!;
    expect(say).toMatchObject({ label: "Holds", text: "ui, src-tauri, scripts", names: false });
    // Cut short, or more parts than are named: the line says that there is more.
    expect(boxLine(box({ parts: ["normalization-core", "gateway-protocol"], children: 12 }), 30, 1)!.text).toBe("normalization-core, …");
    expect(boxLine(box({ parts: ["a", "b"], children: 9 }), 30, 1)!.text).toBe("a, b, …");
  });
  it("labels the names that others use most, and a file where a program starts", () => {
    expect(boxLine(box({ kind: "file", keySymbols: [sym("load"), sym("save")] }), 40, 1)).toMatchObject({ label: "Most used", text: "load, save", names: true });
    expect(boxLine(box({ kind: "group", parts: ["x"], keySymbols: [sym("load")] }), 40, 1)!.label).toBe("Most used");
    expect(boxLine(box({ kind: "file", starts: true, keySymbols: [sym("load")] }), 40, 1)!.text).toBe("A program starts here.");
    expect(boxLine(box({}), 40, 1)).toBeNull();
  });
});

describe("start here", () => {
  const e = (unit: string, kind: EntryPoint["kind"], usedBy = 0): EntryPoint => ({ symbol: unit, path: "a.rs", unit, line: 1, kind, doc: null, reach: 1, usedBy });
  it("keeps places where something starts apart from functions that are only much used", () => {
    const { starts, used } = startLists([e("main", "main"), e("file_counts", "used", 4), e("open_repo", "handler"), e("scope_files", "used", 2)]);
    expect(starts.map((x) => x.unit)).toEqual(["main", "open_repo"]);
    expect(used.map((x) => x.unit)).toEqual(["file_counts", "scope_files"]);
    expect(startLists([])).toEqual({ starts: [], used: [] });
  });
  it("says what each one is without calling a helper an entry point", () => {
    expect(startText(e("main", "main"))).toBe("Program start");
    expect(startText(e("open", "used", 4))).toBe("Called from 4 places outside");
    expect(startText(e("open", "used", 1))).toBe("Called from 1 place outside");
    expect(startText(e("nightly", "export", 0))).toBe("Exported, and no call to it was found here");
    expect(startText(e("startGatewayServer", "export", 2))).toBe("Starts a part of the program");
  });
});

describe("moving", () => {
  const m = layoutScope([b("a", 0), b("c", 1), b("d", 1), b("e", 1)], [l("a", "c"), l("a", "d"), l("a", "e")], 900, 600);
  it("follows lines and rows", () => {
    expect(neighbour(m, "c", "ArrowRight")).toBe("d");
    expect(neighbour(m, "c", "ArrowLeft")).toBeNull();
    expect(neighbour(m, "a", "ArrowDown")).toBe("d");
    expect(neighbour(m, "e", "ArrowUp")).toBe("a");
    expect(neighbour(m, "a", "ArrowUp")).toBeNull();
  });
  it("finds the box that holds a path, inside groups too", () => {
    const box = (id: string, members: string[] = []) => ({ id, kind: members.length ? "group" : "folder", members }) as unknown as ScopeBox;
    const view = { boxes: [box("src/a"), box("src/ab"), box("ext/*", ["ext/x", "ext/y"])] };
    expect(boxHolding(view, "src/ab/c")?.id).toBe("src/ab");
    expect(boxHolding(view, "ext/y/z")?.id).toBe("ext/*");
    expect(boxHolding(view, "ext/*")?.id).toBe("ext/*");
    expect(boxHolding(view, "src")).toBeNull();
  });
});

describe("text", () => {
  it("shortens numbers and paths", () => {
    expect([0, 999, 1000, 1234, 9949, 9990, 48210, 999_600, 1_260_000].map(fmtCompact)).toEqual(["0", "999", "1k", "1.2k", "9.9k", "10k", "48k", "1M", "1.3M"]);
    expect(relativeTo("src/a/b.ts", "src")).toBe("a/b.ts");
    expect(relativeTo("ext/x/b.ts", "ext/*")).toBe("x/b.ts");
    expect(relativeTo("src/agents/agent-run.ts", "src/agents/agent-*")).toBe("agent-run.ts");
    expect(relativeTo("a.ts", "*.*")).toBe("a.ts");
    expect(relativeTo("srcs/b.ts", "src")).toBe("srcs/b.ts");
  });
  it("lists whole names while they fit", () => {
    expect(fitNames(["Config", "load", "readRuntimeSnapshot"], 14, 1)).toBe("Config, load");
    expect(fitNames(["Config", "load", "readRuntime"], 14, 2)).toBe("Config, load, readRuntime");
    expect(fitNames(["aVeryLongNameThatDoesNotFit", "b"], 10, 1)).toBe("aVeryLongNameThatDoesNotFit");
    expect(fitNames([], 10, 1)).toBe("");
    // A label before the names takes room on the first line only.
    expect(fitNames(["Config", "load", "read"], 14, 1, 6)).toBe("Config");
    expect(fitNames(["Config", "load", "read"], 14, 2, 6)).toBe("Config, load, read");
  });
  it("tells files from folders", () => {
    expect(["a/b.ts", "a/b", ".github", "a/.env", "x/main.go"].map(looksLikeFile)).toEqual([true, false, false, false, true]);
  });
});
