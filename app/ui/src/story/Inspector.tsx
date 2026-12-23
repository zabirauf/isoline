// Beside the drawing: what is selected, in words, what can be done with it, and its source line.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CodeView } from "../editor/CodeView";
import type { CodeContext } from "../editor/EditorHost";
import { Seg, FilePath } from "../components/ui";
import type { AiSays } from "../lib/aiTexts";
import { Says } from "./PathPage";
import { plural } from "../lib/format";
import { describePart, packageOf, storeOf } from "../lib/storyParts";
import { REACH_WORD } from "../lib/storyMermaid";
import { typesIn } from "../lib/storyGraph";
import { callSite, callText, firstSentence, givesBack, lastName, paramName, realParams, type SCall, matchOf } from "../lib/storyTree";

export type Subject =
  | { t: "call"; call: SCall; /** Folded together with it. */ calls: SCall[]; rowId: string; openable: boolean; open: boolean }
  | { t: "block"; rowId: string; op: string; text: string; path: string; line: number; calls: SCall[]; open: boolean }
  | { t: "exit"; text: string; path: string; line: number }
  | { t: "part"; id: string; calls: SCall[]; index: number; count: number; folded: boolean; hidden: boolean; canMove: boolean; canHide: boolean; canFold: boolean }
  | { t: "link"; from: string; to: string; calls: SCall[] };

export interface InspectorProps {
  subject: Subject;
  /** What a model wrote about the selected function, when its authors wrote nothing. */
  says: AiSays | null;
  name: (id: string) => string;
  renamed: Record<string, string>;
  notes: Record<string, string>;
  hidden: ReadonlySet<string>;
  type: string | null;
  onType(type: string | null): void;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenFlow(path: string, unit: string): void;
  onToggle(rowId: string, open: boolean): void;
  onHide(key: string, hide: boolean): void;
  onHidePart(id: string, hide: boolean): void;
  onFoldPart(id: string, fold: boolean): void;
  onMovePart(id: string, by: 1 | -1): void;
  onName(id: string, name: string): void;
  onNote(key: string, text: string): void;
  onSelectCall(c: SCall): void;
}

const NO_NAMES: Omit<CodeContext, "path"> = { cards: new Map(), syms: new Map(), types: new Map() };

export function Inspector(p: InspectorProps) {
  const s = p.subject;
  const [side, setSide] = useState<"site" | "def">("site");
  const [pick, setPick] = useState(0);
  const listed = s.t === "part" || s.t === "link" || (s.t === "call" && s.calls.length > 1) || s.t === "block";
  const id = s.t === "call" ? s.rowId : s.t === "part" ? s.id : s.t === "link" ? `${s.from} ${s.to}` : s.t === "block" ? s.rowId : `${s.path} ${s.line}`;
  useEffect(() => setPick(0), [id]);
  const calls = s.t === "exit" ? [] : s.calls;
  const call = s.t === "exit" || (s.t === "block" && pick === 0) ? null : (calls[Math.min(pick, calls.length - 1)] ?? null);
  const isRoot = !!call && !call.parent;
  const target = call?.target ?? null;
  const site = call ? callSite(call) : null;
  const showDef = isRoot || (side === "def" && !!target);
  const want = s.t === "exit" || (s.t === "block" && !call) ? { path: s.path, line: s.line } : showDef && target ? { path: target.path, line: target.start } : site ? { path: site.path, line: site.line } : null;
  const code = useSettled(want ? `${want.path}\u0000${want.line}` : null);
  const [path, line] = code ? code.split("\u0000") : [null, "0"];
  const context = useMemo<CodeContext>(() => ({ path: path ?? "", ...NO_NAMES }), [path]);

  return (
    <aside className="st-side" aria-label="Selection">
      <div className="st-info">
        {s.t === "part" ? <PartInfo {...p} s={s} /> : s.t === "link" ? <LinkInfo {...p} s={s} /> : s.t === "exit" ? <h2 className="st-name">{s.text}</h2> : s.t === "block" ? <BlockInfo {...p} s={s} /> : <CallInfo {...p} s={s} call={call!} />}
        {listed && calls.length > 0 && <CallList calls={calls} pick={s.t === "block" ? pick - 1 : pick} onPick={(i) => setPick(s.t === "block" ? i + 1 : i)} onOpen={p.onSelectCall} />}
      </div>
      {path && (
        <div className="st-code">
          <div className="st-code-h">
            {target && !isRoot && call ? (
              <Seg
                label="Code to show"
                value={side}
                onChange={setSide}
                options={[
                  ["site", "The call"],
                  ["def", "The function"],
                ]}
              />
            ) : null}
            <button type="button" className="filelink" onClick={() => p.onOpenFile(path, { line: Number(line) })} title={`Open ${path} at line ${line}`}>
              <FilePath path={`${path}:${line}`} />
            </button>
          </div>
          <CodeView path={path} fit={false} context={context} stepLine={Number(line)} ariaLabel={`Code of ${path}`} />
        </div>
      )}
    </aside>
  );
}

/** The value once it has stopped changing: the editor is not rebuilt for every step of a held key. */
function useSettled(v: string | null): string | null {
  const [now, setNow] = useState(v);
  useEffect(() => {
    if (v === now) return;
    const t = setTimeout(() => setNow(v), 70);
    return () => clearTimeout(t);
  }, [v, now]);
  return now;
}

function CallInfo(p: InspectorProps & { s: Extract<Subject, { t: "call" }>; call: SCall }) {
  const { s, call } = p;
  const t = call.target;
  const root = !call.parent;
  const many = s.calls.length > 1;
  const hidden = p.hidden.has(call.key);
  const doc = firstSentence(t?.doc);
  return (
    <>
      <div className="caption">{root ? "Starts here" : t ? (matchOf(call) === "name" ? "Likely call" : "Call") : call.item.resolution === "external" ? "Call to a package" : "Unknown call"}</div>
      <h2 className="st-name">{t ? t.name : callText(call)}</h2>
      {doc ? <p className="st-doc">{doc}</p> : <Says says={p.says} />}
      {t && <Data t={t} type={p.type} onType={p.onType} />}
      {!t && call.item.resolution === "external" && <p className="st-doc">{packageWords(call)}</p>}
      {!t && call.item.resolution === "unknown" && (
        <p className="st-doc">
          The index does not know which function this is.{call.item.external && (
            <>
              {" "}
              It is called on <code>{call.item.external}</code>.
            </>
          )}
        </p>
      )}
      {t && matchOf(call) === "name" && <p className="st-doc muted">Called through an interface or a trait, so the code that runs can be any of its implementations.</p>}
      {t && call.item.via === "command" && <p className="st-doc muted">Sent by name as a command to another process, not called directly. This is the one handler with that name.</p>}
      <div className="row-btns">
        {t && (
          <button type="button" className="iso-btn" onClick={() => p.onOpenFile(t.path, { line: t.start, symbol: t.name })}>
            Open the file
          </button>
        )}
        {t && !root && (
          <button type="button" className="iso-btn" onClick={() => p.onOpenFlow(t.path, t.name)}>
            Start from here
          </button>
        )}
        {s.openable && !root && (
          <button type="button" className="iso-btn" onClick={() => p.onToggle(s.rowId, !s.open)}>
            {s.open ? "Fold" : many ? "Show each call" : "Open here"}
          </button>
        )}
        {!root && (
          <button type="button" className="iso-btn" onClick={() => p.onHide(call.key, !hidden)}>
            {hidden ? "Show again" : "Hide"}
          </button>
        )}
      </div>
      <NoteBox key={call.key} value={p.notes[call.key] ?? ""} onSave={(x) => p.onNote(call.key, x)} />
    </>
  );
}

function Data({ t, type, onType }: { t: NonNullable<SCall["target"]>; type: string | null; onType(x: string | null): void }) {
  const params = realParams(t.params);
  const back = givesBack(t);
  const own = typesIn([...params.map((x) => x.typeText), back]);
  if (!params.length && !back) return null;
  return (
    <dl className="st-data">
      {params.length > 0 && (
        <>
          <dt>Takes</dt>
          <dd>
            {params.map((x) => (
              <div key={x.name}>
                <code>
                  {paramName(x)}
                  {x.optional ? "?" : ""}
                  {x.typeText && <span className="muted">: {x.typeText}</span>}
                </code>
              </div>
            ))}
          </dd>
        </>
      )}
      {back && (
        <>
          <dt>Gives back</dt>
          <dd>
            <code>{back}</code>
          </dd>
        </>
      )}
      {own.length > 0 && (
        <>
          <dt>Follow</dt>
          <dd className="st-types">
            {own.slice(0, 6).map((n) => (
              <button key={n} type="button" className="iso-chip" aria-pressed={type === n} title={`Highlight every call that passes or returns ${n}`} onClick={() => onType(type === n ? null : n)}>
                {n}
              </button>
            ))}
          </dd>
        </>
      )}
    </dl>
  );
}

function packageWords(c: SCall): ReactNode {
  const pkg = packageOf(c);
  const store = storeOf(pkg);
  return (
    <>
      From <code>{pkg || "a package"}</code>
      {store ? `, which reaches ${REACH_WORD[store]}` : ""}. Its own calls are not in the index.
    </>
  );
}

function PartInfo(p: InspectorProps & { s: Extract<Subject, { t: "part" }> }) {
  const { s } = p;
  const d = describePart(s.id);
  const fns = new Set(s.calls.filter((c) => c.target).map((c) => c.target!.name)).size;
  const single = s.id.startsWith("fn:") ? s.calls.find((c) => c.target)?.target : null;
  return (
    <>
      <div className="caption">{d.kind === "package" ? "Package" : s.id.startsWith("fo:") ? "Folder" : s.id.startsWith("fi:") ? "File" : s.id.startsWith("cl:") ? "Type" : "Function"}</div>
      <h2 className="st-name">{p.name(s.id)}</h2>
      {d.path !== null && <div className="caption">{d.path || "the top folder"}</div>}
      <p className="st-doc">
        {plural(s.calls.length, "call")} here{fns > 1 ? `, to ${plural(fns, "function")}` : ""}.{d.store ? ` Reaches ${REACH_WORD[d.store]}.` : ""}
      </p>
      <NameBox key={s.id} value={p.renamed[s.id] ?? ""} placeholder={d.name} onSave={(n) => p.onName(s.id, n)} />
      <div className="row-btns">
        {s.id.startsWith("fi:") && (
          <button type="button" className="iso-btn" onClick={() => p.onOpenFile(d.path!)}>
            Open file
          </button>
        )}
        {single && (
          <button type="button" className="iso-btn" onClick={() => p.onOpenFlow(single.path, single.name)}>
            Start from here
          </button>
        )}
        {s.canFold && (
          <button type="button" className="iso-btn" aria-pressed={s.folded} title="Show the calls into it, and nothing of what it does itself" onClick={() => p.onFoldPart(s.id, !s.folded)}>
            Fold
          </button>
        )}
        {s.canHide && (
          <button type="button" className="iso-btn" onClick={() => p.onHidePart(s.id, !s.hidden)}>
            {s.hidden ? "Show again" : "Hide"}
          </button>
        )}
        {s.canMove && (
          <>
            <button type="button" className="iso-btn" disabled={s.index <= 0} onClick={() => p.onMovePart(s.id, -1)}>
              Move left
            </button>
            <button type="button" className="iso-btn" disabled={s.index >= s.count - 1} onClick={() => p.onMovePart(s.id, 1)}>
              Move right
            </button>
          </>
        )}
      </div>
    </>
  );
}

function LinkInfo(p: InspectorProps & { s: Extract<Subject, { t: "link" }> }) {
  const { s } = p;
  const likely = s.calls.filter((c) => matchOf(c) === "name").length;
  return (
    <>
      <div className="caption">Link</div>
      <h2 className="st-name">
        {p.name(s.from)} <span className="muted">calls</span> {p.name(s.to)}
      </h2>
      <p className="st-doc">
        {plural(s.calls.length, "call")}, in the order they can happen.{likely ? ` ${likely} through an interface or a trait.` : ""}
      </p>
    </>
  );
}

function BlockInfo(p: InspectorProps & { s: Extract<Subject, { t: "block" }> }) {
  const { s } = p;
  return (
    <>
      <div className="caption">{BLOCK_WORD[s.op] ?? "Block"}</div>
      <h2 className="st-name">{s.text || s.op}</h2>
      <div className="row-btns">
        <button type="button" className="iso-btn" onClick={() => p.onToggle(s.rowId, !s.open)}>
          {s.open ? "Fold" : "Open here"}
        </button>
      </div>
    </>
  );
}
const BLOCK_WORD: Record<string, string> = { alt: "One of these happens", opt: "Only happens if", loop: "Repeats for", try: "May fail", catch: "When it fails", finally: "Always runs at the end", callback: "Passed in and run by the callee", later: "Runs later", with: "Inside a context" };

function CallList({ calls, pick, onPick, onOpen }: { calls: SCall[]; pick: number; onPick(i: number): void; onOpen(c: SCall): void }) {
  const [all, setAll] = useState(false);
  const shown = all ? calls : calls.slice(0, 40);
  return (
    <ul className="st-calls">
      {shown.map((c, i) => (
        <li key={c.key} className={i === pick ? "on" : undefined}>
          <button type="button" onClick={() => onPick(i)} onDoubleClick={() => onOpen(c)} title="Show the line. Double-click to select this call.">
            <code>{callText(c)}</code>
            <span className="muted">
              {c.parent ? `in ${lastName(c.parent.target!.name)}` : "the start"} · <code>L{c.item.line}</code>
            </span>
          </button>
        </li>
      ))}
      {calls.length > shown.length && (
        <li>
          <button type="button" className="link" onClick={() => setAll(true)}>
            Show {calls.length - shown.length} more
          </button>
        </li>
      )}
    </ul>
  );
}

function NoteBox({ value, onSave }: { value: string; onSave(x: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => text.trim() !== value && onSave(text);
  return <input className="st-input" value={text} maxLength={140} placeholder="Add a note to this call" aria-label="Note on this call" onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />;
}
function NameBox({ value, placeholder, onSave }: { value: string; placeholder: string; onSave(x: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => text.trim() !== value && onSave(text);
  return (
    <label className="st-field">
      <span className="caption">Name in this diagram</span>
      <input className="st-input" value={text} maxLength={60} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />
    </label>
  );
}
