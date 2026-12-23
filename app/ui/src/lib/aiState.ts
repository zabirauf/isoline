// What the one AI control says. AI is always in exactly one of these states, and the reader can
// see which: off, not signed in, working on something, failed (and why), or on (and how much of
// the repo it covers).
import type { AiCoverage } from "../ipc/bindings/AiCoverage";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import { reasonText, SCOPE_TEXT, type AiJob } from "./aiRuns";
import { basename, fmtInt, fmtUsd, plural } from "./format";

export type AiMode = "wait" | "signedOut" | "signingIn" | "broken" | "off" | "working" | "failed" | "partly" | "on";

export interface AiState {
  mode: AiMode;
  /** On the button. */
  label: string;
  /** In the panel: what is going on, or what went wrong. */
  detail: string;
}

const subject = (j: AiJob) => (j.scope === "file" && j.path ? basename(j.path) : SCOPE_TEXT[j.scope]);

export function aiState(s: AiStatus | null, job: AiJob | null, cov: AiCoverage | null): AiState {
  if (!s) return { mode: "wait", label: "AI", detail: "Checking…" };
  // A run is told about first: it is what is happening, or what just went wrong.
  if (job && !job.finished) {
    const count = job.total > 0 ? ` ${fmtInt(job.done)} of ${fmtInt(job.total)}` : "";
    return { mode: "working", label: `AI: writing${count}`, detail: `Writing about ${subject(job)}.${count ? `${count} done,` : ""} ${fmtUsd(job.costUsd)} so far.` };
  }
  if (job?.error) return { mode: "failed", label: "AI: failed", detail: `Nothing more was written about ${subject(job)}. ${reasonText(job.error)}` };
  if (s.sidecar === "failed") return { mode: "broken", label: "AI: not available", detail: s.message ?? "The AI helper did not start." };
  if (!s.signedIn) {
    if (s.deviceCode || s.sidecar === "starting") return { mode: "signingIn", label: "AI: signing in", detail: s.message ?? "Waiting for GitHub." };
    return { mode: "signedOut", label: "AI: off", detail: s.message ?? "Not signed in. Nothing is sent anywhere." };
  }
  if (!s.enabledForRepo) return { mode: "off", label: "AI: off", detail: "Off for this repo. Nothing is sent. Text written earlier still shows." };
  if (job && job.failed > 0) return { mode: "partly", label: "AI: partly failed", detail: `${plural(job.stored, "description")} written about ${subject(job)}, ${fmtInt(job.failed)} not. ${job.reason ? reasonText(job.reason) : ""}`.trim() };
  return { mode: "on", label: cov ? `AI: ${fmtInt(cov.filesCovered)} of ${plural(cov.files, "file")}` : "AI: on", detail: "On for this repo." };
}

/** What is there, said plainly, for the panel. */
export function coverageLines(c: AiCoverage): { what: string; done: number; of: number; where: string }[] {
  return [
    { what: "Repo overview", done: c.architecture ? 1 : 0, of: 1, where: "Beside the map of the whole repo" },
    { what: "Folders", done: c.modulesCovered, of: c.modules, where: "On map boxes and in the panel beside them" },
    { what: "Files and functions", done: c.filesCovered, of: c.files, where: "On map boxes, file pages, flows and changes" },
  ];
}
