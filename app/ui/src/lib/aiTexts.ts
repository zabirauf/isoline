// Text a model has already written, for the files a drawing names. It is asked for after the
// drawing is on screen and only for what is on it, so it never holds a drawing up. Reading it
// calls no model; files without any are remembered too, and not asked for again.
import { useEffect, useMemo, useState } from "react";
import type { AiFileTexts } from "../ipc/bindings/AiFileTexts";
import { api } from "../ipc/api";

export interface AiSays {
  text: string;
  model: string;
}

const known = new Map<string, AiFileTexts | null>();
const listeners = new Set<() => void>();
/** The engine reads this many files in one call. */
const BATCH = 80;
const KEEP = 4000;
let round = 0;

/** After something was written (one file), or for another repo or a new index (all of it). */
export function forgetAiTexts(path?: string) {
  if (path === undefined) known.clear();
  else known.delete(path);
  round++;
  listeners.forEach((f) => f());
}

async function load(paths: string[]) {
  const mine = round;
  for (let i = 0; i < paths.length; i += BATCH) {
    const part = paths.slice(i, i + BATCH);
    const got = new Map((await api.aiTexts(part)).map((t) => [t.path, t]));
    if (mine !== round) return;
    if (known.size > KEEP) known.clear();
    for (const p of part) known.set(p, got.get(p) ?? null);
    if (got.size) listeners.forEach((f) => f());
  }
}

export interface AiTexts {
  file(path: string): AiSays | null;
  fn(path: string, name: string): AiSays | null;
}

export function lookup(texts: ReadonlyMap<string, AiFileTexts | null>): AiTexts {
  return {
    file: (path) => texts.get(path)?.overview ?? null,
    fn: (path, name) => {
      const f = texts.get(path)?.functions.find((x) => x.name === name);
      return f ? { text: f.text, model: f.model } : null;
    },
  };
}

export function useAiTexts(paths: readonly string[]): AiTexts {
  const [tick, setTick] = useState(0);
  const key = paths.join("\n");
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  useEffect(() => {
    const want = [...new Set(key.split("\n"))].filter((p) => p && !known.has(p));
    if (!want.length) return;
    const t = setTimeout(() => void load(want).catch(() => {}), 60);
    return () => clearTimeout(t);
  }, [key, tick]);
  return useMemo(() => lookup(known), [tick, key]);
}
