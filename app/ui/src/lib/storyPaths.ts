// Call paths: how a place is written, what a search offers for one, and which steps of a long
// path are folded.
import type { CallPath } from "../ipc/bindings/CallPath";
import type { SearchHit } from "../ipc/bindings/SearchHit";
import { lastName, targetId } from "./storyTree";

export interface Place {
  /** `path` (file or folder) or `path#name`: what `find_paths` takes. */
  id: string;
  kind: "folder" | "file" | "symbol";
  name: string;
  path: string;
}

export function parsePlace(id: string): { path: string; name: string | null } {
  const i = id.indexOf("#");
  return i < 0 ? { path: id, name: null } : { path: id.slice(0, i), name: id.slice(i + 1) || null };
}

/** A place in words: the function's name, or the path. */
export function placeLabel(id: string): string {
  const { path, name } = parsePlace(id);
  return name ?? path;
}

/** Whether a folder matches a path as far as it was typed: `iso-cli/s` finds `crates/iso-cli/src`. */
function folderMatches(folder: string, typed: string): boolean {
  const at = `/${folder}`.indexOf(`/${typed}`);
  // What was typed last may be the start of a name: nothing but the rest of it may follow.
  return at >= 0 && !folder.slice(at + typed.length).includes("/");
}

/**
 * Search hits as places, with the folders on the way to them that match what was typed. A path
 * typed with a `/` is a wish for a folder or a file, so its folders come before the files in
 * them; a word is a wish for a function, so folders come last.
 */
export function placesFor(hits: SearchHit[], query: string, limit = 20): Place[] {
  const q = query.trim().toLowerCase().replace(/\/$/, "");
  const typedPath = q.includes("/") && !q.includes("#");
  const folders = new Map<string, Place>();
  for (const h of hits) {
    const parts = h.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      const low = path.toLowerCase();
      if (q && !folders.has(path) && (typedPath ? folderMatches(low, q) : parts[i - 1].toLowerCase().includes(q))) folders.set(path, { id: path, kind: "folder", name: parts[i - 1], path });
    }
  }
  const near = [...folders.values()].sort((a, b) => Number(b.path.toLowerCase() === q) - Number(a.path.toLowerCase() === q) || Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q) || a.path.length - b.path.length).slice(0, 4);
  const rest = hits.map((h): Place => (h.kind === "symbol" ? { id: `${h.path}#${h.name}`, kind: "symbol", name: h.name, path: h.path } : { id: h.path, kind: "file", name: h.name, path: h.path }));
  const seen = new Set<string>();
  const exact = near.filter((f) => f.name.toLowerCase() === q || f.path.toLowerCase() === q);
  // `path#name` typed in full means that one, also when the search has nearer names.
  const at = q.indexOf("#");
  if (at > 0 && at < q.length - 1) {
    const typed = query.trim();
    const i = typed.indexOf("#");
    exact.unshift(rest.find((p) => p.id.toLowerCase() === q) ?? { id: typed, kind: "symbol", name: typed.slice(i + 1), path: typed.slice(0, i) });
  }
  return (typedPath ? [...exact, ...near, ...rest] : [...exact, ...rest, ...near]).filter((p) => !seen.has(p.id) && seen.add(p.id)).slice(0, limit);
}

/** Steps of a long path that start folded: the ends say the most. `null` when it all fits. */
export function foldedMiddle(steps: number, keep = 7): [number, number] | null {
  return steps > keep ? [3, steps - 2] : null;
}

/** What tells a path from the others: its ends where they differ, and the functions between. */
export function pathWords(p: CallPath, all: CallPath[]): { word: string; names: string[] }[] {
  const end = (q: CallPath, i: number) => q.steps.at(i)!.target;
  const differ = (i: number) => new Set(all.map((q) => targetId(end(q, i)))).size > 1;
  const out: { word: string; names: string[] }[] = [];
  if (differ(0)) out.push({ word: "from", names: [lastName(end(p, 0).name)] });
  const mid = p.steps.slice(1, -1).map((s) => lastName(s.target.name));
  if (mid.length) out.push({ word: "via", names: mid.length > 3 ? [...mid.slice(0, 2), "…", mid[mid.length - 1]] : mid });
  if (differ(-1)) out.push({ word: "to", names: [lastName(end(p, -1).name)] });
  return out.length ? out : [{ word: "calls it directly", names: [] }];
}
