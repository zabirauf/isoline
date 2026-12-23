import { describe, expect, it } from "vitest";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import type { AiJob } from "./aiRuns";
import { aiState } from "./aiState";

const status = (over: Partial<AiStatus> = {}): AiStatus => ({ sidecar: "ready", signedIn: true, user: "u", models: [], enabledForRepo: true, mock: false, deviceCode: null, message: null, ...over });
const job = (over: Partial<AiJob> = {}): AiJob => ({ jobId: 1, scope: "file", path: "src/a.ts", done: 0, total: 0, costUsd: 0, finished: false, error: null, stored: 0, failed: 0, reason: null, ...over });
const cov = { files: 312, filesCovered: 2, functions: 900, functionsCovered: 45, modules: 37, modulesCovered: 0, architecture: false };

describe("the AI control", () => {
  it("tells off, not signed in and not available apart", () => {
    expect(aiState(null, null, null).mode).toBe("wait");
    expect(aiState(status({ signedIn: false, sidecar: "off" }), null, null).mode).toBe("signedOut");
    expect(aiState(status({ enabledForRepo: false }), null, cov)).toMatchObject({ mode: "off", label: "AI: off" });
    expect(aiState(status({ signedIn: false, sidecar: "failed", message: "It did not start." }), null, null)).toMatchObject({ mode: "broken", detail: "It did not start." });
  });
  it("says how much is covered when it is on, never only that it is on", () => {
    expect(aiState(status(), null, cov).label).toBe("AI: 2 of 312 files");
    expect(aiState(status(), job({ finished: true, stored: 9 }), cov).mode).toBe("on");
  });
  it("names what it is working on and how far it is", () => {
    const s = aiState(status(), job({ done: 12, total: 40 }), cov);
    expect(s.label).toBe("AI: writing 12 of 40");
    expect(s.detail).toContain("a.ts");
  });
  it("gives the reason of a failure, whole or in part", () => {
    expect(aiState(status(), job({ finished: true, error: "quota is used up" }), cov)).toEqual({ mode: "failed", label: "AI: failed", detail: "Nothing more was written about a.ts. Quota is used up." });
    const part = aiState(status(), job({ finished: true, stored: 5, failed: 2, reason: "No answer for run" }), cov);
    expect(part.mode).toBe("partly");
    expect(part.detail).toBe("5 descriptions written about a.ts, 2 not. No answer for run.");
  });
});
