import { describe, expect, it } from "vitest";
import type { Story } from "../ipc/bindings/Story";
import type { StoryItem } from "../ipc/bindings/StoryItem";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import { buildTree, callText, canOpen, cleanLabel, firstSentence, givesBack, lastName, matchOf, paramText, ROOT, SEP, type SCall } from "./storyTree";
import { applyEdit, callsToLoad, decodeChoices, edit, encodeChoices, NO_CHOICES, prune, redo, RUN, startUndo, undo, type Choices } from "./storyEdits";
import { allPartIds, ALL_PACKAGES, describePart, folderDepthFor, partIdOf, partNames, storeOf, type Grouping } from "./storyParts";
import { chooseView, guardText, isStep, layoutSequence, rowsIn, sequence, wrapName, type SeqOptions } from "./storySeq";
import { architecture, CALLER, dataFlow, dataLines, joinData, seenCalls, typesIn } from "./storyGraph";
import { graphMermaid, mermaidLabel, mermaidText, sequenceMermaid } from "./storyMermaid";
import { foldedMiddle, pathWords, placesFor } from "./storyPaths";
import { mainCalls, rankOf, SHOWN, STRONG } from "./storyPick";
import { DASH } from "../story/paint";
import { storyMock } from "../ipc/mock/story";

const fn = (id: string, o: Partial<StoryTarget> = {}): StoryTarget => {
  const [path, name] = id.split("#");
  return { symbol: id, path, name, owner: null, start: 1, end: 9, exported: true, doc: null, params: [], returns: null, test: false, ...o };
};
const base = { line: 1, awaited: false, confidence: "exact" as const, external: null, more: false, recursive: false, id: "", importance: 50 };
type CallItem = Extract<StoryItem, { t: "call" }>;
const call = (id: string, children: StoryItem[] = [], o: Partial<CallItem> = {}, t: Partial<StoryTarget> = {}): CallItem => ({ t: "call", ...base, label: id.split("#")[1], resolution: "repo", target: fn(id, t), children, ...o });
const pkg = (name: string, f: string): CallItem => ({ t: "call", ...base, label: f, resolution: "external", target: null, external: name, children: [] });
const lost = (label: string): CallItem => ({ t: "call", ...base, label, resolution: "unknown", target: null, children: [] });
type BlockItem = Extract<StoryItem, { t: "block" }>;
const block = (kind: BlockItem["kind"], kw: string, label: string, children: StoryItem[]): BlockItem => ({ t: "block", kind, kw, label, line: 1, children });
const exit = (kind: "return" | "throw", label: string): StoryItem => ({ t: "exit", kind, label, line: 1 });
const story = (items: StoryItem[], root: Partial<StoryTarget> = {}): Story => ({ root: fn("a/main.ts#start", root), items, depth: 3, resolved: 0, external: 0, unknown: 0, hidden: 0, truncated: false });

const FILES: Grouping = { group: "file", folderDepth: 9, mergePackages: false };
const draw = (s: Story, o: Partial<SeqOptions> = {}, splices?: Map<string, Story>) => sequence({ tree: buildTree(s, splices), choices: NO_CHOICES, grouping: FILES, levels: 2, foldSteps: true, ...o });
const kinds = (s: ReturnType<typeof draw>) => s.rows.map((r) => `${r.k}${r.text ? ` ${r.text}` : ""}`);
const choose = (o: Partial<Choices>): Choices => ({ ...NO_CHOICES, ...o });

describe("keys", () => {
  it("name what is called and which time, so they survive moves within the function", () => {
    const before = buildTree(story([call("b.ts#x"), call("c.ts#y"), call("b.ts#x")]));
    const after = buildTree(story([block("cond", "if", "(ok)", [call("b.ts#x")]), call("d.ts#new"), call("b.ts#x"), call("c.ts#y")]));
    for (const k of ["b.ts#x~1", "b.ts#x~2", "c.ts#y~1"]) {
      expect(before.byKey.has(k)).toBe(true);
      expect(after.byKey.has(k)).toBe(true);
    }
  });
  it("hold the way down from the start", () => {
    const t = buildTree(story([call("b.ts#x", [call("c.ts#y")])]));
    expect([...t.byKey.keys()]).toEqual([ROOT, "b.ts#x~1", `b.ts#x~1${SEP}c.ts#y~1`]);
  });
  it("are the same for a spliced story as for one loaded at once", () => {
    const all = buildTree(story([call("b.ts#x", [call("c.ts#y")])]));
    const part = story([call("b.ts#x", [], { more: true })]);
    const spliced = buildTree(part, new Map([["b.ts#x~1", { ...story([call("c.ts#y")]), root: fn("b.ts#x") }]]));
    expect([...spliced.byKey.keys()]).toEqual([...all.byKey.keys()]);
    const c = spliced.byKey.get("b.ts#x~1")!;
    expect(c.t === "call" && !c.more && c.children.length).toBe(1);
  });
});

describe("wording", () => {
  it("shortens names and parameters", () => {
    expect(lastName("a::b::Engine.open")).toBe("open");
    const p = (name: string, typeText: string | null = null) => ({ name, typeText, default: null, rest: false, optional: false });
    expect(callText({ target: fn("x.rs#Engine.open", { params: [p("&self"), p("path")] }), item: call("x.rs#o") })).toBe("open(path)");
    expect(callText({ target: fn("x.rs#Engine.open", { owner: "Engine", params: [p("path")] }), item: call("x.rs#o") })).toBe("Engine::open(path)");
    expect(callText({ target: fn("x.rs#tests.Engine.new", { owner: "tests.Engine" }), item: call("x.rs#o") })).toBe("Engine::new()");
    expect(callText({ target: fn("x.ts#Store.save", { owner: "Store" }), item: call("x.ts#o") })).toBe("save()");
    expect(paramText(fn("x#y", { params: ["alpha", "beta", "gamma"].map((n) => p(n)) }), 13)).toBe("alpha, …");
    expect(paramText(fn("x#y", { params: [p("{ aaaaaaaaa, bbbbbbbb }")] }))).toBe("{…}");
  });
  it("knows when nothing comes back", () => {
    for (const r of ["void", "Promise<void>", "()", "None", "-> ()", null]) expect(givesBack(fn("x#y", { returns: r }))).toBeNull();
    expect(givesBack(fn("x#y", { returns: "Result<()>" }))).toBe("Result<()>");
    expect(givesBack(fn("x#y", { returns: ": Story" }))).toBe("Story");
  });
  it("reads conditions as a person would say them", () => {
    const g = (kw: string, label: string, kind: BlockItem["kind"] = "cond") => guardText({ t: "block", key: "", owner: null as never, children: [], item: block(kind, kw, label, []) }, true);
    expect(g("if", "(a && b)")).toBe("a && b");
    expect(g("if", "(a) || (b)")).toBe("(a) || (b)");
    expect(g("else", "")).toBe("otherwise");
    expect(g("unless", "(x)")).toBe("not x");
    expect(g("loop", "for (const x of xs)", "loop")).toBe("const x of xs");
  });
  it("takes the first sentence", () => {
    expect(firstSentence("Opens v1.2 of it. Then more.")).toBe("Opens v1.2 of it.");
    expect(firstSentence("No stop")).toBe("No stop");
    expect(firstSentence("")).toBeNull();
  });
});

describe("what real repos look like", () => {
  const rs = (id: string, kids: StoryItem[] = [], o: Partial<CallItem> = {}) => call(id, kids, o);
  const rust = (items: StoryItem[]): Story => ({ ...story(items), root: fn("a/main.rs#start") });
  it("tidies chained calls", () => {
    expect(cleanLabel("st .query_row([id.as_i64()], |r| r.get::<_, Str…")).toBe("st.query_row");
    expect(cleanLabel("st.query_row([path], file_row(a, b)).optional")).toBe("st.query_row().optional");
    expect(cleanLabel("a::b")).toBe("a::b");
  });
  it("keeps doubt for calls through an interface or a trait: an import or a typed receiver is sure", () => {
    const m = (label: string, confidence: CallItem["confidence"]) => matchOf({ target: fn("x.ts#f"), item: call("x.ts#f", [], { label, confidence }) } as unknown as SCall);
    expect([m("f", "exact"), m("f", "heuristic"), m("iso::f", "heuristic"), m("x.f", "heuristic"), m("x.f", "inferred")]).toEqual(["exact", "import", "import", "import", "name"]);
    const s = draw(story([call("b.ts#x", [], { confidence: "heuristic" }), call("c.ts#y", [], { confidence: "heuristic", label: "c.y" }), call("d.ts#T.z", [], { confidence: "inferred", label: "t.z" })]));
    expect(s.counts).toMatchObject({ likely: 1 });
    // Only the doubtful one is dashed, and says so.
    expect(s.rows.filter((r) => r.k === "call").map((r) => DASH[r.match])).toEqual([undefined, undefined, "6 3"]);
    expect(sequenceMermaid(s, (id) => id)).toContain("z() (likely)");
  });
  it("puts Rust's ? on the call it belongs to, and folds across it", () => {
    const s = draw(rust([rs("b.rs#x"), exit("throw", "b::x(…)"), rs("a/main.rs#p"), exit("throw", "p()"), rs("a/main.rs#q"), exit("throw", 'bail!("no")')]));
    expect(kinds(s)).toEqual(["entry start()", "call x()", "steps 2 internal steps", 'exit throws bail!("no")']);
    expect(s.rows.map((r) => r.fails)).toEqual([false, true, true, false]);
  });
  it("keeps a throw in other languages", () => {
    expect(kinds(draw(story([call("b.ts#x"), exit("throw", "b.x()")])))).toEqual(["entry start()", "call x()", "exit throws b.x()"]);
  });
  it("leaves out empty strings and lists, and counts them", () => {
    const t = buildTree(rust([pkg("Vec", "Vec::new"), pkg("String", "String::new"), pkg("std", "std::fs::read")]));
    expect(t.trimmed).toBe(2);
    expect(t.root.children).toHaveLength(1);
    expect(draw(rust([pkg("std", "std::fs::read"), pkg("std", "std::env::var")])).parts).toEqual(["fi:a/main.rs", "pk:std::fs", "pk:std::env"]);
  });
  it("reads an endless loop", () => {
    expect(guardText({ t: "block", key: "", owner: null as never, children: [], item: block("loop", "loop", "for (a, b) in xs.iter()", []) }, true)).toBe("(a, b) in xs.iter()");
    expect(guardText({ t: "block", key: "", owner: null as never, children: [], item: block("loop", "loop", "for (for (;;) { if (forc…; ; …)", []) }, true)).toBe("until it stops");
  });
  it("gathers many plain packages in the architecture, but not what they store in", () => {
    const g: Grouping = { group: "folder", folderDepth: 9, mergePackages: false };
    const t = buildTree(story(["a", "b", "c", "d", "node:fs"].map((n) => pkg(n, "f"))));
    const seen = seenCalls(t, NO_CHOICES, g, 1);
    expect(architecture(t, seen, g, 900, false).nodes.map((n) => n.id)).toEqual(["fo:a", ALL_PACKAGES, "pk:node:fs"]);
    expect(architecture(t, seen, g, 900, true).nodes).toHaveLength(6);
  });
});

describe("participants", () => {
  it("group by folder, file, type and function", () => {
    const t = fn("a/b/c.ts#K.run", { owner: "K" });
    const id = (group: Grouping["group"]) => partIdOf(t, { group, folderDepth: 1, mergePackages: false });
    expect([id("folder"), id("file"), id("class"), id("function")]).toEqual(["fo:a", "fi:a/b/c.ts", "cl:a/b#K", "fn:a/b/c.ts#K.run"]);
  });
  it("are named by what tells them apart", () => {
    expect(describePart("fo:crates/iso-engine/src").name).toBe("iso-engine");
    expect(describePart("fi:src/story/index.ts").name).toBe("story/index.ts");
    const n = partNames(["fi:src/a/util.ts", "fi:src/b/util.ts", "fi:src/x.ts"], { "fi:src/x.ts": "The X" });
    expect([...n.values()]).toEqual(["a/util.ts", "b/util.ts", "The X"]);
  });
  it("cut folders until there are few enough", () => {
    const t = buildTree(story(Array.from({ length: 12 }, (_, i) => call(`src/p${i % 3}/q${i}/f.ts#f${i}`))));
    expect(folderDepthFor(t)).toBe(2);
    const wide = buildTree(story(Array.from({ length: 9 }, (_, i) => call(`crates/c${i}/f.rs#f${i}`)), {}));
    wide.root.target = fn("crates/cli/main.rs#main");
    expect(folderDepthFor(wide)).toBe(2);
  });
  it("say what well-known packages reach, and nothing about others", () => {
    expect([storeOf("node:fs"), storeOf("tokio::fs::read"), storeOf("rusqlite"), storeOf("node:child_process"), storeOf("reqwest"), storeOf("lodash"), storeOf("")]).toEqual(["files", "files", "database", "process", "network", null, null]);
  });
});

describe("sequence", () => {
  it("opens the start and one level, with activations and returns", () => {
    const s = draw(story([call("b.ts#x", [call("c.ts#y", [call("d.ts#z")])], {}, { returns: "Out" })]));
    expect(kinds(s)).toEqual(["entry start()", "call x()", "call y()", "ret Out"]);
    expect(s.parts).toEqual(["fi:a/main.ts", "fi:b.ts", "fi:c.ts"]);
    expect(s.counts).toMatchObject({ shown: 2, closed: 1 });
    expect(s.rows[2]).toMatchObject({ openable: true, open: false, inside: 1 });
  });
  it("folds calls that stay inside a participant, with unknown ones, into one counted row", () => {
    const s = draw(story([call("a/main.ts#p"), lost("q.r"), call("a/main.ts#s"), call("b.ts#x")]));
    expect(kinds(s)).toEqual(["entry start()", "steps 2 internal steps, 1 unknown call", "call x()"]);
    expect(s.rows[1].sub).toBe("p, q.r, s");
    const open = draw(story([call("a/main.ts#p"), lost("q.r"), call("a/main.ts#s"), call("b.ts#x")]), { choices: choose({ open: { [`${RUN}a/main.ts#p~1`]: true } }) });
    expect(kinds(open)).toEqual(["entry start()", "self p()", "lost q.r()", "self s()", "call x()"]);
  });
  it("does not fold an internal call that goes on to another participant", () => {
    const s = draw(story([call("a/main.ts#p", [call("b.ts#x")]), call("a/main.ts#q"), call("a/main.ts#r")]));
    expect(kinds(s)).toEqual(["entry start()", "self p()", "call x()", "steps 2 internal steps"]);
  });
  it("folds the same call made again and again, and runs into one package", () => {
    const s = draw(story([call("b.ts#x"), call("b.ts#x"), call("b.ts#x"), pkg("node:fs", "open"), pkg("node:fs", "read")]));
    expect(kinds(s)).toEqual(["entry start()", "call x() ×3", "call open, read"]);
    expect(s.rows[1].calls).toHaveLength(3);
  });
  it("draws branches as alt and opt, loops and try with its parts", () => {
    const x = call("b.ts#x");
    const s = draw(
      story([
        block("cond", "if", "(a)", [x]),
        block("cond", "else", "", [x]),
        block("cond", "if", "(b)", [x]),
        block("loop", "loop", "for (const i of xs)", [x]),
        block("try", "try", "", [x]),
        block("catch", "catch", "(e)", [x, exit("throw", "e")]),
        block("finally", "finally", "always runs", [x]),
      ]),
    );
    const ops = s.rows.filter((r) => r.k === "frame" || r.k === "section").map((r) => `${r.k} ${r.op} ${r.text}`);
    expect(ops).toEqual(["frame alt a", "section alt otherwise", "frame opt b", "frame loop const i of xs", "frame try ", "section try catch e", "section try finally"]);
    expect(s.rows.filter((r) => r.k === "frameEnd")).toHaveLength(4);
  });
  it("keeps the condition when only the else branch has calls", () => {
    const s = draw(story([block("cond", "if", "(!ready)", []), block("cond", "else", "", [call("b.ts#x")])]));
    expect(kinds(s)[1]).toBe("frame ready");
  });
  it("says a guard on one line, and only failures inside called functions", () => {
    const guard = block("cond", "if", "(!a)", [exit("return", "null")]);
    const s = draw(story([guard, call("b.ts#x", [guard, block("cond", "if", "(bad)", [exit("throw", "E")]), call("c.ts#y")])]));
    expect(kinds(s).filter((k) => k.startsWith("exit"))).toEqual(["exit !a: returns null", "exit bad: throws E"]);
  });
  it("folds a fragment and counts what is in it", () => {
    const s = draw(story([block("loop", "loop", "xs", [call("b.ts#x"), call("c.ts#y")])]), { choices: choose({ open: { "{loop xs}~1": false } }) });
    expect(kinds(s)).toEqual(["entry start()", "frame xs", "frameEnd"]);
    expect(s.counts).toMatchObject({ shown: 2, folded: 2 });
  });
  it("leaves out hidden calls and participants, and draws them faint on request", () => {
    const st = story([call("b.ts#x"), call("c.ts#y"), call("d.ts#z")]);
    const choices = choose({ hidden: ["b.ts#x~1"], hiddenParts: ["fi:c.ts"] });
    expect(kinds(draw(st, { choices }))).toEqual(["entry start()", "call z()"]);
    const all = draw(st, { choices, showHidden: true });
    expect(all.rows.map((r) => r.ghost)).toEqual([false, true, true, false]);
  });
  it("shows only the calls into a folded participant", () => {
    const st = story([call("b.ts#x", [call("c.ts#y")])]);
    expect(kinds(draw(st, { choices: choose({ foldedParts: ["fi:b.ts"] }) }))).toEqual(["entry start()", "call x()"]);
  });
  it("puts participants that appear later after the ones on screen", () => {
    const st = story([call("b.ts#x", [call("n.ts#new")]), call("c.ts#y")]);
    const first = draw(st, { levels: 1 });
    expect(draw(st, { levels: 2, known: first.parts }).parts).toEqual([...first.parts, "fi:n.ts"]);
    expect(draw(st, { levels: 2, known: ["fi:c.ts", "fi:a/main.ts"] }).parts.slice(0, 2)).toEqual(["fi:c.ts", "fi:a/main.ts"]);
  });
  it("keeps a call with a note out of a fold", () => {
    const s = draw(story([call("a/main.ts#p"), call("a/main.ts#q"), call("a/main.ts#r")]), { choices: choose({ notes: { "a/main.ts#q~1": "look" } }) });
    expect(s.rows.find((r) => r.note)?.text).toBe("q()");
  });
  it("says the file of a call without a doc sentence when columns are folders", () => {
    const s = draw(story([call("a/bench.ts#run"), call("b/eval.ts#run", [], {}, { doc: "Scores it." })]), { grouping: { ...FILES, group: "folder" }, foldSteps: false });
    expect(s.rows.map((r) => r.sub)).toEqual([null, "in bench.ts", "Scores it."]);
  });
  it("never opens a recursive call", () => {
    const t = buildTree(story([call("b.ts#x", [], { recursive: true, more: true })]));
    const c = t.byKey.get("b.ts#x~1");
    expect(c?.t === "call" && canOpen(c)).toBe(false);
  });
});

describe("what matters first", () => {
  const scored = (id: string, importance: number, kids: StoryItem[] = [], o: Partial<CallItem> = {}) => call(id, kids, { importance, ...o });
  // Twelve calls: three strong ones, a hand-off at the end, and trivia between.
  const long = () =>
    story([
      scored("u.ts#argv", 30),
      scored("u.ts#env", 28),
      scored("cli/update.ts#tryUpdate", 88),
      scored("u.ts#root", 27),
      scored("u.ts#marker", 35),
      scored("infra/guard.ts#assertRuntime", 72),
      block("cond", "if", "(bad)", [scored("u.ts#warn", 31)]),
      scored("u.ts#argv", 46),
      { ...lost("watchParent"), importance: 14 },
      scored("u.ts#trace", 40),
      scored("u.ts#profile", 44),
      scored("a/main.ts#runMain", 78),
    ]);
  const pick = (s: Story) => mainCalls(buildTree(s));
  it("shows every call of a short function", () => {
    const s = story([scored("b.ts#x", 10), scored("c.ts#y", 90), lost("z")]);
    expect(pick(s).size).toBe(3);
    expect(kinds(draw(s, { main: pick(s), foldSteps: false }))).toEqual(["entry start()", "call x()", "call y()", "lost z()"]);
  });
  it("keeps the strongest callees of a long one, never fewer than five, each once", () => {
    const main = pick(long());
    // Three score 55 or more; the two next best fill up to five. `argv` counts once, at its stronger call.
    expect([...main].sort()).toEqual(["a/main.ts#runMain~1", "cli/update.ts#tryUpdate~1", "infra/guard.ts#assertRuntime~1", "u.ts#argv~2", "u.ts#profile~1"]);
    expect(STRONG).toBe(55);
  });
  it("never shows more than nine at the start, and six inside", () => {
    const many = (n: number, at: string) => Array.from({ length: n }, (_, i) => scored(`${at}/f${i}.ts#f${i}`, 90 - i));
    const s = story([...many(14, "x"), scored("deep.ts#deep", 99, many(11, "y"))]);
    const main = pick(s);
    const top = [...main].filter((k) => !k.includes(SEP));
    expect(top.length).toBe(SHOWN.start.max);
    expect(top).toContain("deep.ts#deep~1");
    expect([...main].filter((k) => k.includes(SEP)).length).toBe(SHOWN.inside.max);
  });
  it("counts a package that reaches files or the network for more", () => {
    const t = buildTree(story([{ ...pkg("node:fs", "readFile"), importance: 38 }, { ...pkg("lodash", "merge"), importance: 38 }]));
    expect(t.root.children.map((c) => rankOf(c as SCall))).toEqual([58, 38]);
  });
  it("folds the rest where it is, in source order, with a count", () => {
    const s = draw(long(), { main: pick(long()) });
    expect(kinds(s)).toEqual(["entry start()", "steps 2 smaller calls", "call tryUpdate()", "steps 2 smaller calls", "call assertRuntime()", "steps 1 smaller call", "call argv()", "steps 2 smaller calls", "call profile()", "self runMain()"]);
    expect(s.rows[1].sub).toBe("argv, env");
    // Nothing is hidden without being counted: 12 calls, 7 of them in folds.
    expect(s.counts).toMatchObject({ shown: 12, folded: 7, smaller: 7, unknown: 1 });
  });
  it("draws a call that matters also when it stays inside its file or has no known target", () => {
    const s = story([...Array.from({ length: 9 }, (_, i) => scored(`u.ts#f${i}`, 20 + i)), { ...lost("handlers.run"), importance: 70 }, scored("a/main.ts#inner", 80)]);
    const rows = kinds(draw(s, { main: pick(s) }));
    expect(rows).toContain("lost handlers.run()");
    expect(rows).toContain("self inner()");
  });
  it("opens a fold on a click, and shows everything when asked", () => {
    const main = pick(long());
    const open = draw(long(), { main, choices: choose({ open: { [`${RUN}u.ts#argv~1`]: true } }) });
    expect(kinds(open).slice(0, 4)).toEqual(["entry start()", "call argv()", "call env()", "call tryUpdate()"]);
    const all = draw(long(), { main: null, foldSteps: false });
    expect(all.rows.filter((r) => r.k === "call" || r.k === "self" || r.k === "lost").length).toBe(12);
    expect(all.counts.smaller).toBe(0);
  });
  it("does not open what is inside a smaller call until asked", () => {
    const s = story([...Array.from({ length: 9 }, (_, i) => scored(`u${i}.ts#f${i}`, 60 + i)), scored("small.ts#small", 10, [scored("in.ts#inside", 90)])]);
    const main = pick(s);
    const open = draw(s, { main, levels: 3, choices: choose({ open: { [`${RUN}small.ts#small~1`]: true } }) });
    expect(kinds(open).slice(-1)).toEqual(["call small()"]);
    expect(open.parts).not.toContain("fi:in.ts");
  });
  it("uses the same selection for the data flow and the architecture, and counts what is left out", () => {
    const tree = buildTree(long());
    const left = { smaller: 0 };
    const seen = seenCalls(tree, NO_CHOICES, FILES, 2, false, mainCalls(tree), left);
    expect(seen.map((x) => x.call.target!.name)).toEqual(["tryUpdate", "assertRuntime", "argv", "profile", "runMain"]);
    expect(left.smaller).toBe(7);
    expect(seenCalls(tree, NO_CHOICES, FILES, 2).length).toBe(12);
    // A call the reader wrote a note on is drawn, however small.
    expect(seenCalls(tree, choose({ notes: { "u.ts#env~1": "why" } }), FILES, 2, false, mainCalls(tree)).length).toBe(6);
  });
  it("remembers that the reader asked for every call", () => {
    const c = applyEdit(NO_CHOICES, { t: "all", on: true });
    expect(decodeChoices(encodeChoices(c))!.all).toBe(true);
    expect(decodeChoices(JSON.stringify({ v: 1 }))!.all).toBe(false);
    expect(applyEdit(c, { t: "all", on: true })).toBe(c);
  });
  it("gives every call of the mock stories a score", async () => {
    const st = await storyMock.getStory("src/agents/harness/lifecycle.ts", "runAgentHarnessLifecycleAttempt", 3);
    const tree = buildTree(st);
    for (const n of tree.byKey.values()) if (n.t === "call") expect(typeof n.item.importance).toBe("number");
  });
});

describe("layout", () => {
  it("places rows one under another and closes every bar and frame", async () => {
    const st = await storyMock.getStory("mock/huge.ts", "run");
    const s = sequence({ tree: buildTree(st), choices: NO_CHOICES, grouping: FILES, levels: 3, foldSteps: false });
    expect(s.rows.filter(isStep).length).toBeGreaterThan(400);
    const l = layoutSequence(s, 900);
    l.rows.forEach((r, i) => i && expect(r.y).toBe(l.rows[i - 1].y + l.rows[i - 1].h));
    expect(l.bars.every((b) => b.y2 >= b.y1 && b.level >= 0)).toBe(true);
    expect(l.frames.every((f) => f.y2 > f.y1)).toBe(true);
    const [a, b] = rowsIn(l.rows, 4000, 4900);
    expect(b - a).toBeLessThan(45);
    expect(l.rows[a].y + l.rows[a].h).toBeGreaterThanOrEqual(4000);
    expect(l.rows[b - 1].y).toBeLessThanOrEqual(4900);
  });
  it("breaks long names at their seams", () => {
    expect(wrapName("short", 10)).toEqual(["short"]);
    expect(wrapName("createHarnessDiagnostics", 14)).toEqual(["createHarness", "Diagnostics"]);
    expect(wrapName("tts-tool-result-provenance.ts", 16)).toEqual(["tts-tool-result-", "provenance.ts"]);
  });
});

describe("the first view", () => {
  const view = (s: Story, c = NO_CHOICES) => {
    const t = buildTree(s);
    return chooseView(t, c, folderDepthFor(t), s.depth);
  };
  it("opens one level, with 3 to 8 participants", () => {
    const v = view(story(Array.from({ length: 5 }, (_, i) => call(`src/m${i}.ts#f${i}`, [call(`src/m${i}.ts#g${i}`)]))));
    expect(v).toMatchObject({ levels: 2, foldSteps: true, grouping: { group: "class" } });
  });
  it("gathers many files into folders", () => {
    const v = view(story(Array.from({ length: 16 }, (_, i) => call(`src/d${i % 4}/m${i}.ts#f${i}`))));
    expect(v.grouping.group).toBe("folder");
  });
  it("uses functions as columns when everything is in one file", () => {
    const v = view(story([call("a/main.ts#p", [call("a/main.ts#q"), call("a/main.ts#r")]), call("a/main.ts#s"), call("a/main.ts#t")]));
    expect(v.grouping.group).toBe("function");
  });
  it("opens no calls when the start is already long", () => {
    const v = view(story(Array.from({ length: 40 }, (_, i) => call(`src/m${i % 5}.ts#f${i}`, [call(`src/m${(i + 1) % 5}.ts#g${i}`), call(`src/m${(i + 2) % 5}.ts#h${i}`)]))));
    expect(v.levels).toBe(1);
  });
  it("keeps what the reader set", () => {
    const v = view(story([call("b.ts#x")]), choose({ levels: { ...NO_CHOICES.levels, sequence: 3 }, group: { ...NO_CHOICES.group, sequence: "folder" }, foldSteps: true, packages: "together" }));
    expect(v).toEqual({ levels: 3, foldSteps: true, grouping: { group: "folder", folderDepth: 1, mergePackages: true } });
  });
});

describe("edits", () => {
  it("undo and redo", () => {
    let u = startUndo(NO_CHOICES);
    u = edit(u, { t: "hide", key: "k" });
    u = edit(u, { t: "name", id: "fi:b.ts", name: " Store " });
    expect(u.now.names).toEqual({ "fi:b.ts": "Store" });
    u = undo(undo(u));
    expect(u.now).toBe(NO_CHOICES);
    expect(undo(u)).toBe(u);
    u = redo(u);
    expect(u.now.hidden).toEqual(["k"]);
    u = edit(u, { t: "note", key: "k", text: "n" });
    expect(u.future).toEqual([]);
  });
  it("an edit that changes nothing leaves no step to undo", () => {
    const u = edit(startUndo(choose({ open: { a: true } })), { t: "open", key: "a", open: true });
    expect(u.past).toHaveLength(0);
  });
  it("a new depth forgets folds made by hand", () => {
    expect(applyEdit(choose({ open: { a: true } }), { t: "levels", drawing: "sequence", levels: 3 })).toMatchObject({ open: {}, levels: { sequence: 3 } });
  });
  it("survive saving", () => {
    const c = choose({ hidden: ["a"], names: { x: "y" }, notes: { b: "c" }, open: { d: false }, order: ["z"], packages: "none", levels: { sequence: 2, dataflow: null, architecture: 3 } });
    expect(decodeChoices(encodeChoices(c))).toEqual(c);
  });
  it("refuse states of another version, and repair damaged ones", () => {
    expect(decodeChoices("{")).toBeNull();
    expect(decodeChoices("null")).toBeNull();
    expect(decodeChoices(JSON.stringify({ ...NO_CHOICES, v: 2 }))).toBeNull();
    expect(decodeChoices(JSON.stringify({ v: 1, hidden: [1, "a"], open: { x: "yes", y: true }, group: { sequence: "planet" }, levels: 3 }))).toEqual(choose({ hidden: ["a"], open: { y: true } }));
  });
  it("drop what the code no longer has, and count it", () => {
    const now = buildTree(story([call("b.ts#x", [call("c.ts#y")])]));
    const c = choose({ hidden: ["b.ts#x~1", "gone.ts#f~1"], notes: { [`b.ts#x~1${SEP}c.ts#y~1`]: "n", "b.ts#x~2": "second call is gone" }, open: { [`${RUN}b.ts#x~1`]: true }, names: { "fi:c.ts": "C", "fi:gone.ts": "G" }, order: ["fi:gone.ts", "fi:b.ts"] });
    const p = prune(c, now, allPartIds(now, 9));
    expect(p.dropped).toBe(3);
    expect(p.choices).toMatchObject({ hidden: ["b.ts#x~1"], names: { "fi:c.ts": "C" }, order: ["fi:b.ts"] });
    expect(Object.keys(p.choices.notes)).toEqual([`b.ts#x~1${SEP}c.ts#y~1`]);
  });
  it("know which calls to load first", () => {
    const c = choose({ open: { [`a~1${SEP}b~1`]: true, z: false }, notes: { [`a~1${SEP}b~1${SEP}c~1`]: "n" } });
    expect(callsToLoad(c)).toEqual(["a~1", `a~1${SEP}b~1`]);
  });
});

describe("data flow and architecture", () => {
  const p = (name: string, typeText: string) => ({ name, typeText, default: null, rest: false, optional: false });
  const st = story([call("src/db/store.ts#load", [pkg("rusqlite", "query")], {}, { params: [p("id", "Id")], returns: "Row" }), call("src/ui/view.ts#show", [call("src/db/store.ts#load", [], {}, { params: [p("id", "Id")], returns: "Row" })], {}, { params: [p("row", "Row")] }), pkg("lodash", "map"), lost("x.y")], { params: [p("req", "Request")], returns: "Page" });
  const fns: Grouping = { group: "function", folderDepth: 9, mergePackages: false };
  it("arrows carry parameters one way and results the other", () => {
    const t = buildTree(st);
    const g = dataFlow(t, seenCalls(t, NO_CHOICES, fns, 3), fns, (id) => describePart(id).name);
    const link = (a: string, b: string) => g.links.find((l) => l.from === a && l.to === b)!;
    expect(link(CALLER, "fn:a/main.ts#start")).toMatchObject({ passes: ["req: Request"], returns: ["Page"] });
    expect(link("fn:a/main.ts#start", "fn:src/db/store.ts#load")).toMatchObject({ passes: ["id: Id"], returns: ["Row"], main: true });
    expect(link("fn:src/ui/view.ts#show", "fn:src/db/store.ts#load").main).toBe(false);
    expect(g.nodes.find((n) => n.id === "pk:rusqlite")).toMatchObject({ kind: "store", store: "database" });
    expect(g.nodes.find((n) => n.id === ALL_PACKAGES)).toMatchObject({ kind: "package", fns: ["lodash"] });
    expect(g.unknown).toBe(1);
  });
  it("boxes never overlap", async () => {
    for (const unit of ["runAgentHarnessLifecycleAttempt", "createAgentHarnessLifecycleDiagnostics.fail"]) {
      const t = buildTree(await storyMock.getStory("src/agents/harness/lifecycle.ts", unit));
      const depth = folderDepthFor(t);
      const folders: Grouping = { group: "folder", folderDepth: depth, mergePackages: false };
      for (const g of [dataFlow(t, seenCalls(t, NO_CHOICES, fns, 3), fns, (id) => describePart(id).name, 700), architecture(t, seenCalls(t, NO_CHOICES, folders, 3), folders, 700)])
        g.nodes.forEach((a, i) => g.nodes.slice(i + 1).forEach((b) => expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} and ${b.id}`).toBe(true)));
    }
  });
  it("counts the calls behind each link between folders", () => {
    const t = buildTree(st);
    const g: Grouping = { group: "folder", folderDepth: 9, mergePackages: false };
    const a = architecture(t, seenCalls(t, NO_CHOICES, g, 3), g, 900);
    expect(a.links.map((l) => [l.from, l.to, l.calls.length])).toEqual([["fo:a", "fo:src/db", 1], ["fo:src/db", "pk:rusqlite", 1], ["fo:a", "fo:src/ui", 1], ["fo:src/ui", "fo:src/db", 1], ["fo:a", "pk:lodash", 1]]);
  });
  it("shortens data by whole items", () => {
    expect(joinData(["a: A", "b: B", "c: C"], 13)).toBe("a: A +2");
    expect(joinData(["a: A", "b: B"], 40)).toBe("a: A, b: B");
    expect(dataLines(["alpha: Alpha", "beta: Beta", "gamma: G"], 14)).toEqual(["alpha: Alpha,", "beta: Beta +1"]);
    expect(dataLines([], 10)).toEqual([]);
  });
  it("finds the story's own types", () => {
    expect(typesIn(["Promise<Map<string, StoryItem>>", "Vec<Row>", "T", null])).toEqual(["StoryItem", "Row"]);
  });
});

/** Checks the parts of the sequence grammar that make Mermaid stop: blocks, activations, names. */
function checkSequence(text: string) {
  const [head, ...lines] = text.trimEnd().split("\n").map((l) => l.trim());
  expect(head).toBe("sequenceDiagram");
  const open: string[] = [];
  const parts = new Set<string>();
  const active = new Map<string, number>();
  for (const l of lines) {
    if (l.startsWith("%%")) continue;
    let m;
    if ((m = /^participant (p\d+) as [^#;]*(?:#\w+;[^#;]*)*$/.exec(l))) parts.add(m[1]);
    else if ((m = /^(p\d+)(->>|-->>)(p\d+): (.+)$/.exec(l))) expect(parts.has(m[1]) && parts.has(m[3])).toBe(true);
    else if ((m = /^Note (?:over|right of) (p\d+): (.+)$/.exec(l))) expect(parts.has(m[1])).toBe(true);
    else if ((m = /^activate (p\d+)$/.exec(l))) active.set(m[1], (active.get(m[1]) ?? 0) + 1);
    else if ((m = /^deactivate (p\d+)$/.exec(l))) {
      expect(active.get(m[1]) ?? 0).toBeGreaterThan(0);
      active.set(m[1], active.get(m[1])! - 1);
    } else if ((m = /^(alt|opt|loop|critical) (.+)$/.exec(l))) open.push(m[1]);
    else if (/^else .+$/.test(l)) expect(open.at(-1)).toBe("alt");
    else if (/^option .+$/.test(l)) expect(open.at(-1)).toBe("critical");
    else if (l === "end") expect(open.pop()).toBeDefined();
    else throw new Error(`not a Mermaid line: ${l}`);
    // `;` ends a statement and `#` starts a comment unless they are an entity code.
    expect(l.replace(/#\w+;/g, "")).not.toMatch(/[#;<>](?<!>>)(?!>)/);
  }
  expect(open).toEqual([]);
  expect([...active.values()].every((n) => n === 0)).toBe(true);
}

describe("Mermaid", () => {
  it("escapes what would end a line or turn into HTML", () => {
    expect(mermaidText("a; b # c\n<T>&")).toBe("a#59; b #35; c #lt;T#gt;#amp;");
    expect(mermaidLabel('say "hi" `x`')).toBe("say #quot;hi#quot; #96;x#96;");
  });
  it("writes a whole sequence", () => {
    const s = draw(story([call("b.ts#x", [call("c.ts#y")], {}, { returns: "Vec<Out>" }), block("cond", "if", "(a)", [call("b.ts#x2")]), block("cond", "else", "", [exit("throw", "E")]), lost("q")], { returns: "R" }), { choices: choose({ notes: { "b.ts#x2~1": "slow; careful" } }) });
    const text = sequenceMermaid(s, (id) => describePart(id).name);
    checkSequence(text);
    expect(text).toBe(
      [
        "sequenceDiagram",
        "    participant p1 as a/main.ts",
        "    participant p2 as b.ts",
        "    participant p3 as c.ts",
        "    Note over p1: starts at start()",
        "    p1->>p2: x()",
        "    activate p2",
        "    p2->>p3: y()",
        "    p2-->>p1: Vec#lt;Out#gt;",
        "    deactivate p2",
        "    alt a",
        "        p1->>p2: x2()",
        "        Note right of p2: slow#59; careful",
        "    else otherwise",
        "        Note over p1: throws E",
        "    end",
        "    Note right of p1: q(), target not known",
        "    Note over p1: returns R",
        "",
      ].join("\n"),
    );
  });
  it("stays valid for every mock story at every depth, folded and open", async () => {
    const units = ["runAgentHarnessLifecycleAttempt", "runAgentHarnessLifecycleFinalization", "createAgentHarnessLifecycleDiagnostics.fail", "agentRunMessageContent"];
    const stories = [await storyMock.getStory("mock/huge.ts", "run"), ...(await Promise.all(units.map((x) => storyMock.getStory("src/agents/harness/lifecycle.ts", x))))];
    for (const st of stories)
      for (const levels of [1, 2, 3])
        for (const foldSteps of [true, false])
          for (const group of ["folder", "file", "class", "function"] as const) {
            const tree = buildTree(st);
            const s = sequence({ tree, choices: NO_CHOICES, grouping: { group, folderDepth: 9, mergePackages: false }, levels, foldSteps });
            checkSequence(sequenceMermaid(s, (id) => describePart(id).name, "A title"));
          }
  });
  it("writes flowcharts with quoted labels", () => {
    const g: Grouping = { group: "folder", folderDepth: 9, mergePackages: false };
    const t = buildTree(story([call("b/x.ts#f"), pkg("node:fs", "read"), pkg("undici", "fetch")]));
    const a = architecture(t, seenCalls(t, NO_CHOICES, g, 2), g, 900);
    expect(graphMermaid(a, "architecture", (id) => (id === "fo:b" ? 'the "b" part' : describePart(id).name))).toBe(
      ["flowchart TD", '    n1["a"]', '    n2["the #quot;b#quot; part"]', '    n3[("node:fs (files)")]', '    n4{{"undici (network)"}}', '    n1 -->|"calls 1"| n2', '    n1 -->|"calls 1"| n3', '    n1 -->|"calls 1"| n4', ""].join("\n"),
    );
    const d = dataFlow(t, seenCalls(t, NO_CHOICES, g, 2), g, (id) => describePart(id).name);
    for (const l of graphMermaid(d, "dataflow", (id) => describePart(id).name).trimEnd().split("\n").slice(1)) expect(l).toMatch(/^ {4}n\d+(\W.*"\W*| (-->|-\.->)(\|"[^"]+"\|)? n\d+)$/);
  });
});

describe("paths", () => {
  it("offer the folder that was typed, then hits, once each", () => {
    const hit = (kind: "file" | "symbol", path: string, name: string) => ({ kind, path, name, line: null, symbolKind: null, score: 1 });
    const got = placesFor([hit("symbol", "src/infra/a.ts", "infraStart"), hit("file", "src/infra/a.ts", "a.ts"), hit("file", "src/infra/a.ts", "a.ts")], "infra");
    expect(got.map((g) => g.id)).toEqual(["src/infra", "src/infra/a.ts#infraStart", "src/infra/a.ts"]);
  });
  it("take a place typed in full as it is", () => {
    const hit = (kind: "file" | "symbol", path: string, name: string) => ({ kind, path, name, line: null, symbolKind: null, score: 1 });
    const mains = [hit("symbol", "fixtures/Program.cs", "Main"), hit("symbol", "cli/main.rs", "main")];
    expect(placesFor(mains, "cli/main.rs#main")[0].id).toBe("cli/main.rs#main");
    // Also when the search did not return it.
    expect(placesFor(mains.slice(0, 1), "cli/Main.rs#main")[0]).toEqual({ id: "cli/Main.rs#main", kind: "symbol", name: "main", path: "cli/Main.rs" });
    expect(placesFor([hit("file", "crates/graph/Cargo.toml", "Cargo.toml")], "crates/graph")[0]).toMatchObject({ id: "crates/graph", kind: "folder" });
  });
  it("offer the folder of a path typed in full or half-way, before the files in it", () => {
    const hit = (path: string) => ({ kind: "file" as const, path, name: path.split("/").pop()!, line: null, symbolKind: null, score: 1 });
    const files = [hit("extensions/telegram/api.ts"), hit("extensions/telegram/src/bot.ts"), hit("extensions/telegram/src/send.ts")];
    expect(placesFor(files, "extensions/telegram").map((p) => p.id)).toEqual(["extensions/telegram", "extensions/telegram/api.ts", "extensions/telegram/src/bot.ts", "extensions/telegram/src/send.ts"]);
    expect(placesFor(files, "extensions/telegram/")[0].id).toBe("extensions/telegram");
    // A name that is not finished finds the folders it can become, not the ones below them.
    const cli = [hit("crates/iso-cli/src/main.rs"), hit("crates/iso-cli/src/serve/http.rs"), hit("crates/iso-cli/scripts/run.sh")];
    expect(placesFor(cli, "crates/iso-cli/s").slice(0, 2).map((p) => p.id).sort()).toEqual(["crates/iso-cli/scripts", "crates/iso-cli/src"]);
    expect(placesFor(cli, "iso-cli/sr")[0]).toMatchObject({ id: "crates/iso-cli/src", kind: "folder" });
    // A word alone is a wish for a function: folders stay last.
    expect(placesFor(cli, "ser").map((p) => p.kind).pop()).toBe("folder");
  });
  it("fold the middle of long ones", () => {
    expect(foldedMiddle(7)).toBeNull();
    expect(foldedMiddle(12)).toEqual([3, 10]);
  });
  it("say what tells them apart", async () => {
    const r = await storyMock.findPaths("src/agents/harness/lifecycle.ts#runAgentHarnessLifecycleAttempt", "src/infra", 4);
    expect(r.paths.length).toBeGreaterThan(1);
    const lens = r.paths.map((p) => p.steps.length);
    expect(lens).toEqual([...lens].sort((a, b) => a - b));
    expect(pathWords(r.paths[0], r.paths).map((w) => w.word)).toEqual(["via", "to"]);
    expect(pathWords({ steps: [r.paths[0].steps[0], r.paths[0].steps[1]] }, [r.paths[0]])).toEqual([{ word: "calls it directly", names: [] }]);
  });
});
