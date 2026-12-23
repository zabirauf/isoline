// The panel beside the map: the folder on screen and where to start in it, or the details of one
// part, or the lines behind one link.
import { useEffect, useMemo, useState } from "react";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { LinkEvidence } from "../ipc/bindings/LinkEvidence";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeRest } from "../ipc/bindings/ScopeRest";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { api } from "../ipc/api";
import { AiMark, FilePath, RichText } from "../components/ui";
import { Icon } from "../components/Icon";
import type { AiSays } from "../lib/aiTexts";
import type { AiScope } from "../ipc/bindings/AiScope";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import type { Architecture } from "../ipc/bindings/Architecture";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import { basename, fmtInt, num, plural, pluralNoun } from "../lib/format";
import { docSource, fmtCompact, kindNoun, linkKind, linkWeight, looksLikeFile, relationsOf, relativeTo, startLists, startText } from "../lib/scopeMap";
import type { LinkRef } from "./ScopeMap";

type OpenFile = (path: string, opts?: { line?: number | null; symbol?: string | null }) => void;

const START_SHORT = 5;
const LINK_SHORT = 7;
const FILES_SHORT = 12;
const MEMBERS_SHORT = 12;

type OpenFlow = (path: string, unit: string) => void;

/** Functions to follow from. The whole row starts the flow; the file is the second way. */
export function StartList({ list, onOpenFlow, onOpenFile }: { list: EntryPoint[]; onOpenFlow: OpenFlow; onOpenFile: OpenFile }) {
  return (
    <ul className="starts">
      {list.map((e) => {
        const kind = startText(e);
        return (
          <li key={e.symbol}>
            <button type="button" className="start-main" title="See what happens when it runs" onClick={() => onOpenFlow(e.path, e.unit)}>
              <span className="go">
                <Icon name="play" size={14} />
              </span>
              <code>{e.unit}</code>
              <span className="why">{e.doc ?? `${kind}.`}</span>
            </button>
            <button type="button" className="start-file" title={`Open ${e.path}`} onClick={() => onOpenFile(e.path, { line: e.line, symbol: e.unit })}>
              <bdi>{e.path}</bdi>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A model's words, always with the mark. */
function Written({ says, clamp }: { says: AiSays; clamp?: boolean }) {
  return (
    <p className={clamp ? "clamp5" : undefined}>
      <AiMark model={says.model} />
      <RichText text={says.text} />
    </p>
  );
}

/**
 * The folder on screen: what it is, then where to start reading. Two lists that are never mixed:
 * places where something starts (a program, a command, a handler), and the functions that code
 * outside calls most. The second is a way in, not a start, and its heading says so.
 */
export function PlacePanel(p: {
  repo: RepoSummary;
  view: ScopeView | null;
  root: boolean;
  name: string;
  says: AiSays | null;
  arch: Architecture | null;
  ai: AiStatus | null;
  aiBusy: boolean;
  modules: number;
  entries: EntryPoint[] | null;
  failed: boolean;
  busy: boolean;
  onAskAi(scope?: AiScope): void;
  onAbout(): void;
  onFlows(): void;
  onOpenFlow: OpenFlow;
  onOpenFile: OpenFile;
}) {
  const { view, root, repo, entries } = p;
  const [all, setAll] = useState(false);
  const { starts, used } = useMemo(() => startLists(entries ?? []), [entries]);
  const shown = all ? starts : starts.slice(0, START_SHORT);
  const from = docSource(view?.docFrom ?? null);
  const total = view?.boxes.reduce((s, b) => ({ files: s.files + b.files, lines: s.lines + b.lines }), { files: view.restFiles, lines: view.restLines });
  const facts = root ? [plural(repo.files, "file"), `${fmtCompact(num(repo.lines))} lines`, repo.languages[0] ? `mostly ${repo.languages[0].label}` : null] : total ? [plural(total.files, "code file"), `${fmtCompact(total.lines)} lines`] : [];
  const left = view ? [view.testFiles ? plural(view.testFiles, "test file") : null, view.otherFiles ? plural(view.otherFiles, "other file") : null].filter(Boolean) : [];
  return (
    <section className="side-sec" aria-labelledby="place-h">
      <header className="side-top">
        <h2 id="place-h">{p.name}</h2>
        {view?.doc && (
          <p>
            {view.doc}{" "}
            {from && view.docFrom && (
              <button type="button" className="link-quiet src" title={`Open ${view.docFrom}`} onClick={() => p.onOpenFile(view.docFrom!)}>
                {from.replace(/^the /, "The ")}
              </button>
            )}
          </p>
        )}
        {root && p.arch ? <Written says={{ text: p.arch.overview, model: p.arch.model }} clamp /> : p.says && <Written says={p.says} />}
        <p className="caption">
          {facts.filter(Boolean).join(", ")}
          {left.length > 0 && !p.busy && `. ${left.join(" and ")} not on the map.`}
        </p>
        {root && p.arch && (
          <button type="button" className="link-quiet accentish" onClick={p.onAbout}>
            Read the whole overview
          </button>
        )}
        {root && !p.arch && !p.busy && p.modules > 0 && (
          <button type="button" className="ai-offer" disabled={p.aiBusy} onClick={() => p.onAskAi("architecture")}>
            <Icon name="spark" size={14} />
            <span>{p.aiBusy ? "AI is writing…" : p.ai?.signedIn && p.ai.enabledForRepo ? "Have AI write an overview and describe the folders. You see the cost first." : "Have AI describe this repo…"}</span>
          </button>
        )}
      </header>
      <h3>Start here</h3>
      {!entries ? (
        <div className="sk-lines" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : starts.length === 0 ? (
        <p className="caption">{p.failed ? "Could not look for starting points here." : p.busy ? "Starting points appear when everything is read." : `No program, command or handler starts in ${root ? "this repo" : "this folder"}.`}</p>
      ) : (
        <>
          <p className="caption">Something starts at these. Click one to follow what happens.</p>
          <StartList list={shown} onOpenFlow={p.onOpenFlow} onOpenFile={p.onOpenFile} />
          {starts.length > START_SHORT && (
            <button type="button" className="link-quiet accentish" aria-expanded={all} onClick={() => (root ? p.onFlows() : setAll(!all))}>
              {root ? "All starting points" : all ? "Show fewer" : `Show ${starts.length - START_SHORT} more`}
            </button>
          )}
        </>
      )}
      {used.length > 0 && (
        <>
          <h3>{root ? "Most used between the parts" : "Most used from outside"}</h3>
          <p className="caption">Functions that {root ? "the other parts call" : "code outside this folder calls"} most.</p>
          <StartList list={used.slice(0, START_SHORT)} onOpenFlow={p.onOpenFlow} onOpenFile={p.onOpenFile} />
        </>
      )}
    </section>
  );
}

/** Back to what the panel showed before. */
function PanelBack({ to, onBack }: { to: string; onBack(): void }) {
  return (
    <button type="button" className="panel-back" title="Esc" onClick={onBack}>
      <Icon name="back" size={14} /> {to}
    </button>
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

export function PartPanel({ view, here, box, says, picking, pinned, onClose, onOpen, onOpenPath, onLink, onPicking, onOpenFile, onOpenFlow, onSelect, onUnpin }: { view: ScopeView; here: string; box: ScopeBox; says: AiSays | null; picking: boolean; pinned: boolean; onClose(): void; onOpen(b: ScopeBox): void; onOpenPath(path: string): void; onLink(l: LinkRef): void; onPicking(on: boolean): void; onOpenFile: OpenFile; onOpenFlow: OpenFlow; onSelect(id: string): void; onUnpin(id: string): void }) {
  const rel = useMemo(() => relationsOf(box.id, view.links), [box, view]);
  const names = useMemo(() => new Map(view.boxes.map((b) => [b.id, b.name])), [view]);
  const other = (id: string) => names.get(id) ?? id;
  const file = box.kind === "file";
  const from = docSource(box.docFrom);
  const flows = flowText(box.flows, view.flows);
  return (
    <section className="side-sec" aria-label={box.name}>
      <PanelBack to={here} onBack={onClose} />
      <h2 className={file ? "mono" : ""}>{box.name}</h2>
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
        !says && !file && box.parts.length > 0 && <p>It holds {box.parts.join(", ")}.</p>
      )}
      {says && <Written says={says} />}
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
          {file ? "Open the file" : box.children ? `Go in, ${plural(box.children, "part")}` : "Go in"}
        </button>
        {pinned && (
          <button type="button" className="iso-btn" onClick={() => onUnpin(box.id)} title="It is drawn because you asked for it">
            Take off the map
          </button>
        )}
        {box.kind !== "group" && view.boxes.length > 1 && (
          <button type="button" className="iso-btn" aria-pressed={picking} onClick={() => onPicking(!picking)}>
            {picking ? "Cancel" : "How does it reach…"}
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
                  <button type="button" className="link-quiet" onClick={() => onOpenFlow(s.path, s.name)} title="See what happens when it runs" aria-label={`See what happens when ${s.name} runs`}>
                    Flow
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
export function RestPanel({ view, here, part, says, onClose, onOpen, onPin, onLink }: { view: ScopeView; here: string; part: ScopeRest; says: AiSays | null; onClose(): void; onOpen(p: ScopeRest): void; onPin(id: string): void; onLink(l: LinkRef): void }) {
  const names = useMemo(() => new Map(view.boxes.map((b) => [b.id, b.name])), [view]);
  const other = (id: string) => names.get(id) ?? id;
  const uses = view.restLinks.filter((l) => l.from === part.id && names.has(l.to));
  const usedBy = view.restLinks.filter((l) => l.to === part.id && names.has(l.from));
  const file = part.kind === "file";
  const flows = flowText(part.flows, view.flows);
  return (
    <section className="side-sec" aria-label={part.name}>
      <PanelBack to={here} onBack={onClose} />
      <h2 className={file ? "mono" : ""}>{part.name}</h2>
      <p className="caption part-p">
        <FilePath path={part.id} />
      </p>
      <p className="caption">
        {file ? "" : `${plural(part.files, "file")} · `}
        {fmtInt(part.lines)} lines
      </p>
      {says && <Written says={says} />}
      <p className="caption">It has no box because larger or more used parts took the room. {flows}</p>
      <div className="row-btns">
        <button type="button" className="iso-btn primary" onClick={() => onOpen(part)}>
          {file ? "Open the file" : "Go in"}
        </button>
        <button type="button" className="iso-btn" onClick={() => onPin(part.id)}>
          Put it on the map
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

export function EvidencePanel({ view, link, backTo, onBack, onLink, onOpenFile }: { view: ScopeView; link: LinkRef; backTo: string; onBack(): void; onLink(l: LinkRef): void; onOpenFile: OpenFile }) {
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
    <section className="side-sec evid" aria-label="What this link is made of">
      <PanelBack to={backTo} onBack={onBack} />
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

