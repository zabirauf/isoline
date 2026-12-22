// The mock's file views were built before the file page had a neighbourhood. This fills in what
// the engine now sends, from what a view already holds: calls between cards as links, who uses
// the file (from its importers), what it depends on (from its imports) and its first comment.
import type { DepGroup } from "../bindings/DepGroup";
import type { DepItem } from "../bindings/DepItem";
import type { FileView } from "../bindings/FileView";
import type { FnCard } from "../bindings/FnCard";
import type { FnLink } from "../bindings/FnLink";
import type { SymbolUse } from "../bindings/SymbolUse";
import type { UseGroup } from "../bindings/UseGroup";

/** A view as the mock's data holds it: without the fields `withNeighbourhood` fills in. */
export type RawFnCard = Omit<FnCard, "story" | "test"> & Partial<Pick<FnCard, "story" | "test">>;
export type RawFileView = Omit<FileView, "functions" | "purpose" | "usedBy" | "dependsOn" | "links"> & { functions: RawFnCard[] } & Partial<Pick<FileView, "purpose" | "usedBy" | "dependsOn" | "links">>;

const dir = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const isTest = (p: string) => /\.(test|spec)[.-]/.test(p) || /(^|\/)(tests?|__tests__)\//.test(p);
const CALLERS = ["registerHarness", "runEmbeddedAttempt", "handleAgentTurn"];

/** Line of the first call of `name` inside lines `start` to `end`, else `start`. */
function callLine(lines: string[], start: number, end: number, name: string): number {
  const bare = name.split(".").pop()!;
  for (let l = start + 1; l <= Math.min(end, lines.length); l++) if (lines[l - 1].includes(bare + "(")) return l;
  return start;
}

function purposeOf(lines: string[]): FileView["purpose"] {
  const text: string[] = [];
  let end = 0;
  while (end < lines.length && lines[end].trim().startsWith("//")) text.push(lines[end++].trim().replace(/^\/\/+\s?/, ""));
  if (!text.length) return null;
  return { text: text.join(" "), doc: false, start: 1, end };
}

export function withNeighbourhood(view: RawFileView, source: string): FileView {
  if (view.links && view.usedBy && view.dependsOn) return view as FileView;
  const lines = source.split("\n");
  const links: FnLink[] = view.functions.flatMap((f) => f.calls.map((to) => ({ from: f.name, to, line: callLine(lines, f.start, f.end, to), count: 1, confidence: "exact" as const, via: null })));
  const functions = view.functions.map((f) => ({
    ...f,
    test: false,
    story: f.unit ? { here: f.calls.length, elsewhere: f.uses.length, external: 0, unknown: 0, hidden: 2, truncated: false } : null,
  }));

  const importers = view.importers ?? [];
  const code = importers.filter((i) => !isTest(i.path));
  const tests = importers.filter((i) => isTest(i.path));
  const groupsOf = (n: number, kind: "call" | "import"): UseGroup[] => {
    const out: UseGroup[] = [];
    for (const [list, test] of [
      [code.slice(0, n), false],
      [tests, true],
    ] as const) {
      const by = new Map<string, typeof importers>();
      list.forEach((i) => by.set(dir(i.path), [...(by.get(dir(i.path)) ?? []), i]));
      for (const [folder, fs] of by)
        out.push({ folder, test, files: fs.length, refs: fs.slice(0, 4).map((i, k) => ({ path: i.path, line: (i.line ?? 1) + (kind === "call" ? 20 + k * 7 : 0), by: kind === "call" ? CALLERS[k % CALLERS.length] : null, kind })) });
    }
    return out;
  };
  const use = (name: string, kind: SymbolUse["kind"], line: number, n: number, how: "call" | "import"): SymbolUse => {
    const groups = groupsOf(n, how);
    const files = groups.filter((g) => !g.test).reduce((s, g) => s + g.files, 0);
    const testFiles = groups.filter((g) => g.test).reduce((s, g) => s + g.files, 0);
    return { name, kind, line, exported: true, files, testFiles, callers: how === "call" ? files : 0, groups, moreGroups: 0, moreFiles: 0 };
  };
  const symbols: SymbolUse[] = [
    ...functions.filter((f) => f.exported && importers.length > 0).map((f) => use(f.qualifiedName, f.kind, f.start, Math.max(1, f.externalCallers), "call")),
    ...view.types.filter((t) => t.exported && importers.length > 0).map((t) => use(t.name, t.kind, t.start, 1, "import")),
  ].sort((a, b) => b.files - a.files);
  const unused: SymbolUse[] = importers.length
    ? []
    : functions.filter((f) => f.exported).map((f) => ({ name: f.qualifiedName, kind: f.kind, line: f.start, exported: true, files: 0, testFiles: 0, callers: 0, groups: [], moreGroups: 0, moreFiles: 0 }));

  const here = dir(view.path);
  const repo = new Map<string, DepItem[]>();
  const packages: DepItem[] = [];
  for (const m of view.modules) {
    if (m.symbols.length > 0 && m.symbols.every((s) => s.member)) continue;
    const names = m.symbols.map((s) => s.name);
    const item: DepItem = { name: m.resolved ? m.resolved.slice(m.resolved.lastIndexOf("/") + 1) : m.id.replace(/^node:/, ""), path: m.resolved, names, typeOnly: names.length > 0 && m.symbols.every((s) => s.typeOnly), line: m.line, calls: m.resolved ? m.symbols.filter((s) => !s.typeOnly).length : 0, byCall: false };
    if (m.resolved) repo.set(dir(m.resolved), [...(repo.get(dir(m.resolved)) ?? []), item]);
    else if (m.external) packages.push(item);
  }
  const dependsOn: DepGroup[] = [...repo.entries()]
    .sort((a, b) => Number(b[0] === here) - Number(a[0] === here) || b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([folder, items]) => ({ folder, kind: "repo" as const, items }));
  if (packages.length) dependsOn.push({ folder: "", kind: "package", items: packages });

  return {
    ...view,
    functions,
    links,
    purpose: view.purpose ?? purposeOf(lines),
    usedBy: { files: code.length, testFiles: tests.length, symbols: [...symbols, ...unused], more: 0, whole: null },
    dependsOn,
  };
}
