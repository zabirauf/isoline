// Small formatting helpers. Wording follows the design system: numbers with units, sentence case.

/** u64 fields arrive as numbers over Tauri IPC even though ts-rs types them as bigint. */
export function num(x: number | bigint | null | undefined): number {
  if (x === null || x === undefined) return 0;
  return typeof x === "bigint" ? Number(x) : x;
}

const IRREGULAR: Record<string, string> = { "try block": "try blocks", "local type": "local types" };

/** "1 loop", "2 loops". */
export function plural(n: number, noun: string, pluralForm?: string): string {
  return `${fmtInt(n)} ${n === 1 ? noun : (pluralForm ?? IRREGULAR[noun] ?? pluralNoun(noun))}`;
}

export function pluralNoun(noun: string): string {
  if (/(s|x|ch|sh)$/.test(noun)) return noun + "es";
  if (/[^aeiou]y$/.test(noun)) return noun.slice(0, -1) + "ies";
  return noun + "s";
}

// One formatter for every call: toLocaleString builds a new one each time, which showed up in
// profiles of the file tree (a count on every folder row).
const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export function fmtInt(n: number): string {
  return INT.format(Math.round(n));
}

/** Line range as the cards show it: "L357–423", or "L50" for one line. */
export function lineRange(start: number, end: number): string {
  return end > start ? `L${start}–${end}` : `L${start}`;
}

/** Drops leading "../" runs so module paths stay short in the map. */
export function shortPath(p: string): string {
  return p.replace(/^(\.\.\/)+/, "").replace(/^\.\//, "./");
}

export function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

export function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

export function fmtUsd(x: number): string {
  if (x === 0) return "$0";
  if (x < 0.01) return `$${x.toFixed(4)}`;
  return `$${x.toFixed(2)}`;
}

export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Shortens a name in the middle so its distinguishing tail survives:
 * "native-hook-relay-server.ts" -> "native-ho…y-server.ts". The extension and the last part are
 * kept whole when they fit.
 */
export function middleEllipsis(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return "…";
  const dot = s.lastIndexOf(".");
  const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : "";
  const tail = Math.max(ext.length, Math.ceil((max - 1) * 0.55));
  const head = max - 1 - tail;
  if (head < 1) return "…" + s.slice(s.length - (max - 1));
  return s.slice(0, head) + "…" + s.slice(s.length - tail);
}

/** Where the word at `i` starts: after "-", "_", "." or a space, or at a capital. A separator
    at `i` itself belongs to what came before. */
function wordStart(s: string, i: number): number {
  if (i < s.length - 1 && /[-_. ]/.test(s[i])) return i + 1;
  for (let k = Math.min(i, s.length - 1); k > 0; k--) {
    if (/[-_. ]/.test(s[k - 1]) || (/[A-Z]/.test(s[k]) && /[a-z0-9]/.test(s[k - 1]))) return k;
  }
  return 0;
}

/**
 * Shortens a name among its neighbours in a list. A cut in the middle hides exactly the part in
 * which files of one family differ ("agent-runn…tence.test.ts" for five of them). So the start
 * that a name shares with the names before and after it is cut instead, and the word where it
 * first differs is kept: "agent…memory-…ce.test.ts". `siblings`: the names next to it.
 */
export function siblingEllipsis(s: string, max: number, siblings: string[]): string {
  const plain = middleEllipsis(s, max);
  if (plain === s || max < 8) return plain;
  const shared = siblings.filter((o) => o !== s).map((o) => {
    let i = 0;
    while (i < s.length && i < o.length && s[i] === o[i]) i++;
    return i;
  });
  if (!shared.length) return plain;
  // In a run of names with one start, every name is cut the same way.
  let from = shared.length > 1 ? wordStart(s, Math.min(...shared)) : 0;
  if (from < 6) {
    // Two names alone: only when the plain cut would hide where they part.
    const most = Math.max(...shared);
    const cut = plain.indexOf("…");
    const tailFrom = s.length - (plain.length - cut - 1);
    if (most < cut || most >= tailFrom || most >= s.length) return plain;
    from = wordStart(s, most);
    if (from < 4) return plain;
  }
  const rest = s.slice(from);
  // A few letters of the shared start, so that the name still reads as one of its family.
  const few = max >= 22 ? 5 : 3;
  const head = Math.min(few, from, max - 1 - Math.min(rest.length, max - 1 - few));
  const room = max - 1 - head;
  if (rest.length > room) return s.slice(0, head) + "…" + middleEllipsis(rest, room);
  // Room to spare: the words before the difference come back, whole ones, nearest first.
  let start = Math.max(head, s.length - room);
  while (start < from && !/[-_. ]/.test(s[start - 1])) start++;
  // Little left to show (the names part at their last word): the plain cut says more.
  if (s.length - start < room / 2) return plain;
  return s.slice(0, head) + "…" + s.slice(start);
}

/** Longest middle-ellipsized form of `s` whose measured width fits `px`. */
export function fitMiddle(s: string, px: number, measure: (t: string) => number): string {
  if (measure(s) <= px) return s;
  let lo = 1;
  let hi = s.length - 1;
  let best = "…";
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = middleEllipsis(s, mid);
    if (measure(t) <= px) {
      best = t;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", "4 mo ago", "2 y ago" for a unix time in seconds. */
export function fmtAgo(unixSeconds: number, nowMs: number = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - unixSeconds));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 45) return `${Math.floor(s / 86400)} d ago`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))} mo ago`;
  return `${Math.floor(s / (86400 * 365))} y ago`;
}
