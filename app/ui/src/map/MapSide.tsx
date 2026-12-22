// The panel beside the map. One place, three states: where to start, the selected part, or the
// lines behind one link.
import { useEffect, useMemo, useState } from "react";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { LinkEvidence } from "../ipc/bindings/LinkEvidence";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeRest } from "../ipc/bindings/ScopeRest";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { api } from "../ipc/api";
import { FilePath } from "../components/ui";
import { basename, fmtInt, plural, pluralNoun } from "../lib/format";
import { docSource, fmtCompact, kindNoun, linkKind, linkWeight, looksLikeFile, relationsOf, relativeTo, startLists, startText } from "../lib/scopeMap";
import type { LinkRef } from "./ScopeMap";

type OpenFile = (path: string, opts?: { line?: number | null; symbol?: string | null }) => void;

const START_SHORT = 6;
const LINK_SHORT = 7;
const FILES_SHORT = 12;
const MEMBERS_SHORT = 12;

type OpenStory = (path: string, unit: string) => void;

function StartList({ list, onOpenStory, onOpenFile }: { list: EntryPoint[]; onOpenStory: OpenStory; onOpenFile: OpenFile }) {
  return (
    <ul className="starts">
      {list.map((e) => {
        const kind = startText(e);
        return (
          <li key={e.symbol}>
            <button type="button" className="start-main" onClick={() => onOpenStory(e.path, e.unit)}>
              <code>{e.unit}</code>
              <span className="why">{e.doc ?? `${kind}.`}</span>
            </button>
            <div className="caption start-meta">
              {[e.doc ? kind : null, e.reach > 1 ? `reaches ${plural(e.reach, "folder")}` : null].filter(Boolean).map((x) => (
                <span key={x}>{x}</span>
              ))}
              <button type="button" className="filelink" title={`Open ${e.path}`} onClick={() => onOpenFile(e.path, { line: e.line, symbol: e.unit })}>
                {basename(e.path)}:{e.line}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Where to start reading. Two lists that are never mixed: places where something starts (a
 * program, a command, a handler), and, where a folder has few of those, the functions that code
 * outside it calls most. The second is a way in, not a start, and its heading says so.
 */
export function StartHere({ entries, failed, busy, here, onOpenStory, onOpenFile }: { entries: EntryPoint[] | null; failed: boolean; busy: boolean; here: string | null; onOpenStory: OpenStory; onOpenFile: OpenFile }) {
  const [all, setAll] = useState(false);
  const { starts, used } = useMemo(() => startLists(entries ?? []), [entries]);
  const shown = all ? starts : starts.slice(0, START_SHORT);
  const where = here ? "this folder" : "this repo";
  return (
    <section className="mside-sec" aria-labelledby="start-h">
      <h2 id="start-h">Start here</h2>
      {!entries ? (
        <div className="sk-lines" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : starts.length === 0 ? (
        <p className="caption">{failed ? "Could not look for entry points here." : busy ? "Entry points appear when indexing ends." : `No program, command or handler starts in ${where}.`}</p>
      ) : (
        <>
          <p className="caption">Follow what happens when one of these runs.</p>
          <StartList list={shown} onOpenStory={onOpenStory} onOpenFile={onOpenFile} />
          {starts.length > START_SHORT && (
            <button type="button" className="link-quiet" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${starts.length - START_SHORT} more`}
            </button>
          )}
        </>
      )}
      {used.length > 0 && (
        <>
          <h3 id="used-h">{here ? "Most used from outside this folder" : "Most used between the parts"}</h3>
          <p className="caption">Not places where something starts: public functions that {here ? "code outside this folder calls" : "the other parts call"} most.</p>
          <StartList list={used} onOpenStory={onOpenStory} onOpenFile={onOpenFile} />
        </>
      )}
    </section>
  );
}

/** "214 imports, 190 calls"; short: "1.5k imports, 2k calls". */
function linkText(l: ScopeLink, short = false): string {
  const say = (n: number, noun: string, many = pluralNoun(noun)) => (n === 0 ? null : `${short ? fmtCompact(n) : fmtInt(n)} ${n === 1 ? noun : many}`);
  return [say(l.imports, "import"), say(l.calls, "call"), ...l.other.map((k) => say(k.count, kindNoun(k.kind, 1), kindNoun(k.kind)))].filter(Boolean).join(", ");
}

/** What a link kind means, for the panel that shows its lines. */
function kindNote(kind: string): string {
  if (kind === "command") return "No call or import joins these two parts. One sends commands by name and the other handles them, in another process.";
  if (kind === "cross-language") return "These calls go from one language into another, so they cross a binding or a process and are not plain calls.";
  return `No call or import joins these two parts. They are linked in another way, which the index calls “${kind}”.`;
}

function LinkList({ title, links, end, other, none, onLink }: { title: string; links: ScopeLink[]; end: "to" | "from"; other(id: string): string; none: string; onLink(l: LinkRef): void }) {
  const [all, setAll] = useState(false);
  const shown = all ? links : links.slice(0, LINK_SHORT);
  return (
    <div className={`rels ${end === "to" ? "uses" : "used"}`}>
      <h3>
        {title} <span>{links.length || ""}</span>
      </h3>
      {links.length === 0 && <p className="caption">{none}</p>}
      <ul>
        {shown.map((l) => (
          <li key={l[end]}>
            <button type="button" onClick={() => onLink({ from: l.from, to: l.to })} title="Show the lines">
              <span className="n">{other(l[end])}</span>
              {l.upward && <span className="up" title="Goes back up, against the order of the map">goes up</span>}
              <span className="caption">{linkText(l, true)}</span>
            </button>
          </li>
        ))}
      </ul>
      {links.length > LINK_SHORT && (
        <button type="button" className="link-quiet" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${links.length - LINK_SHORT} more`}
        </button>
      )}
    </div>
  );
}

/** "On the way of 41 of the repo's 270 entry points". Nothing when no flow passes. */
function flowText(flows: number, all: number): string | null {
  if (!flows || !all) return null;
  return `${fmtInt(flows)} of the repo's ${plural(all, "entry point")} ${flows === 1 ? "runs" : "run"} code in here within five calls.`;
}

/** Links between a part and the parts of the folder that are only named. */
function Undrawn({ view, id, onSelect }: { view: ScopeView; id: string; onSelect(id: string): void }) {
  const names = useMemo(() => new Map(view.rest.map((r) => [r.id, r.name])), [view]);
  const strongest = (a: ScopeLink, b: ScopeLink) => linkWeight(b) - linkWeight(a);
  const out = view.restLinks.filter((l) => l.from === id && names.has(l.to)).sort(strongest);
  const into = view.restLinks.filter((l) => l.to === id && names.has(l.from)).sort(strongest);
  if (!out.length && !into.length) return null;
  const row = (label: string, list: ScopeLink[], end: "to" | "from") =>
    list.length > 0 && (
      <p className="undrawn">
        <span className="caption">{label}</span>
        {list.slice(0, 8).map((l) => (
          <button key={l[end]} type="button" className="iso-chip" title={`${l[end]}: ${linkText(l)}. Select it to draw it as a box.`} onClick={() => onSelect(l[end])}>
            {names.get(l[end])} <span>{fmtCompact(linkWeight(l))}</span>
          </button>
        ))}
        {list.length > 8 && <span className="caption">and {list.length - 8} more</span>}
      </p>
    );
  return (
    <div className="rels">
      <h3>Linked parts that are not drawn</h3>
      {row("Uses", out, "to")}
      {row("Used by", into, "from")}
    </div>
  );
}

export function PartPanel({ view, box, picking, pinned, onClose, onOpen, onOpenPath, onLink, onPicking, onOpenFile, onOpenStory, onSelect, onUnpin }: { view: ScopeView; box: ScopeBox; picking: boolean; pinned: boolean; onClose(): void; onOpen(b: ScopeBox): void; onOpenPath(path: string): void; onLink(l: LinkRef): void; onPicking(on: boolean): void; onOpenFile: OpenFile; onOpenStory(path: string, unit: string): void; onSelect(id: string): void; onUnpin(id: string): void }) {
  const rel = useMemo(() => relationsOf(box.id, view.links), [box, view]);
  const names = useMemo(() => new Map(view.boxes.map((b) => [b.id, b.name])), [view]);
  const other = (id: string) => names.get(id) ?? id;
  const file = box.kind === "file";
  const from = docSource(box.docFrom);
  const flows = flowText(box.flows, view.flows);
  return (
    <section className="mside-sec" aria-label={box.name}>
      <div className="part-h">
        <h2 className={file ? "mono" : ""}>{box.name}</h2>
        <button type="button" className="x" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </div>
      <p className="caption part-p">
        <FilePath path={box.id} />
      </p>
      {box.doc ? (
        <p>
          {box.doc}
          {from && box.docFrom && (
            <>
              {" "}
              <button type="button" className="link-quiet src" title={`Open ${box.docFrom}`} onClick={() => onOpenFile(box.docFrom!)}>
                From {from}
              </button>
            </>
          )}
        </p>
      ) : (
        !file && box.parts.length > 0 && <p className="caption">Its authors wrote no description. It holds {box.parts.join(", ")}.</p>
      )}
      <p className="caption">
        {file ? "" : `${plural(box.files, "file")} · `}
        {fmtInt(box.lines)} lines · {box.testFiles ? plural(box.testFiles, "test file") : "no tests found"}
      </p>
      {(box.starts || flows) && (
        <p className="caption">
          {box.starts && (file ? "A program starts in this file. " : "A program starts in here. ")}
          {flows}
        </p>
      )}
      <div className="row-btns">
        <button type="button" className="iso-btn primary" onClick={() => onOpen(box)}>
          {file ? "Open file" : box.children ? `Open · ${plural(box.children, "part")}` : "Open"}
        </button>
        {pinned && (
          <button type="button" className="iso-btn" onClick={() => onUnpin(box.id)} title="It is drawn because you asked for it">
            Take off the map
          </button>
        )}
        {box.kind !== "group" && view.boxes.length > 1 && (
          <button type="button" className="iso-btn" aria-pressed={picking} onClick={() => onPicking(!picking)}>
            {picking ? "Cancel" : "Find a path to…"}
          </button>
        )}
      </div>
      {picking && (
        <p className="pick-note" role="status">
          Click the part you want to reach from {box.name}.
        </p>
      )}
      {box.keySymbols.length > 0 && (
        <div className="keys">
          <h3>Most used from outside</h3>
          <ul>
            {box.keySymbols.map((s) => (
              <li key={s.path + s.name + s.line}>
                <button type="button" className="n" title={`${s.path}:${s.line}`} onClick={() => onOpenFile(s.path, { line: s.line, symbol: s.name })}>
                  {s.name}
                </button>
                {(s.kind === "function" || s.kind === "method") && (
                  <button type="button" className="link-quiet" onClick={() => onOpenStory(s.path, s.name)} aria-label={`See the story of ${s.name}`}>
                    Story
                  </button>
                )}
                <span className="caption" title={`Used in ${plural(s.usedBy, "place")} outside this part`}>
                  {fmtInt(s.usedBy)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {box.members.length > 0 && <Members members={box.members} onOpenPath={onOpenPath} onOpenFile={onOpenFile} />}
      {view.boxes.length > 1 && (
        <>
          <LinkList title="Uses" links={rel.uses} end="to" other={other} none="Nothing else in this folder." onLink={onLink} />
          <LinkList title="Used by" links={rel.usedBy} end="from" other={other} none="Nothing else in this folder." onLink={onLink} />
        </>
      )}
      <Undrawn view={view} id={box.id} onSelect={onSelect} />
    </section>
  );
}

/** A part that the map names but does not draw: what it is, and the way to get it drawn. */
export function RestPanel({ view, part, onClose, onOpen, onPin, onLink }: { view: ScopeView; part: ScopeRest; onClose(): void; onOpen(p: ScopeRest): void; onPin(id: string): void; onLink(l: LinkRef): void }) {
  const names = useMemo(() => new Map(view.boxes.map((b) => [b.id, b.name])), [view]);
  const other = (id: string) => names.get(id) ?? id;
  const uses = view.restLinks.filter((l) => l.from === part.id && names.has(l.to));
  const usedBy = view.restLinks.filter((l) => l.to === part.id && names.has(l.from));
  const file = part.kind === "file";
  const flows = flowText(part.flows, view.flows);
  return (
    <section className="mside-sec" aria-label={part.name}>
      <div className="part-h">
        <h2 className={file ? "mono" : ""}>{part.name}</h2>
        <button type="button" className="x" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </div>
      <p className="caption part-p">
        <FilePath path={part.id} />
      </p>
      <p className="caption">
        {file ? "" : `${plural(part.files, "file")} · `}
        {fmtInt(part.lines)} lines
      </p>
      <p className="caption">Not drawn: the boxes went to the parts that are larger, that more of the folder works with, or that more of what runs passes through. {flows}</p>
      <div className="row-btns">
        <button type="button" className="iso-btn primary" onClick={() => onPin(part.id)}>
          Draw it on the map
        </button>
        <button type="button" className="iso-btn" onClick={() => onOpen(part)}>
          {file ? "Open file" : "Open"}
        </button>
      </div>
      <LinkList title="Uses" links={uses} end="to" other={other} none="None of the parts drawn." onLink={onLink} />
      <LinkList title="Used by" links={usedBy} end="from" other={other} none="None of the parts drawn." onLink={onLink} />
    </section>
  );
}

function Members({ members, onOpenPath, onOpenFile }: { members: string[]; onOpenPath(path: string): void; onOpenFile: OpenFile }) {
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const hit = members.filter((m) => basename(m).toLowerCase().includes(q.trim().toLowerCase()));
  const shown = all ? hit : hit.slice(0, MEMBERS_SHORT);
  return (
    <div className="members">
      <h3>
        Inside <span>{fmtInt(members.length)}</span>
      </h3>
      {members.length > MEMBERS_SHORT && <input className="search" type="search" placeholder="Filter by name" aria-label="Filter the parts of this group" value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="chips">
        {shown.map((m) => (
          <button key={m} type="button" className="iso-chip" title={m} onClick={() => (looksLikeFile(m) ? onOpenFile(m) : onOpenPath(m))}>
            {basename(m)}
          </button>
        ))}
      </div>
      {hit.length === 0 && <p className="caption">Nothing matches “{q}”.</p>}
      {hit.length > MEMBERS_SHORT && (
        <button type="button" className="link-quiet" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${fmtInt(hit.length - MEMBERS_SHORT)} more`}
        </button>
      )}
    </div>
  );
}

/** One row for each line of code: the names imported on one line come as separate pieces. */
function byPlace(list: LinkEvidence[]): LinkEvidence[] {
  const m = new Map<string, LinkEvidence>();
  for (const e of list) {
    const k = `${e.fromPath}\n${e.line}\n${e.call}\n${e.kind ?? ""}`;
    const had = m.get(k);
    m.set(k, had ? { ...had, names: [...new Set([...had.names, ...e.names])] } : e);
  }
  return [...m.values()];
}

/** Lines of the first places, read once so that the panel shows code and not only names. */
function useLines(list: LinkEvidence[] | null): Map<string, string> {
  const [lines, setLines] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setLines(new Map());
    if (!list?.length) return;
    let alive = true;
    const want = list.slice(0, 40);
    void Promise.all(
      want.map((e) =>
        api
          .getSource(e.fromPath, e.line, e.line)
          .then((s) => [`${e.fromPath}:${e.line}`, s.text.trim()] as const)
          .catch(() => null),
      ),
    ).then((r) => alive && setLines(new Map(r.filter((x) => x !== null))));
    return () => {
      alive = false;
    };
  }, [list]);
  return lines;
}

export function EvidencePanel({ view, link, backTo, onBack, onLink, onOpenFile }: { view: ScopeView; link: LinkRef; backTo: string | null; onBack(): void; onLink(l: LinkRef): void; onOpenFile: OpenFile }) {
  const [raw, setList] = useState<LinkEvidence[] | null>(null);
  const list = useMemo(() => raw && byPlace(raw), [raw]);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let alive = true;
    setList(null);
    setError(null);
    setAll(false);
    api
      .getScopeLink(view.path, link.from, link.to)
      .then((e) => alive && setList(e))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [view, link.from, link.to]);
  const lines = useLines(list);
  const files = useMemo(() => {
    const m = new Map<string, LinkEvidence[]>();
    for (const e of list ?? []) m.set(e.fromPath, [...(m.get(e.fromPath) ?? []), e]);
    return [...m.entries()].map(([path, es]) => ({ path, es: es.sort((a, b) => a.line - b.line) }));
  }, [list]);
  const every = useMemo(() => [...view.links, ...view.restLinks], [view]);
  const l = every.find((x) => x.from === link.from && x.to === link.to);
  const reverse = every.find((x) => x.from === link.to && x.to === link.from);
  const name = (id: string) => view.boxes.find((b) => b.id === id)?.name ?? view.rest.find((r) => r.id === id)?.name ?? id;
  const kind = l ? linkKind(l) : null;
  const shown = all ? files : files.slice(0, FILES_SHORT);
  return (
    <section className="mside-sec evid" aria-label="What this link is made of">
      <button type="button" className="link-quiet" onClick={onBack}>
        ‹ {backTo ?? "Start here"}
      </button>
      <h2>
        {name(link.from)} <em>{kind ? "reaches" : "uses"}</em> {name(link.to)}
      </h2>
      {l && <p className="caption">{linkText(l)}</p>}
      {kind && <p className="kind-note">{kindNote(kind)}</p>}
      {l?.upward && (
        <p className="up-note">
          {reverse
            ? `This link goes back up: ${name(link.to)} also uses ${name(link.from)}, so neither can be read first on its own.`
            : "This link goes back up, against the order of the map. Links like it are why the folder does not read strictly from top to bottom."}
        </p>
      )}
      {reverse && (
        <button type="button" className="link-quiet accentish" onClick={() => onLink({ from: link.to, to: link.from })}>
          See the other way: {plural(linkWeight(reverse), "place")}
        </button>
      )}
      {error ? (
        <p className="err">Could not read the lines: {error}</p>
      ) : !list ? (
        <div className="sk-lines" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : list.length === 0 ? (
        <p className="caption">No lines recorded for this link.</p>
      ) : (
        <ul className="evid-files">
          {shown.map((f) => (
            <li key={f.path}>
              <button type="button" className="filelink" title={f.path} onClick={() => onOpenFile(f.path, { line: f.es[0].line })}>
                <FilePath path={relativeTo(f.path, link.from) === f.path ? basename(f.path) : relativeTo(f.path, link.from)} />
              </button>
              <ul>
                {f.es.map((e, i) => {
                  const code = lines.get(`${e.fromPath}:${e.line}`);
                  const clear = code && e.names.some((n) => code.includes(n.split(/[.:]+/).pop()!));
                  // A link of another kind names its target: the line alone may not.
                  const verb = e.kind ? `${kindNoun(e.kind, 1)}:` : e.call ? "calls" : "imports";
                  return (
                    <li key={i}>
                      <button type="button" className={`place${e.kind ? " kind" : ""}`} title={`${e.fromPath}:${e.line}\n${verb} ${e.names.join(", ")}${e.kind ? `\nHandled in ${e.toPath}` : ""}`} onClick={() => onOpenFile(e.fromPath, { line: e.line })}>
                        <span className="ln">{e.line}</span>
                        <code>{clear && !e.kind ? code : `${verb} ${e.names.join(", ") || basename(e.toPath)}`}</code>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {files.length > FILES_SHORT && (
        <button type="button" className="link-quiet" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${plural(files.length - FILES_SHORT, "more file", "more files")}`}
        </button>
      )}
      {l && raw && raw.length > 0 && raw.length < linkWeight(l) && <p className="caption">The first {fmtInt(raw.length)} of {fmtInt(linkWeight(l))} uses.</p>}
    </section>
  );
}

