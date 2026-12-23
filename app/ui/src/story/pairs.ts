// Pairs of places that do reach each other, taken from what this repo's own starting points call.
import type { StoryItem } from "../ipc/bindings/StoryItem";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import { api } from "../ipc/api";
import { targetId } from "../lib/storyTree";

export interface Pair {
  from: string;
  to: string;
}

const PAIRS = 3;
const dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/** The function furthest down that lies in another folder. */
export function farthest(root: StoryTarget, items: StoryItem[]): StoryTarget | null {
  let best: { t: StoryTarget; depth: number } | null = null;
  const walk = (list: StoryItem[], depth: number) => {
    for (const it of list) {
      if (it.t === "exit") continue;
      const t = it.t === "call" ? it.target : null;
      if (t && dir(t.path) !== dir(root.path) && (!best || depth > best.depth)) best = { t, depth };
      walk(it.children, it.t === "call" ? depth + 1 : depth);
    }
  };
  walk(items, 1);
  return best ? (best as { t: StoryTarget }).t : null;
}

export async function startPairs(): Promise<Pair[]> {
  const out: Pair[] = [];
  const entries = await api.getEntryPoints("", 12).catch(() => []);
  for (const e of entries) {
    if (out.length >= PAIRS) break;
    const s = await api.getStory(e.path, e.unit, 3).catch(() => null);
    const to = s && farthest(s.root, s.items);
    if (to) out.push({ from: `${e.path}#${e.unit}`, to: targetId(to) });
  }
  return out;
}
