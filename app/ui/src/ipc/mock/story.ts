// Mock data for stories, call paths and saved diagrams. Stories are derived from the mock files'
// call flows (the same units the file view shows), so lines and names match the code beside them;
// the small overlay below gives the imported functions, which are stubs here, something to do.
// `mock/huge.ts#run` is a generated story of about 400 calls, `mock/quiet.ts#noop` has none.
import type { CallPath } from "../bindings/CallPath";
import type { Diagram } from "../bindings/Diagram";
import type { FileView } from "../bindings/FileView";
import type { FlowItem } from "../bindings/FlowItem";
import type { FlowUnit } from "../bindings/FlowUnit";
import type { ParamInfo } from "../bindings/ParamInfo";
import type { PathSearch } from "../bindings/PathSearch";
import type { Story } from "../bindings/Story";
import type { StoryItem } from "../bindings/StoryItem";
import type { StoryTarget } from "../bindings/StoryTarget";
import data from "./data/mock.json";

const FILES = (data as unknown as { files: Record<string, { flows: Record<string, FlowUnit>; view: FileView }> }).files;
const SHOP = "mock/huge.ts";

const p = (name: string, typeText: string | null = null): ParamInfo => ({ name, typeText, default: null, rest: false, optional: false });
const target = (path: string, name: string, o: Partial<StoryTarget> = {}): StoryTarget => ({ symbol: `${path}#${name}`, path, name, owner: null, start: 3, end: 5, exported: true, doc: null, params: [], returns: null, test: false, ...o });

/** Types and calls of the imported functions, by name. `[package, function]` or a repo target. */
const OVERLAY: Record<string, { params?: ParamInfo[]; returns?: string; doc?: string; calls?: ([string, string] | StoryTarget)[] }> = {
  getRuntimeConfigSnapshot: { returns: "RuntimeConfig", doc: "Reads the config file once and keeps the parsed result.", calls: [["node:fs", "readFileSync"], ["zod", "parse"]] },
  resolveDiagnosticModelContentCapturePolicy: { params: [p("config", "RuntimeConfig")], returns: "ContentCapturePolicy", doc: "Decides which parts of a conversation may be recorded." },
  truncateDiagnosticContent: { params: [p("text", "string")], returns: "string", doc: "Cuts text to the size limit for diagnostics." },
  emitTrustedDiagnosticEventWithPrivateData: { params: [p("event", "DiagnosticEvent"), p("privateData", "PrivateData")], returns: "void", doc: "Sends an event, with content only trusted listeners see.", calls: [target("src/infra/diagnostic-events.ts", "emitTrustedDiagnosticEvent", { params: [p("event", "DiagnosticEvent")], returns: "void" }), ["undici", "fetch"]] },
  emitTrustedDiagnosticEvent: { params: [p("event", "DiagnosticEvent")], returns: "void", doc: "Sends an event to every listener." },
  getActiveDiagnosticTraceContext: { returns: "TraceContext | undefined", doc: "The trace this code runs in, if any." },
  createChildDiagnosticTraceContext: { params: [p("parent", "TraceContext")], returns: "TraceContext" },
  freezeDiagnosticTraceContext: { params: [p("trace", "TraceContext")], returns: "TraceContext" },
  runWithDiagnosticTraceContext: { params: [p("trace", "TraceContext"), p("fn", "() => Promise<T>")], returns: "Promise<T>", doc: "Runs a function inside a trace." },
  subscribeAgentCommentaryDiagnostics: { params: [p("runId", "string"), p("base", "DiagnosticBase")], returns: "() => void", doc: "Records the agent's commentary until unsubscribed." },
  assertContextEngineHostSupport: { params: [p("engine", "ContextEngine"), p("host", "Host")], returns: "void", doc: "Throws when the engine needs something the host lacks." },
  resolveFinalMessageRawText: { params: [p("assistant", "AssistantMessage")], returns: "string | undefined" },
  copyCoreTtsAttemptResultProvenance: { params: [p("from", "EmbeddedRunAttemptResult"), p("to", "EmbeddedRunAttemptResult")], returns: "EmbeddedRunAttemptResult" },
  recordAgentHarnessPreflightOwner: { params: [p("error", "unknown"), p("owner", "string")], returns: "void" },
  assertSettledTurnFinalizationResult: { params: [p("result", "unknown")], returns: "AgentHarnessSettledTurnFinalizationResult" },
  diagnosticErrorCategory: { params: [p("error", "unknown")], returns: "string" },
  diagnosticErrorMessage: { params: [p("error", "unknown")], returns: "string" },
};

function resolveModule(from: string, mod: string): string {
  const out = from.split("/").slice(0, -1);
  for (const part of mod.replace(/\.js$/, ".ts").split("/")) {
    if (part === "..") out.pop();
    else if (part !== ".") out.push(part);
  }
  return out.join("/");
}

function targetOf(path: string, name: string): StoryTarget | null {
  const f = FILES[path];
  const u = f?.flows[name];
  const o = OVERLAY[name];
  if (!u) return o ? target(path, name, { params: o.params ?? [], returns: o.returns ?? null, doc: o.doc ?? null }) : null;
  const card = f.view.functions.find((c) => c.name === name);
  return target(path, name, {
    symbol: card?.id ?? `${path}#${name}`,
    owner: u.method ? u.owner : null,
    start: u.start,
    end: u.end,
    exported: card?.exported ?? false,
    doc: o?.doc ?? card?.summary?.desc ?? null,
    params: o?.params ?? card?.sig?.params ?? u.params.map((n) => p(n)),
    returns: o ? (o.returns ?? null) : (card?.sig?.returns ?? null),
  });
}

interface Count {
  resolved: number;
  external: number;
  unknown: number;
  hidden: number;
}

function itemsOf(path: string, name: string, depth: number, above: string[], n: Count, id: string): StoryItem[] {
  const u = FILES[path]?.flows[name];
  const extra = OVERLAY[name]?.calls;
  if (extra) {
    return extra.map((c, i): StoryItem => {
      const base = { t: "call" as const, id: `${id}.${i}`, line: 4, awaited: false, confidence: "exact" as const, children: [], more: false, recursive: false, importance: 50 };
      if (Array.isArray(c)) {
        n.external++;
        return { ...base, label: c[1], resolution: "external", target: null, external: c[0] };
      }
      n.resolved++;
      return { ...base, label: c.name, resolution: "repo", target: c, external: null };
    });
  }
  if (!u) return [];
  const walk = (items: FlowItem[], at: string): StoryItem[] =>
    items.flatMap((it, i): StoryItem[] => {
      const here = `${at}.${i}`;
      if (it.t === "exit") return [{ t: "exit", kind: it.kind, label: it.label, line: it.line }];
      if (it.t === "block") return [{ t: "block", kind: it.kind, kw: it.kw, label: it.label, line: it.line, children: walk(it.children, here) }];
      const inner = walk(it.inner ?? [], `${here}i`);
      const k = it.target.kind;
      if (k === "builtin" || k === "local") {
        if (k === "builtin") n.hidden++;
        return inner;
      }
      let t: StoryTarget | null = null;
      if (k === "fn" && it.target.id) t = targetOf(path, it.target.id);
      else if (k === "method" && it.target.unit) t = targetOf(path, it.target.unit);
      else if (k === "ext" && it.target.module?.startsWith(".")) t = targetOf(resolveModule(path, it.target.module), it.target.id!);
      const ext = !t && k === "ext" && !it.target.module?.startsWith(".") ? (it.target.module ?? null) : null;
      if (t) n.resolved++;
      else if (ext) n.external++;
      else n.unknown++;
      const key = t && `${t.path}#${t.name}`;
      const recursive = !!key && above.includes(key);
      const has = !!t && (!!OVERLAY[t.name]?.calls || (FILES[t.path]?.flows[t.name]?.tree ?? []).some((x) => x.t !== "exit"));
      const follow = has && !recursive && depth > 1;
      const children = follow ? itemsOf(t!.path, t!.name, depth - 1, [...above, key!], n, here) : [];
      return [
        { t: "call", id: here, label: it.label, line: it.line, awaited: it.await, resolution: t ? "repo" : ext ? "external" : "unknown", confidence: t && k === "method" ? "heuristic" : "exact", target: t, external: ext ?? (t ? null : k === "method" ? (it.label.split(".")[0] ?? null) : null), children, more: has && !recursive && !follow, recursive, importance: t ? (it.await ? 62 : 48) : ext ? 30 : 14 },
        ...inner,
      ];
    });
  return walk(u.tree, id);
}

/** About 400 calls over a dozen files, to see that long diagrams stay quick. */
function huge(): Story {
  const n: Count = { resolved: 0, external: 0, unknown: 0, hidden: 60 };
  const mods = ["cart", "catalog", "pricing", "stock", "payment", "mail", "audit", "session", "search", "ship"];
  const items: StoryItem[] = [];
  for (let i = 0; i < 100; i++) {
    const m = mods[(i * 3) % mods.length];
    const kids: StoryItem[] = [0, 1, 2].map((k) => {
      const q = mods[(i + k * 4) % mods.length];
      const ext = k === 2;
      if (ext) n.external++;
      else n.resolved++;
      return { t: "call", id: `${i}.${k}`, label: ext ? "query" : `${q}Step${i}`, line: 4, awaited: false, resolution: ext ? "external" : "repo", confidence: "exact", target: ext ? null : target(`src/${q}/index.ts`, `${q}Step${i}`, { params: [p("id", "string")], returns: "void" }), external: ext ? "pg" : null, children: [], more: false, recursive: false, importance: ext ? 30 : 40 };
    });
    n.resolved++;
    const call: StoryItem = { t: "call", id: `${i}`, label: `${m}Task${i}`, line: 4, awaited: i % 4 === 0, resolution: "repo", confidence: i % 9 ? "exact" : "heuristic", target: target(`src/${m}/index.ts`, `${m}Task${i}`, { params: [p("order", "Order")], returns: "Receipt", doc: `Handles step ${i} of an order.` }), external: null, children: kids, more: false, recursive: false, importance: i % 4 === 0 ? 62 : 45 };
    items.push(i % 10 === 5 ? { t: "block", kind: "loop", kw: "loop", label: "for (const item of order.items)", line: 4, children: [call] } : call);
  }
  return { root: target(SHOP, "run", { params: [p("order", "Order")], returns: "Receipt", doc: "Runs every step of a very long order." }), items, depth: 3, ...n, truncated: true };
}

function story(path: string, unit: string, depth: number): Story {
  if (path === SHOP) return huge();
  if (path === "mock/quiet.ts") return { root: target(path, unit, { doc: "Does nothing." }), items: [], depth, resolved: 0, external: 0, unknown: 0, hidden: 2, truncated: false };
  const root = targetOf(path, unit);
  if (!root) throw new Error(`No function ${unit} in ${path}`);
  const n: Count = { resolved: 0, external: 0, unknown: 0, hidden: 0 };
  const items = itemsOf(path, unit, depth, [`${path}#${unit}`], n, "0");
  return { root, items, depth, ...n, truncated: false };
}

function matches(t: StoryTarget, place: string): boolean {
  const [path, name] = place.split("#");
  if (name) return t.path === path && t.name === name;
  return t.path === path || t.path.startsWith(path.replace(/\/?$/, "/"));
}

function findPaths(from: string, to: string, limit: number): PathSearch {
  const starts: StoryTarget[] = [];
  for (const [path, f] of Object.entries(FILES)) for (const name of Object.keys(f.flows)) {
    const t = targetOf(path, name);
    if (t && matches(t, from)) starts.push(t);
  }
  const paths: CallPath[] = [];
  const queue: CallPath["steps"][] = starts.map((t) => [{ target: t, callLine: 0, confidence: "exact", callers: 0 }]);
  const seen = new Set<string>();
  let visited = 0;
  while (queue.length && paths.length < limit) {
    const steps = queue.shift()!;
    const last = steps[steps.length - 1];
    const id = `${last.target.path}#${last.target.name}`;
    if (steps.length > 1 && matches(last.target, to)) {
      paths.push({ steps });
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    visited++;
    const calls = (items: StoryItem[]) => {
      for (const it of items) {
        if (it.t === "block") calls(it.children);
        else if (it.t === "call" && it.target && !steps.some((s) => s.target.name === it.target!.name && s.target.path === it.target!.path)) queue.push([...steps, { target: it.target, callLine: it.line, confidence: it.confidence, callers: 0 }]);
      }
    };
    calls(itemsOf(last.target.path, last.target.name, 1, [], { resolved: 0, external: 0, unknown: 0, hidden: 0 }, "p"));
  }
  // The mock has no index to say where a trail stops: only how far it got.
  return { paths, visited, truncated: false, trail: paths.length ? null : { forward: visited, forwardCalls: 0, backward: 0, stops: [], roots: [] } };
}

const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const KEY = "isoline.mock.diagrams";
/** Kept for the browser session, so a reload can reopen a saved diagram. */
let saved: Diagram[] = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Diagram[];
  } catch {
    return [];
  }
})();
const keep = (d: Diagram[]) => {
  saved = d;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage unavailable */
  }
  return structuredClone(d);
};

export const storyMock = {
  getStory: async (path: string, unit: string, depth = 3): Promise<Story> => (await wait(), structuredClone(story(path, unit, depth))),
  findPaths: async (from: string, to: string, limit = 5): Promise<PathSearch> => (await wait(), structuredClone(findPaths(from, to, limit))),
  diagrams: async (): Promise<Diagram[]> => structuredClone(saved),
  saveDiagram: async (d: Diagram): Promise<Diagram[]> => keep([{ ...d, updatedAt: Math.floor(Date.now() / 1000) }, ...saved.filter((x) => x.id !== d.id)]),
  deleteDiagram: async (id: string): Promise<Diagram[]> => keep(saved.filter((x) => x.id !== id)),
};
