// Pull requests as the reader looks for them. The open ones are read from GitHub once a minute at
// most and matched here, so what is typed in the main search stays on this computer; only the
// finder in Changes sends its words to GitHub, and the main search a number or a link.
import type { PullRequest } from "../ipc/bindings/PullRequest";
import type { PullRequests } from "../ipc/bindings/PullRequests";
import { api } from "../ipc/api";

/** What a place needs to know of a pull request: the rest is read with its changes. */
export interface PrRef {
  number: number;
  title: string;
}

/** `#12`, `12` or a link to a pull request. */
export const namesPr = (q: string) => /^#?\d+$/.test(q) || /\/pull\/\d+/.test(q);

/** The pull requests with every word in their number, title, author or branch. */
export function matchPrs(items: PullRequest[], query: string): PullRequest[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (query.trim().length < 2) return [];
  return items.filter((p) => {
    const text = `#${p.number} ${p.title} ${p.author} ${p.headRef}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const FRESH_MS = 60_000;
let kept: { root: string; at: number; list: Promise<PullRequests> } | null = null;

export function openPrs(root: string): Promise<PullRequests> {
  if (kept?.root !== root || Date.now() - kept.at > FRESH_MS) {
    const list = api.gitPrs("", "open");
    kept = { root, at: Date.now(), list };
    // One that failed is asked for again the next time.
    list.then(
      (l) => !l.available && kept?.list === list && (kept = null),
      () => kept?.list === list && (kept = null),
    );
  }
  return kept.list;
}
