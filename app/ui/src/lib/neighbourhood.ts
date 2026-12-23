// Words for the file's neighbourhood: plain sentences built from counts the backend sends.
import type { DepGroup } from "../ipc/bindings/DepGroup";
import type { FileUses } from "../ipc/bindings/FileUses";
import type { FileView } from "../ipc/bindings/FileView";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import { fmtInt, plural } from "./format";

/** "7 files · 1 test file", or "1 test file" when only tests use it. */
export function useCount(u: { files: number; testFiles: number }): string {
  return [u.files ? plural(u.files, "file") : "", u.testFiles ? plural(u.testFiles, "test file") : ""].filter(Boolean).join(" · ");
}

/**
 * Used symbols: those with at least one use, and the file itself when it is imported whole,
 * placed by how many files of code use each (a file loaded whole by code comes before a
 * function only tests call). Exports with no use found come after.
 */
export function splitUses(u: Pick<FileUses, "symbols" | "whole">): { used: SymbolUse[]; unused: SymbolUse[] } {
  const used = u.symbols.filter((s) => s.files + s.testFiles > 0);
  if (u.whole) {
    const w = u.whole;
    const at = used.findIndex((s) => s.files < w.files || (s.files === w.files && s.testFiles < w.testFiles));
    used.splice(at < 0 ? used.length : at, 0, w);
  }
  return { used, unused: u.symbols.filter((s) => s.files + s.testFiles === 0) };
}

/** How many used symbols start open: all of a short list, else the first. */
export function openAtStart(used: SymbolUse[]): Set<string> {
  return new Set((used.length <= 2 ? used : used.slice(0, 1)).map((s) => s.name));
}

/** The folders of one symbol's users on a line: "crates/iso-cli/src 2 · app/src-tauri/src 1 · tests 1". */
export function folderLine(use: SymbolUse): string {
  const code = use.groups.filter((g) => !g.test).map((g) => `${g.folder || "repo root"} ${fmtInt(g.files)}`);
  const more = use.moreGroups ? [`${plural(use.moreGroups, "more folder")} ${fmtInt(use.moreFiles)}`] : [];
  const tests = use.testFiles ? [`tests ${fmtInt(use.testFiles)}`] : [];
  return [...code, ...more, ...tests].join(" · ");
}

export interface DepCount {
  files: number;
  folders: number;
  packages: number;
  unresolved: number;
}

export function depCount(groups: DepGroup[]): DepCount {
  const repo = groups.filter((g) => g.kind === "repo");
  const of = (k: DepGroup["kind"]) => groups.filter((g) => g.kind === k).reduce((n, g) => n + g.items.length, 0);
  return { files: repo.reduce((n, g) => n + g.items.length, 0), folders: repo.length, packages: of("package"), unresolved: of("unresolved") };
}

/** "42 files in 9 folders · 1 package". */
export function depSummary(groups: DepGroup[]): string {
  const c = depCount(groups);
  return [
    c.files ? `${plural(c.files, "file")} in ${plural(c.folders, "folder")}` : "",
    c.packages ? plural(c.packages, "package") : "",
    c.unresolved ? `${fmtInt(c.unresolved)} not resolved` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

type FactsView = Pick<FileView, "functions" | "types" | "lines" | "usedBy" | "tier">;

/**
 * What the code itself shows about a file, as short sentences: its size, what other files use
 * most, and a function that is most of the file. Said whether or not the file has a comment.
 */
export function fileFacts(view: FactsView): string[] {
  const out: string[] = [];
  const fns = view.functions.filter((f) => !f.test);
  const parts = [fns.length ? plural(fns.length, "function") : "", view.types.length ? plural(view.types.length, "type") : ""].filter(Boolean);
  if (parts.length) out.push(`${parts.join(" and ")} in ${plural(view.lines, "line")}.`);
  const top = view.usedBy.symbols.filter((s) => s.files > 0).slice(0, 3);
  if (top.length) {
    const names = top.map((s) => `${s.name} (${plural(s.files, "file")})`);
    out.push(`Most used from other files: ${names.join(", ")}.`);
  }
  const big = fns.reduce<(typeof fns)[number] | null>((b, f) => (!b || f.end - f.start > b.end - b.start ? f : b), null);
  if (big && view.lines >= 100) {
    const n = big.end - big.start + 1;
    if (n * 2 >= view.lines) out.push(`${big.name} is ${fmtInt(n)} of those lines.`);
  }
  return out;
}
