// The panel beside the map. One place, three states: where to start, the selected part, or the
// lines behind one link.
import { useEffect, useMemo, useState } from "react";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { LinkEvidence } from "../ipc/bindings/LinkEvidence";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { api } from "../ipc/api";
import { FilePath } from "../components/ui";
import { basename, fmtInt, plural, pluralNoun } from "../lib/format";
import { fmtCompact, linkWeight, looksLikeFile, relationsOf, relativeTo } from "../lib/scopeMap";
import type { LinkRef } from "./ScopeMap";

type OpenFile = (path: string, opts?: { line?: number | null; symbol?: string | null }) => void;

const START_SHORT = 6;
const LINK_SHORT = 7;
const FILES_SHORT = 12;
const MEMBERS_SHORT = 12;

const KIND_TEXT: Record<EntryPoint["kind"], string> = { main: "Program start", command: "Command", handler: "Runs on an event", export: "Used from outside" };

export function StartHere({ entries, failed, busy, onOpenStory, onOpenFile }: { entries: EntryPoint[] | null; failed: boolean; busy: boolean; onOpenStory(path: string, unit: string): void; onOpenFile: OpenFile }) {
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries?.slice(0, START_SHORT);
  return (
    <section className="mside-sec" aria-labelledby="start-h">
      <h2 id="start-h">Start here</h2>
      {!shown ? (
        <div className="sk-lines" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="caption">{failed ? "Could not look for entry points here." : busy ? "Entry points appear when indexing ends." : "No entry point found in this folder."}</p>
      ) : (
        <>
          <p className="caption">Follow what happens when one of these runs.</p>
          <ul className="starts">
            {shown.map((e) => (
              <li key={e.symbol}>
                <button type="button" className="start-main" onClick={() => onOpenStory(e.path, e.unit)}>
                  <code>{e.unit}</code>
                  <span className="why">{e.doc ?? `${KIND_TEXT[e.kind]}.`}</span>
                </button>
                <div className="caption start-meta">
                  {[e.doc ? KIND_TEXT[e.kind] : null, e.reach > 1 ? `reaches ${plural(e.reach, "folder")}` : null].filter(Boolean).map((x) => (
                    <span key={x}>{x}</span>
                  ))}
                  <button type="button" className="filelink" title={`Open ${e.path}`} onClick={() => onOpenFile(e.path, { line: e.line, symbol: e.unit })}>
                    {basename(e.path)}:{e.line}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {entries!.length > START_SHORT && (
            <button type="button" className="link-quiet" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${entries!.length - START_SHORT} more`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** "214 imports, 190 calls"; short: "1.5k imports, 2k calls". */
function linkText(l: ScopeLink, short = false): string {
  const say = (n: number, noun: string) => (n === 0 ? null : short ? `${fmtCompact(n)} ${n === 1 ? noun : pluralNoun(noun)}` : plural(n, noun));
  return [say(l.imports, "import"), say(l.calls, "call")].filter(Boolean).join(", ");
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

export function PartPanel({ view, box, picking, onClose, onOpen, onOpenPath, onLink, onPicking, onOpenFile, onOpenStory }: { view: ScopeView; box: ScopeBox; picking: boolean; onClose(): void; onOpen(b: ScopeBox): void; onOpenPath(path: string): void; onLink(l: LinkRef): void; onPicking(on: boolean): void; onOpenFile: OpenFile; onOpenStory(path: string, unit: string): void }) {
  const rel = useMemo(() => relationsOf(box.id, view.links), [box, view]);
  const names = useMemo(() => new Map(view.boxes.map((b) => [b.id, b.name])), [view]);
  const other = (id: string) => names.get(id) ?? id;
  const file = box.kind === "file";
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
      {box.doc && <p>{box.doc}</p>}
      <p className="caption">
        {file ? "" : `${plural(box.files, "file")} · `}
        {fmtInt(box.lines)} lines · {box.testFiles ? plural(box.testFiles, "test file") : "no tests found"}
      </p>
      <div className="row-btns">
        <button type="button" className="iso-btn primary" onClick={() => onOpen(box)}>
          {file ? "Open file" : box.children ? `Open · ${plural(box.children, "part")}` : "Open"}
        </button>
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
    const k = `${e.fromPath}\n${e.line}\n${e.call}`;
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
  const l = view.links.find((x) => x.from === link.from && x.to === link.to);
  const reverse = view.links.find((x) => x.from === link.to && x.to === link.from);
  const name = (id: string) => view.boxes.find((b) => b.id === id)?.name ?? id;
  const shown = all ? files : files.slice(0, FILES_SHORT);
  return (
    <section className="mside-sec evid" aria-label="What this link is made of">
      <button type="button" className="link-quiet" onClick={onBack}>
        ‹ {backTo ?? "Start here"}
      </button>
      <h2>
        {name(link.from)} <em>uses</em> {name(link.to)}
      </h2>
      {l && <p className="caption">{linkText(l)}</p>}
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
                  return (
                    <li key={i}>
                      <button type="button" className="place" title={`${e.fromPath}:${e.line}\n${e.call ? "Calls" : "Imports"} ${e.names.join(", ")}`} onClick={() => onOpenFile(e.fromPath, { line: e.line })}>
                        <span className="ln">{e.line}</span>
                        <code>{clear ? code : `${e.call ? "calls" : "imports"} ${e.names.join(", ") || basename(e.toPath)}`}</code>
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

