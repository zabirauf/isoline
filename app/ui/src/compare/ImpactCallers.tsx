// The unchanged files that still call (or import) a symbol the change deleted or gave a new
// signature.
import { useState } from "react";
import { fmtInt, plural } from "../lib/format";

const CALLERS_SHOWN = 8;

/** The first callers inline; the rest (up to the 50 the backend lists) on request. */
export function ImpactCallers({ callers, total, byImport, onOpenFile }: { callers: { path: string; line: number | null }[]; total: number; byImport: boolean; onOpenFile(path: string, line?: number | null): void }) {
  const [all, setAll] = useState(false);
  const shown = all ? callers : callers.slice(0, CALLERS_SHOWN);
  const hidden = callers.length - shown.length;
  const unlisted = Math.max(0, total - callers.length);
  return (
    <div className="impact-callers">
      {/* Not in the index (the head side is checked out): the files that import it, not call edges. */}
      <span className="caption">{byImport ? (total === 1 ? "1 unchanged file imports it:" : `${fmtInt(total)} unchanged files import it:`) : total === 1 ? "1 unchanged file calls it:" : `${fmtInt(total)} unchanged files call it:`}</span>
      {shown.map((c) => (
        <button key={c.path + c.line} type="button" className="filelink" onClick={() => onOpenFile(c.path, c.line)}>
          {c.path}
          {c.line ? `:${c.line}` : ""}
        </button>
      ))}
      {hidden > 0 && (
        <button type="button" className="link-quiet" onClick={() => setAll(true)}>
          + {fmtInt(hidden + unlisted)} more
        </button>
      )}
      {hidden === 0 && unlisted > 0 && <span className="caption">and {plural(unlisted, "more file")}</span>}
    </div>
  );
}
