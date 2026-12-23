// Where a reader picks something to follow: the places where this repo starts running, any
// function by name, two places to connect, the paths a model named, and the drawings kept.
import "./story.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Architecture } from "../ipc/bindings/Architecture";
import type { Diagram } from "../ipc/bindings/Diagram";
import type { EntryPoint } from "../ipc/bindings/EntryPoint";
import type { ModuleInfo } from "../ipc/bindings/ModuleInfo";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import { api } from "../ipc/api";
import { Icon } from "../components/Icon";
import { AiMark } from "../components/ui";
import { scrollBack, useKeep, type Slot } from "../lib/kept";
import { startLists, startText } from "../lib/scopeMap";
import { parsePlace } from "../lib/storyPaths";
import { PlaceInput } from "./PlaceInput";
import { SavedList } from "./Saved";

const LIMIT = 36;
const SHORT = 12;

export function FlowsPage({ slot, repo, indexing, arch, modules, onMap, onOpenFlow, onConnect }: { slot: Slot; repo: RepoSummary; indexing: boolean; arch: Architecture | null; modules: ModuleInfo[]; onMap(path: string): void; onOpenFlow(path: string, unit: string, diagram?: Diagram): void; onConnect(from: string, to: string): void }) {
  const kept = slot.kept as { all: boolean; scroll: number } | null;
  const [entries, setEntries] = useState<EntryPoint[] | null>(null);
  const [saved, setSaved] = useState<Diagram[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(kept?.all ?? false);
  const box = useRef<HTMLDivElement>(null);
  useKeep(slot, () => ({ all, scroll: box.current?.scrollTop ?? 0 }));
  useEffect(() => {
    let gone = false;
    api.getEntryPoints("", LIMIT).then(
      (e) => !gone && setEntries(e),
      () => !gone && setEntries([]),
    );
    api.diagrams().then((d) => !gone && setSaved(d), () => {});
    return () => {
      gone = true;
    };
  }, [repo.root, indexing]);
  useEffect(() => {
    if (entries && kept) scrollBack(box.current, kept.scroll);
  }, [!!entries]);
  const { starts, used } = useMemo(() => startLists(entries ?? []), [entries]);
  const names = useMemo(() => new Map(modules.map((m) => [m.id, m])), [modules]);
  const list = starts.length ? starts : used;
  const shown = all ? list : list.slice(0, SHORT);

  return (
    <div className="flows" ref={box}>
      <div className="flows-in">
        <header>
          <h2 className="page-h">What happens when something runs?</h2>
          <p className="lead">Pick a function. Isoline follows its calls through the files and draws them in order, as the data that is passed, or as the parts it crosses.</p>
          <PlaceInput label="Any function" value="" only="symbol" placeholder="Type a function's name" onPick={(id) => {
            const p = parsePlace(id);
            if (p.name) onOpenFlow(p.path, p.name);
          }} />
        </header>
        <section aria-labelledby="fl-start">
          <h3 id="fl-start">{starts.length || !entries ? "Where this repo starts running" : "The functions called most"}</h3>
          {!entries ? (
            <div className="sk-lines" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span key={i} />
              ))}
            </div>
          ) : list.length === 0 ? (
            <p className="muted">{indexing ? "Starting points appear when everything is read." : "No starting point was found. Type a function's name above."}</p>
          ) : (
            <ul className="flow-cards">
              {shown.map((e) => (
                <li key={e.symbol}>
                  <button type="button" onClick={() => onOpenFlow(e.path, e.unit)}>
                    <span className="go">
                      <Icon name="play" size={14} />
                    </span>
                    <code>{e.unit}</code>
                    <span className="why">{e.doc ?? `${startText(e)}.`}</span>
                    <span className="caption" title={e.path}>
                      <bdi>{e.path}</bdi>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {list.length > SHORT && (
            <button type="button" className="link-quiet accentish" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${list.length - SHORT} more`}
            </button>
          )}
        </section>
        <section className="flows-two">
          <div>
            <h3>Connect two places</h3>
            <p>Ask how one function, file or folder reaches another. You get the chain of calls between them.</p>
            <button type="button" className="iso-btn" onClick={() => onConnect("", "")}>
              <Icon name="link" /> Connect two places
            </button>
          </div>
          <div>
            <h3>Saved drawings</h3>
            {saved.length ? <SavedList list={saved} onOpen={(d) => onOpenFlow(d.path, d.unit, d)} onDelete={(id) => void api.deleteDiagram(id).then(setSaved, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))} /> : <p>None yet. Save on a drawing keeps it here with your changes.</p>}
            {error && (
              <p className="err" role="alert">
                {error}
              </p>
            )}
          </div>
        </section>
        {arch && arch.flows.length > 0 && (
          <section aria-labelledby="fl-major">
            <h3 id="fl-major">
              The major paths through the repo <AiMark model={arch.model} />
            </h3>
            <ul className="major">
              {arch.flows.map((f, i) => (
                <li key={i}>
                  <b>{f.name}</b>
                  <span className="chips">
                    {f.modules.map((id, j) => {
                      const m = names.get(id);
                      return (
                        m && (
                          <span key={id + j}>
                            {j > 0 && <Icon name="forward" size={12} />}
                            <button type="button" className="iso-chip" title={`Show ${m.dir || "the repo"} on the map`} onClick={() => onMap(m.dir)}>
                              {m.name}
                            </button>
                          </span>
                        )
                      );
                    })}
                  </span>
                  {f.text && <p>{f.text}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
