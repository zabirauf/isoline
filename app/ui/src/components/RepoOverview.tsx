// About this repo: the overview a model wrote (or the offer to write one), how the folder groups
// depend on each other, and what the repo is made of.
import { useMemo, useRef, useState } from "react";
import type { AiScope } from "../ipc/bindings/AiScope";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import type { Architecture } from "../ipc/bindings/Architecture";
import type { IndexProgress } from "../ipc/bindings/IndexProgress";
import type { ModuleMap } from "../ipc/bindings/ModuleMap";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import { api } from "../ipc/api";
import { fmtInt, num, plural } from "../lib/format";
import { Icon } from "./Icon";
import { AiMark, ModuleDot, RichText } from "./ui";
import { ModuleMapCanvas, type ModuleMapHandle } from "./ModuleMapCanvas";

const LIST_LIMIT = 200;
/** Groups listed before "Show all". */
const MODS_SHORT = 8;
const TOP_LANGS = 6;
const LAYER_CHIPS = 8;

export interface RepoOverviewProps {
  repo: RepoSummary;
  moduleMap: ModuleMap | null;
  progress: IndexProgress | null;
  onModuleRenamed(): void;
  arch: Architecture | null;
  ai: AiStatus | null;
  aiBusy: boolean;
  onAskAi(scope?: AiScope): void;
  /** The selected group: focused in the drawing and, in the file tree, its files only. */
  sel: string | null;
  setSel(id: string | null): void;
  onMap(path: string): void;
}

export function RepoOverview({ repo, moduleMap, progress, onModuleRenamed, arch, ai, aiBusy, onAskAi, sel, setSel, onMap }: RepoOverviewProps) {
  const [modsOpen, setModsOpen] = useState(false);
  const [modQ, setModQ] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [allLangs, setAllLangs] = useState(false);
  const [openLayers, setOpenLayers] = useState<Set<number>>(new Set());
  const mapRef = useRef<ModuleMapHandle>(null);
  const maxLines = Math.max(1, ...repo.languages.map((l) => num(l.lines)));
  const mods = useMemo(() => (moduleMap ? [...moduleMap.modules].sort((a, b) => num(b.lines) - num(a.lines)) : []), [moduleMap]);
  const selected = moduleMap?.modules.find((m) => m.id === sel) ?? null;
  const matchedMods = useMemo(() => {
    const q = modQ.trim().toLowerCase();
    return q ? mods.filter((m) => m.name.toLowerCase().includes(q) || m.dir.toLowerCase().includes(q)) : mods;
  }, [mods, modQ]);
  // Short: the largest few, and the selected one if it is not among them.
  const shownMods = useMemo(() => {
    const list = matchedMods.slice(0, modsOpen ? LIST_LIMIT : MODS_SHORT);
    if (selected && !list.some((m) => m.id === selected.id)) list.unshift(selected);
    return list;
  }, [matchedMods, modsOpen, selected]);
  const byId = useMemo(() => new Map((moduleMap?.modules ?? []).map((m) => [m.id, m])), [moduleMap]);
  const deps = moduleMap && sel ? moduleMap.edges.filter((e) => e.from === sel).length : 0;
  const users = moduleMap && sel ? moduleMap.edges.filter((e) => e.to === sel).length : 0;
  const langs = allLangs ? repo.languages : repo.languages.slice(0, TOP_LANGS);
  const chip = (id: string) => {
    const m = byId.get(id);
    return (
      m && (
        <button key={id} type="button" className="mchip" aria-pressed={sel === id} title={m.role ?? m.dir} onClick={() => setSel(id === sel ? null : id)}>
          <ModuleDot color={m.color} />
          {m.name}
        </button>
      )
    );
  };
  const tiers = [
    [repo.tiers.full, "read in full: functions, calls and flows"],
    [repo.tiers.outline, "listed by what they declare, without calls"],
    [repo.tiers.text, "shown as text only"],
  ] as const;

  return (
    <div className="repo-page">
      <div className="repo-in">
        <section className="about-top">
          <h2 className="page-h">{repo.name}</h2>
          <p className="caption">
            {repo.root}. {plural(repo.files, "file")}, {fmtInt(num(repo.lines))} lines.
          </p>
          {arch ? (
            <>
              <p className="lead">
                <AiMark model={arch.model} />
                <RichText text={arch.overview} />
              </p>
              <p className="caption">
                Written {new Date(arch.writtenAt * 1000).toLocaleDateString()} by {arch.model}.{" "}
                <button type="button" className="link-quiet accentish" disabled={aiBusy} onClick={() => onAskAi("architecture")}>
                  Write it again…
                </button>
              </p>
            </>
          ) : (
            <button type="button" className="ai-offer" disabled={aiBusy} onClick={() => onAskAi("architecture")}>
              <Icon name="spark" size={14} />
              <span>{aiBusy ? "AI is writing…" : ai?.signedIn && ai.enabledForRepo ? "Have AI write an overview: what the system does, its layers and its major paths. You see the cost first." : "No overview yet. AI can write what the system does, its layers and its major paths…"}</span>
            </button>
          )}
        </section>
        {arch && (
          <section>
            <h3>
              Layers, from what starts first down to what the rest stands on <AiMark model={arch.model} />
            </h3>
            <ul className="arch-layers">
              {arch.layers.map((l, i) => {
                const all = openLayers.has(i);
                return (
                  <li key={i}>
                    <span className="layer-name">{l.name}</span>
                    <span className="chips">
                      {(all ? l.modules : l.modules.slice(0, LAYER_CHIPS)).map(chip)}
                      {l.modules.length > LAYER_CHIPS && (
                        <button type="button" className="link-quiet accentish" onClick={() => setOpenLayers((s) => new Set(all ? [...s].filter((x) => x !== i) : [...s, i]))}>
                          {all ? "Show fewer" : `${fmtInt(l.modules.length - LAYER_CHIPS)} more`}
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <section aria-labelledby="groups-h">
          <div className="h-row">
            <h3 id="groups-h">How the folder groups depend on each other</h3>
            <button type="button" className="link-quiet accentish" onClick={() => mapRef.current?.fit()}>
              Fit
            </button>
          </div>
          <div className="map-panel">
            {moduleMap ? <ModuleMapCanvas ref={mapRef} map={moduleMap} selected={sel} onSelect={setSel} /> : <p className="muted map-wait">{progress ? "Drawn when everything is read." : "Drawing…"}</p>}
          </div>
          <div className="group-line" role="status">
            {selected ? (
              <>
                <b>{selected.name}</b>
                {selected.role && <span>{selected.role}</span>}
                <span className="say">
                  <i className="k-uses" /> uses {deps} <i className="k-used" /> used by {users}
                </span>
                <button type="button" className="iso-btn" onClick={() => onMap(selected.dir)}>
                  Show it on the map
                </button>
                <button type="button" className="link-quiet" onClick={() => setSel(null)}>
                  Clear
                </button>
              </>
            ) : (
              <span className="muted">Click a group to see what it uses and who uses it.</span>
            )}
          </div>
        </section>
        <div className="about-cols">
          {moduleMap && (
            <section aria-labelledby="mods-h">
              <div className="h-row">
                <h3 id="mods-h">
                  Folder groups <span>{fmtInt(mods.length)}</span>
                </h3>
                {modsOpen && <input className="iso-search" type="text" placeholder="Filter by name or folder" aria-label="Filter folder groups" value={modQ} onChange={(e) => setModQ(e.target.value)} autoFocus />}
              </div>
              <ul className="modlist">
                {shownMods.map((m) => (
                  <li key={m.id} className={m.id === sel ? "on" : ""}>
                    <ModuleDot color={m.color} />
                    {renaming === m.id ? (
                      <form
                        className="rename"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const name = new FormData(e.currentTarget).get("name") as string;
                          void api.renameModule(m.id, name.trim() || undefined).then(() => {
                            setRenaming(null);
                            onModuleRenamed();
                          });
                        }}
                      >
                        <input name="name" className="iso-search" defaultValue={m.name} aria-label={`New name for ${m.name}`} autoFocus onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(null))} />
                        <button type="submit" className="iso-btn">
                          Save
                        </button>
                      </form>
                    ) : (
                      <button type="button" className="modname" onClick={() => setSel(m.id === sel ? null : m.id)} aria-pressed={m.id === sel}>
                        {m.name}
                      </button>
                    )}
                    <span className="caption">
                      {m.role && m.source === "ai" && <AiMark model={arch?.model ?? "A model"} />}
                      {m.role ? `${m.role} ` : ""}
                      <code>{m.dir || "/"}</code>, {plural(m.files, "file")}
                    </span>
                    {renaming !== m.id && (
                      <button type="button" className="link-quiet rename-btn" onClick={() => setRenaming(m.id)}>
                        Rename
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {modsOpen && matchedMods.length === 0 && <p className="caption">Nothing matches “{modQ}”.</p>}
              {modsOpen && matchedMods.length > LIST_LIMIT && <p className="caption">The {fmtInt(LIST_LIMIT)} largest of {fmtInt(matchedMods.length)}. Filter to find the others.</p>}
              {mods.length > MODS_SHORT && (
                <button type="button" className="link-quiet accentish" aria-expanded={modsOpen} onClick={() => (setModsOpen(!modsOpen), setModQ(""))}>
                  {modsOpen ? "Show fewer" : `Show all ${fmtInt(mods.length)}`}
                </button>
              )}
            </section>
          )}
          <section aria-labelledby="langs-h">
            <h3 id="langs-h">Languages</h3>
            <table className="langs">
              <tbody>
                {langs.map((l) => (
                  <tr key={l.lang}>
                    <th scope="row">{l.label}</th>
                    <td className="n">{plural(l.files, "file")}</td>
                    <td className="n">{fmtInt(num(l.lines))} lines</td>
                    <td className="bar">
                      <span style={{ width: `${(num(l.lines) / maxLines) * 100}%` }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {repo.languages.length > TOP_LANGS && (
              <button type="button" className="link-quiet accentish" onClick={() => setAllLangs(!allLangs)}>
                {allLangs ? "Show fewer" : `${repo.languages.length - TOP_LANGS} more`}
              </button>
            )}
            <h3>How much Isoline reads</h3>
            <ul className="tiers">
              {tiers.map(
                ([n, what]) =>
                  n > 0 && (
                    <li key={what}>
                      <b>{fmtInt(n)}</b> {what}
                    </li>
                  ),
              )}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
