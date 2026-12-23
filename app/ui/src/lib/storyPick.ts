// Which calls of a story are shown before the reader asks for more. The engine scores every call
// (`importance` in `crates/iso-engine/src/story.rs`); here each function keeps its highest few
// and the drawings fold the rest in place, with a count.
import { packageOf, storeOf } from "./storyParts";
import { directCalls, ROOT, type SCall, type StoryTree } from "./storyTree";

/** A call that scores this or more matters by itself. */
export const STRONG = 55;
/** Callees shown per function: for what the start calls, and for the functions inside it. */
export const SHOWN = { start: { min: 5, max: 9 }, inside: { min: 3, max: 6 } } as const;
/** A package that reaches files, the network, a database or another program is where data
 *  leaves the repo: worth as much as a call into another folder that goes on from there. */
const REACHES_OUT = 20;

/** The engine's score, with what only the drawing knows about packages. */
export function rankOf(c: SCall): number {
  const base = c.item.importance ?? 0;
  return !c.target && c.item.resolution === "external" && storeOf(packageOf(c)) ? base + REACHES_OUT : base;
}

/**
 * Keys of the calls that matter. A function with few calls shows them all. Of a longer one, the
 * callees that score `STRONG` or more are shown, never fewer than `min` and never more than
 * `max`, and each callee once: at its strongest call, the first one when several are as strong.
 */
export function mainCalls(tree: StoryTree): Set<string> {
  const main = new Set<string>();
  const visit = (owner: SCall) => {
    const calls = directCalls(owner.children);
    const { min, max } = owner.key === ROOT ? SHOWN.start : SHOWN.inside;
    if (calls.length <= max) for (const c of calls) main.add(c.key);
    else {
      const best = new Map<string, SCall>();
      for (const c of calls) {
        const b = best.get(c.ref);
        if (!b || rankOf(c) > rankOf(b)) best.set(c.ref, c);
      }
      // The sort keeps source order among equals.
      const ranked = [...best.values()].sort((a, b) => rankOf(b) - rankOf(a));
      const strong = ranked.filter((c) => rankOf(c) >= STRONG).length;
      for (const c of ranked.slice(0, Math.max(min, Math.min(max, strong)))) main.add(c.key);
    }
    // Smaller calls too: the reader can open one.
    for (const c of calls) if (c.children.length) visit(c);
  };
  visit(tree.root);
  return main;
}
