// One function card. What a reader asks first comes first: what it is, then who calls it
// (other files before this file, tests last, each with the line of the call), then its
// signature, then what it calls. The calls are the ones its story shows, so the card and the
// story agree; "See what happens when it runs" opens that story.
// A row in the list until it is opened; then the whole card.
import { memo } from "react";
import type { FnCard } from "../ipc/bindings/FnCard";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import type { UseRef } from "../ipc/bindings/UseRef";
import { outsideUses, type Rel, type SymInfo } from "../lib/cards";
import type { CardState, Target } from "../lib/focus";
import { basename, fmtInt, lineRange, plural } from "../lib/format";
import { Icon } from "../components/Icon";
import { genericsOf, inlineText, layoutSig } from "../lib/sig";
import { CodeView } from "../editor/CodeView";
import type { CodeContext } from "../editor/EditorHost";
import { AiMark, Note } from "../components/ui";
import { usePeek } from "../components/Peek";
import { Signature, type TypeLinkHandlers } from "./Signature";

/** Callers in other files named on the card. The rest are one click away, in the neighbourhood. */
const CALLERS_SHOWN = 3;

export interface FunctionCardProps {
  card: FnCard;
  path: string;
  state: CardState;
  hidden: boolean;
  /** The whole card, or one row of the list. */
  open: boolean;
  codeOpen: boolean;
  syms: Map<string, SymInfo>;
  codeContext: CodeContext;
  links: TypeLinkHandlers;
  /** Cards of this file it calls, and those that call it. */
  calls: Rel[];
  callers: Rel[];
  /** Who uses it from other files. */
  use: SymbolUse | undefined;
  importsOpen: boolean;
  allParams: boolean;
  onToggleCode(name: string): void;
  onToggleImports(name: string): void;
  onMoreParams(name: string): void;
  /** Header click: focus; ⌘-click opens the code and scrolls to it. */
  onHeader(name: string, cmd: boolean): void;
  /** Chip click: focus; ⌘-click goes to the definition. */
  onTarget(t: Target, cmd: boolean): void;
  /** A call between two cards: focus the other card and mark the calling line. */
  onCallLine(caller: string, line: number, other: string): void;
  /** Hovering a relation previews it in the drawing. */
  onPreview(name: string | null): void;
  onOpenFile(path: string, line?: number | null): void;
  onOpenFlow(path: string, unit: string): void;
  /** Show every use of this function in the neighbourhood. */
  onShowUses(name: string): void;
}

const isCmd = (e: React.MouseEvent | React.KeyboardEvent) => e.metaKey || e.ctrlKey;

/** A long identifier wraps between its words (runAgent|Harness|…), never mid-word. */
function CamelName({ name }: { name: string }) {
  const parts = name.split(/(?=[A-Z])|(?<=[._])/);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <wbr />}
          {p}
        </span>
      ))}
    </>
  );
}

/** First sentence of a doc comment, for the list row. */
function firstSentence(s: string): string {
  const m = s.match(/^(.+?[.!?])(\s|$)/);
  return m ? m[1] : s;
}

/** What the card's own story counts, beyond the calls to cards of this file. */
function elsewhere(card: FnCard): string[] {
  const s = card.story;
  if (!s) return [];
  return [
    s.elsewhere ? `${fmtInt(s.elsewhere)} in other files` : "",
    s.external ? `${plural(s.external, "call")} into packages` : "",
    s.unknown ? `${fmtInt(s.unknown)} to an unknown target` : "",
  ].filter(Boolean);
}

function FunctionCardImpl(p: FunctionCardProps) {
  const { card, state, open, syms } = p;
  const peek = usePeek();
  const s = card.summary;
  const nLines = card.end - card.start + 1;
  const warns = s?.notes.filter((n) => n.kind === "warn") ?? [];
  const infos = s?.notes.filter((n) => n.kind === "info") ?? [];
  const desc = s?.desc ?? card.doc;
  const out = outsideUses(p.use);
  const nCallers = out.files + out.testFiles + p.callers.length;
  const cls = [
    "iso-card",
    "card",
    open ? "open" : "row",
    card.exported ? "iso-card-exported" : "",
    state === "sel" ? "iso-card-sel" : state === "dep" ? "iso-card-dep" : state === "user" ? "iso-card-user" : "",
    state === "dim" ? "dim" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const callersTitle = [
    out.files ? `${plural(out.files, "other file")} ${out.files === 1 ? "uses" : "use"} it` : "",
    p.callers.length ? `${plural(p.callers.length, "function")} here ${p.callers.length === 1 ? "calls" : "call"} it` : "",
    out.testFiles ? plural(out.testFiles, "test file") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const header = (
    <div
      className="card-h iso-card-h"
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={(e) => p.onHeader(card.name, isCmd(e))}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          p.onHeader(card.name, isCmd(e));
        }
      }}
    >
      <span className={`tw${open ? " open" : ""}`}>
        <Icon name="forward" size={12} />
      </span>
      <code className="iso-fname">{!open ? card.name : <CamelName name={card.name} />}</code>
      {open && card.exported && <span className="iso-pill">exported</span>}
      {!open && (
        <span className="glance-desc">
          {s?.desc && s.ai && <AiMark model={s.model} />}
          {desc ? firstSentence(desc) : <code>{inlineText(layoutSig(card.sig, "read").params, layoutSig(card.sig, "read").returns)}</code>}</span>
      )}
      {!open && warns.length > 0 && (
        <span className="warn-count" {...peek.bind(() => ({ kind: "text", title: plural(warns.length, "possible bug"), body: warns.map((w, i) => <p key={i}>{w.text}</p>) }))}>
          <span className="iso-note-ic" aria-hidden="true">
            !
          </span>
          {warns.length}
          <span className="sr-only"> {plural(warns.length, "possible bug")}</span>
        </span>
      )}
      {!open && (
        <span className={`callers-count${out.files ? " from-outside" : ""}`} title={nCallers ? callersTitle : "No caller found in the repo"}>
          {nCallers ? `used ${fmtInt(out.files + p.callers.length)}×` : ""}
        </span>
      )}
      {open && <span className="iso-lines">{lineRange(card.start, card.end)}</span>}
    </div>
  );

  if (!open)
    return (
      <article className={cls} id={`card-${card.name}`} data-card={card.name} hidden={p.hidden}>
        {header}
      </article>
    );

  const chipX = (n: string, typeOnly: boolean) => {
    const info = syms.get(n);
    const target = p.links.idx.get(n) ?? null;
    return (
      <button
        key={(typeOnly ? "t:" : "") + n}
        type="button"
        className={`iso-chip iso-chip-ext${typeOnly ? " iso-chip-type" : ""}`}
        {...peek.bind(() => p.links.peekFor(n, target))}
        onClick={(e) => p.onTarget({ kind: "sym", id: n }, isCmd(e))}
      >
        {info?.label ?? n}
      </button>
    );
  };
  /** A caller in another file: the calling function and the line of the call. */
  const outsideRef = (r: UseRef, i: number) => (
    <button key={r.path + r.line + i} type="button" className="use-ref" title={`${r.by ? `${r.by}, ` : ""}${r.path}:${r.line}`} onClick={() => p.onOpenFile(r.path, r.line)}>
      {r.by ? <code>{r.by}</code> : <span className="use-how">{r.kind === "type" ? "type in" : "imported by"}</span>}
      <span className="use-at">
        {basename(r.path)}:{r.line}
      </span>
    </button>
  );
  const shown = out.code.slice(0, CALLERS_SHOWN);
  const moreOutside = out.files - shown.length;
  const nImports = card.uses.length + card.typeUses.length;
  const rest = elsewhere(card);

  return (
    <article className={cls} id={`card-${card.name}`} data-card={card.name} hidden={p.hidden}>
      {header}
      {desc && (
        <p className="iso-desc">
          {s?.desc && s.ai && <AiMark model={s.model} />}
          {desc}
        </p>
      )}
      <div className="card-actions">
        {card.unit && (
          <button type="button" className="iso-btn primary" onClick={() => p.onOpenFlow(p.path, card.unit!)} title="Its calls in order, followed across files">
            <Icon name="play" size={14} /> See what happens when it runs
          </button>
        )}
        <button type="button" className="iso-btn" aria-expanded={p.codeOpen} onClick={() => p.onToggleCode(card.name)}>
          {p.codeOpen ? "Hide code" : `Code, ${plural(nLines, "line")}`}
        </button>
      </div>
      <dl className="iso-deps card-rel">
        <dt>Used by</dt>
        <dd>
          {shown.map(outsideRef)}
          {moreOutside > 0 && (
            <button type="button" className="link-quiet" onClick={() => p.onShowUses(card.name)} title="Show them beside this">
              + {fmtInt(moreOutside)} more {moreOutside === 1 ? "file" : "files"}
            </button>
          )}
          {p.callers.map((c) => (
            <button
              key={c.name}
              type="button"
              className={c.test ? "iso-chip chip-test" : "iso-chip"}
              title={`${c.via ?? c.name}${c.test ? ", a test," : ""} calls it at line ${c.line}${c.count > 1 ? `, and ${c.count - 1} more ${c.count === 2 ? "time" : "times"}` : ""}. In this file.`}
              onPointerEnter={() => p.onPreview(c.name)}
              onPointerLeave={() => p.onPreview(null)}
              onClick={() => p.onCallLine(c.name, c.line, c.name)}
            >
              {c.name}
              <span className="chip-line">:{c.line}</span>
            </button>
          ))}
          {out.testFiles > 0 && (
            <button type="button" className="link-quiet" onClick={() => p.onShowUses(card.name)} title="Show them beside this">
              {out.files + p.callers.length > 0 ? "+ " : ""}
              {plural(out.testFiles, "test file")}
            </button>
          )}
          {nCallers === 0 && <span className="none">{card.exported ? "no caller found in the repo (it is exported)" : "no caller found in the repo"}</span>}
        </dd>
      </dl>
      <Signature
        sig={card.sig}
        detail={p.allParams ? "dig" : "read"}
        links={p.links}
        generics={genericsOf(card.signature, card.name)}
        allParams={p.allParams}
        onMoreParams={() => p.onMoreParams(card.name)}
      />
      {s && s.algo.length > 0 && (
        <ol className="iso-algo">
          {s.algo.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ol>
      )}
      {(warns.length > 0 || infos.length > 0) && (
        <ul className="notes">
          {[...warns, ...infos].map((n, i) => (
            <Note key={i} kind={n.kind}>
              {n.text}
            </Note>
          ))}
        </ul>
      )}
      <dl className="iso-deps card-rel">
        <dt>Calls</dt>
        <dd>
          {p.calls.map((c) => (
            <button
              key={c.name}
              type="button"
              className="iso-chip"
              title={`${c.via ? `${c.via} calls it` : "Called"} at line ${c.line}${c.count > 1 ? `, and ${c.count - 1} more ${c.count === 2 ? "time" : "times"}` : ""}. In this file.`}
              onPointerEnter={() => p.onPreview(c.name)}
              onPointerLeave={() => p.onPreview(null)}
              onClick={(e) => (isCmd(e) ? p.onTarget({ kind: "fn", id: c.name }, true) : p.onCallLine(card.name, c.line, c.name))}
            >
              {c.name}
            </button>
          ))}
          {!card.story && <span className="none">its calls are not followed</span>}
          {card.story && p.calls.length === 0 && <span className="none">{rest.length ? "nothing in this file" : "nothing in the repo"}</span>}
          {rest.length > 0 && (
            <span className="rel-rest" title={card.story?.hidden ? `${plural(card.story.hidden, "call")} to built-ins and standard types left out` : undefined}>
              {p.calls.length > 0 ? "+ " : ""}
              {rest.join(", ")}
            </span>
          )}
          {nImports > 0 && (
            <button type="button" className="link-quiet" aria-expanded={p.importsOpen} onClick={() => p.onToggleImports(card.name)}>
              {p.importsOpen ? "hide imports" : `${plural(nImports, "import")}`}
            </button>
          )}
        </dd>
        {nImports > 0 && p.importsOpen && (
          <>
            <dt>Imports</dt>
            <dd>{[...card.uses.map((n) => chipX(n, false)), ...card.typeUses.map((n) => chipX(n, true))]}</dd>
          </>
        )}
      </dl>
      {p.codeOpen && <CodeView path={p.path} start={card.start} end={card.end} fit context={p.codeContext} ariaLabel={`Code of ${card.name}, lines ${card.start} to ${card.end}`} />}
    </article>
  );
}

export const FunctionCard = memo(FunctionCardImpl);
