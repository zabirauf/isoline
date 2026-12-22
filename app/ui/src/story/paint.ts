// Colors for the drawings. On screen they are the design system's variables, so a theme change
// needs no redraw; an exported SVG gets the values themselves, because it leaves the app.
import type { Tone } from "../lib/storySeq";
import type { Match } from "../lib/storyTree";

const NAMES = ["bg", "surface", "ink", "muted", "line", "grid", "accent", "accent-soft", "ext", "ext-soft", "method", "method-soft", "cond", "cond-soft", "loop", "loop-soft", "try", "try-soft", "warn", "warn-soft"] as const;
export type Paint = Record<(typeof NAMES)[number], string>;

export const SCREEN: Paint = Object.fromEntries(NAMES.map((n) => [n, `var(--${n})`])) as Paint;

export function resolvedPaint(): Paint {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(NAMES.map((n) => [n, cs.getPropertyValue(`--${n}`).trim() || "#000"])) as Paint;
}

export const toneOf = (p: Paint, t: Tone): { line: string; soft: string } =>
  t === "cond" ? { line: p.cond, soft: p["cond-soft"] } : t === "loop" ? { line: p.loop, soft: p["loop-soft"] } : t === "warn" ? { line: p.warn, soft: p["warn-soft"] } : t === "method" ? { line: p.method, soft: p["method-soft"] } : { line: p.try, soft: p["try-soft"] };

export const MONO_FONT = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
export const BODY_FONT = '"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
export const DISPLAY_FONT = '"IBM Plex Sans Condensed", "Arial Narrow", system-ui, sans-serif';

/** Width of mono text: IBM Plex Mono is 0.6 em wide. */
export const monoW = (s: string, px: number) => s.length * px * 0.6;
/** Characters of body text that fit; a little pessimistic, since letters differ. */
export const bodyFit = (px: number, size: number) => Math.floor(px / (size * 0.53));

/** Lines by how sure the target is: solid when the call was followed to its function, dashed when
 *  it goes through an interface or a trait. A call with no known target is dotted (`LOST_DASH`). */
export const DASH: Record<Match, string | undefined> = { exact: undefined, import: undefined, name: "6 3" };
export const LOST_DASH = "1.5 3";
