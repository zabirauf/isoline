// Small presentational pieces shared by every view, built from the design system's classes.
import type { ReactNode } from "react";
import { usePeek } from "./Peek";

export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string, string?][]; onChange: (v: T) => void }) {
  return (
    <div className="iso-seg" role="group" aria-label={label}>
      {options.map(([v, text, title]) => (
        <button key={v} type="button" aria-pressed={value === v} title={title} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** Marks text written by a model. Model text is a suggestion, so the marker says where it came from. */
export function AiMark({ model }: { model: string }) {
  const peek = usePeek();
  const bind = peek.bind(() => ({ kind: "text", title: "Written by a model", body: `${model} wrote this. It can be wrong; the code is the source of truth.` }));
  return (
    <span className="ai-mark" aria-label={`Written by a model, ${model}`} onPointerEnter={bind.onPointerEnter} onPointerLeave={bind.onPointerLeave}>
      AI
    </span>
  );
}

/** Plain text with `backticks` set in mono, as model overviews write identifiers. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return <>{parts.map((p, i) => (p.startsWith("`") && p.endsWith("`") && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : p))}</>;
}

export function ModuleDot({ color, title }: { color: string | null; title?: string }) {
  if (!color) return <span className="mdot mdot-none" aria-hidden="true" />;
  return <span className="mdot" style={{ ["--mc" as string]: color }} title={title} aria-hidden={title ? undefined : true} />;
}

/** A repo path that wraps only after a "/" (never mid-name), with the full path on hover. */
export function FilePath({ path }: { path: string }) {
  const parts = path.split("/");
  return (
    <span className="fpath" title={path}>
      {parts.map((p, i) => (
        <span key={i} className="seg">
          {p}
          {i < parts.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </span>
      ))}
    </span>
  );
}

export function Note({ kind, children }: { kind: "info" | "warn"; children: ReactNode }) {
  return (
    <li className={`iso-note${kind === "warn" ? " iso-note-warn" : ""}`}>
      <span className="iso-note-ic" aria-hidden="true">
        {kind === "warn" ? "!" : "i"}
      </span>
      <span>{children}</span>
    </li>
  );
}
