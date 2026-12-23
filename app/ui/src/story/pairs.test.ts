import { describe, expect, it } from "vitest";
import type { StoryItem } from "../ipc/bindings/StoryItem";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import { farthest } from "./pairs";

const at = (path: string, unit: string) => ({ path, unit }) as unknown as StoryTarget;
const call = (target: StoryTarget | null, ...children: StoryItem[]) => ({ t: "call", target, children }) as unknown as StoryItem;

describe("example pairs", () => {
  const root = at("app/main.rs", "main");

  it("take the deepest function in another folder", () => {
    const deep = at("lib/store.rs", "read");
    const items = [call(at("lib/a.rs", "a")), call(at("app/b.rs", "b"), call(null, call(deep), call(at("app/c.rs", "c"))))];
    expect(farthest(root, items)).toBe(deep);
  });

  it("are not made when nothing leaves the folder", () => {
    expect(farthest(root, [call(at("app/b.rs", "b")), call(null)])).toBeNull();
  });
});
