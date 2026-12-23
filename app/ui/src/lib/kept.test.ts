import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollBack } from "./kept";

/** An element whose content grows with every frame, like a page that is still loading. */
function growing(step: number) {
  let max = 0;
  let top = 0;
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
  const el = {
    scrollLeft: 0,
    get scrollTop() {
      return top;
    },
    set scrollTop(v: number) {
      top = Math.min(v, max);
    },
  } as unknown as HTMLElement;
  const run = () => {
    let n = 0;
    while (frames.length) {
      max += step;
      n++;
      frames.shift()!();
    }
    return n;
  };
  return { el, run };
}

describe("coming back to a scrolled page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits for the content to be tall enough", () => {
    const { el, run } = growing(100);
    scrollBack(el, 250);
    expect(el.scrollTop).toBe(0);
    expect(run()).toBe(3);
    expect(el.scrollTop).toBe(250);
  });

  it("gives up when the content stays short, and leaves the top alone", () => {
    const { el, run } = growing(0);
    scrollBack(el, 250);
    expect(run()).toBeLessThan(40);
    scrollBack(el, 0);
    expect(run()).toBe(0);
    scrollBack(null, 10);
  });
});
