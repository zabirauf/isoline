// The top of the panel beside a file: its name, what it is for in its authors' words or a
// model's, and the facts the index has about it.
import { useState } from "react";
import type { FileView } from "../ipc/bindings/FileView";
import type { FileAi } from "../lib/aiRuns";
import { fmtInt } from "../lib/format";
import { fileFacts } from "../lib/neighbourhood";
import { AiLine } from "../components/AiLine";
import { AiMark, RichText } from "../components/ui";

const LONG = 260;

export function FileAbout({ view, ai, onOpenAi, onSummarize, onReveal }: { view: FileView; ai: FileAi; onOpenAi(): void; onSummarize(): void; onReveal(line: number): void }) {
  const [more, setMore] = useState(false);
  const p = view.purpose;
  const facts = fileFacts(view);
  const written = view.overview;
  const long = Math.max(p?.text.length ?? 0, written?.text.length ?? 0) > LONG;
  const clamp = long && !more ? "clamp3" : undefined;
  return (
    <header className="side-top">
      <h2 className="mono">{view.name}</h2>
      {p && (
        <p className={clamp}>
          {p.text}{" "}
          <button type="button" className="link-quiet src" title="Where the file says so" onClick={() => onReveal(p.start)}>
            line {p.start}
          </button>
        </p>
      )}
      {written && (
        <p className={clamp}>
          <AiMark model={written.model} />
          <RichText text={written.text} />
        </p>
      )}
      {long && (
        <button type="button" className="link-quiet accentish" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Less" : "More"}
        </button>
      )}
      <AiLine ai={ai} onOpenAi={onOpenAi} onSummarize={onSummarize} />
      <p className="caption">
        {view.langLabel}, {fmtInt(view.lines)} lines. {facts.join(" ")}
      </p>
      {view.hasErrors && <p className="caption err">Parts of this file could not be parsed, so something can be missing here.</p>}
      {view.tier === "outline" && <p className="caption">Isoline lists what is declared in {view.langLabel}, but does not follow its calls.</p>}
      {view.tier === "text" && <p className="caption">Isoline does not read {view.langLabel}: you get the text and the files that use it.</p>}
    </header>
  );
}
