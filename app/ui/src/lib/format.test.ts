import { describe, expect, it } from "vitest";
import { fitMiddle, middleEllipsis, plural, siblingEllipsis } from "./format";

describe("middle ellipsis", () => {
  it("keeps the distinguishing tail and the extension", () => {
    const names = ["native-hook-relay-server.ts", "native-hook-relay-client.ts", "native-hook-relay-types.ts"];
    const short = names.map((n) => middleEllipsis(n, 20));
    expect(new Set(short).size).toBe(3);
    for (const s of short) {
      expect(s.length).toBe(20);
      expect(s.endsWith(".ts")).toBe(true);
      expect(s.startsWith("native-")).toBe(true);
      expect(s).toContain("…");
    }
    expect(middleEllipsis("index.ts", 20)).toBe("index.ts");
  });

  it("keeps the part in which a name differs from its neighbours", () => {
    const names = ["agent-runner-execution.test.ts", "agent-runner-memory-persistence.test.ts", "agent-runner-payloads-persistence.test.ts", "agent-runner-usage-persistence.test.ts"];
    // Cut in the middle, three of the four read the same.
    expect(new Set(names.map((n) => middleEllipsis(n, 24))).size).toBeLessThan(4);
    const short = names.map((n, i) => siblingEllipsis(n, 24, [names[i - 1], names[i + 1]].filter(Boolean)));
    expect(new Set(short).size).toBe(4);
    for (const s of short) {
      expect(s.length).toBeLessThanOrEqual(24);
      expect(s.endsWith(".ts")).toBe(true);
    }
    expect(short[1]).toContain("memory");
    expect(short[2]).toContain("payload");
    // One family, one way of cutting.
    for (const s of short) expect(s.startsWith("agent…")).toBe(true);
  });
  it("gives spare room back to the words before the difference", () => {
    const names = ["agent-runner-memory.test-support.ts", "agent-runner-memory.test.ts", "agent-runner-memory.tools.test.ts", "agent-runner-payloads.test.ts"];
    const short = names.map((n, i) => siblingEllipsis(n, 24, [names[i - 1], names[i + 1]].filter(Boolean)));
    expect(short[1]).toBe("agent…memory.test.ts");
    expect(new Set(short).size).toBe(4);
  });
  it("cuts as before when the cut hides nothing that matters", () => {
    // Short enough, no neighbours, or the names part before the cut or in the kept tail.
    expect(siblingEllipsis("index.ts", 20, ["main.ts"])).toBe("index.ts");
    const long = "native-hook-relay-server.ts";
    expect(siblingEllipsis(long, 20, [])).toBe(middleEllipsis(long, 20));
    expect(siblingEllipsis(long, 20, ["zebra-crossing-light-controller.ts"])).toBe(middleEllipsis(long, 20));
    expect(siblingEllipsis(long, 20, ["native-hook-relay-client.ts"])).toBe(middleEllipsis(long, 20));
  });

  it("fits a measured width", () => {
    const m = (t: string) => t.length * 7;
    const s = fitMiddle("native-hook-relay-server.ts", 140, m);
    expect(m(s)).toBeLessThanOrEqual(140);
    expect(s.endsWith("server.ts")).toBe(true);
  });

  it("pluralizes", () => {
    expect(plural(1, "loop")).toBe("1 loop");
    expect(plural(2, "try block")).toBe("2 try blocks");
    expect(plural(3, "dependency", "dependencies")).toBe("3 dependencies");
  });
});
