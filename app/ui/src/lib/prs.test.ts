import { describe, expect, it } from "vitest";
import type { PullRequest } from "../ipc/bindings/PullRequest";
import { matchPrs, namesPr } from "./prs";

const pr = (number: number, title: string, author = "mira", headRef = "topic"): PullRequest => ({ number, title, author, headRef, baseRef: "main", draft: false, state: "open", url: "", updated: 0, additions: 0, deletions: 0, changedFiles: 0 });

describe("finding pull requests", () => {
  it("knows a number and a link from words", () => {
    for (const q of ["12", "#12", "https://github.com/o/r/pull/12/files"]) expect(namesPr(q)).toBe(true);
    for (const q of ["fix 12", "v12", "#", "pull"]) expect(namesPr(q)).toBe(false);
  });
  it("matches every word, in the title, author or branch", () => {
    const all = [pr(1, "Retry harness failures", "dev", "fix/retry"), pr(2, "Config snapshot")];
    expect(matchPrs(all, "retry dev").map((p) => p.number)).toEqual([1]);
    expect(matchPrs(all, "MIRA").map((p) => p.number)).toEqual([2]);
    expect(matchPrs(all, "retry mira")).toEqual([]);
    expect(matchPrs(all, "r")).toEqual([]);
  });
});
