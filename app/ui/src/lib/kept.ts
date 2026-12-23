// What a page wants to find again when the reader comes back to it. The page says how it looks
// now (`useKeep`); the app asks when the reader leaves, and hands the answer back in `kept` when
// they return.
import { useLayoutEffect, useRef } from "react";

export interface Slot {
  /** The visit: another number is another visit, also of the same place. */
  id: number;
  /** What was kept when this visit was left, or null on a first visit. */
  kept: unknown;
  keep(get: (() => unknown) | null): void;
}

export function useKeep<T>(slot: Slot, get: () => T) {
  const ref = useRef(get);
  ref.current = get;
  const { id, keep } = slot;
  useLayoutEffect(() => {
    keep(() => ref.current());
    return () => keep(null);
  }, [id, keep]);
}

/** Sets a scroll position until the content under it is tall enough to take it, for a short while. */
export function scrollBack(el: HTMLElement | null, top: number, left = 0) {
  if (!el || (!top && !left)) return;
  let n = 0;
  const go = () => {
    el.scrollTop = top;
    el.scrollLeft = left;
    if (++n < 30 && (Math.abs(el.scrollTop - top) > 1 || Math.abs(el.scrollLeft - left) > 1)) requestAnimationFrame(go);
  };
  go();
}
