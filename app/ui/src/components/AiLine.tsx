// About the open file: what AI is doing with it, or how to have it described. A file that is
// described needs no line: the text itself is there, with its mark.
import { reasonText, type FileAi } from "../lib/aiRuns";
import { fmtUsd, plural } from "../lib/format";

export function AiLine({ ai, onOpenAi, onSummarize }: { ai: FileAi; onOpenAi(): void; onSummarize(): void }) {
  const wait = (text: string) => (
    <p className="ai-line" role="status">
      <span className="spinner" aria-hidden="true" /> {text}
    </p>
  );
  switch (ai.kind) {
    case "none":
      return null;
    case "off":
      return (
        <p className="ai-line">
          <button type="button" className="link-quiet" onClick={onOpenAi}>
            Have AI describe this file…
          </button>
        </p>
      );
    case "checking":
      return wait("Checking what AI can add here…");
    case "running":
      return wait(`AI is describing this file${ai.job.total > 0 ? `, ${ai.job.done} of ${ai.job.total}` : ""}…`);
    case "waiting":
      return wait("AI describes this file after the run that is under way.");
    case "offer":
      return (
        <p className="ai-line">
          Not described yet.{" "}
          <button type="button" className="link-quiet accentish" onClick={onSummarize}>
            Have AI describe {plural(ai.est.symbols - ai.est.cached, "item")} for about {fmtUsd(ai.est.costUsd)}
          </button>
        </p>
      );
    case "failed":
      return (
        <p className="ai-line err" role="alert">
          AI could not describe this file. {reasonText(ai.error)}{" "}
          <button type="button" className="link-quiet accentish" onClick={onSummarize}>
            Try again
          </button>
        </p>
      );
  }
}
