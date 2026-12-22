// A file's neighbourhood, in the order the map uses: who uses it on top, the file in the
// middle, what it depends on below. Each use and each dependency opens the line that proves it.
// Nothing here is model text: the purpose is the file's own comment, the rest is the index.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DepGroup } from "../ipc/bindings/DepGroup";
import type { DepItem } from "../ipc/bindings/DepItem";
import type { FileView } from "../ipc/bindings/FileView";
import type { SymbolUse } from "../ipc/bindings/SymbolUse";
import type { UseGroup } from "../ipc/bindings/UseGroup";
import { basename, dirname, fmtInt, plural } from "../lib/format";
import { depCount, depSummary, fileFacts, folderLine, openAtStart, splitUses, useCount } from "../lib/neighbourhood";
import { prefersReducedMotion } from "../lib/theme";
import { Eyebrow, FilePath } from "../components/ui";

/** Used symbols listed before "Show more". */
const USES_SHOWN = 6;
/** Above this many files, dependencies start as names only. */
const DENSE_DEPS = 14;

export interface NeighbourhoodProps {
  view: FileView;
  /** One narrow column (outline and text files). */
  compact?: boolean;
  /** The drawing of calls inside the file, between "Used by" and "Depends on". */
  inside?: ReactNode;
  /** A symbol whose uses were asked for from a card: opened and scrolled to. */
  focus?: { name: string; nonce: number } | null;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  /** Show a line of this file. */
  onReveal(line: number): void;
  /** A symbol of this file was clicked: its card, type or line. */
  onSymbol(name: string, line: number): void;
}

export function Neighbourhood({ view, compact, inside, focus, onOpenFile, onReveal, onSymbol }: NeighbourhoodProps) {
  const { used, unused } = useMemo(() => splitUses(view.usedBy), [view]);
  const [open, setOpen] = useState<Set<string>>(() => openAtStart(used));
  const [all, setAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setOpen(openAtStart(used));
    setAll(false);
  }, [view.path]);
  useEffect(() => {
    if (!focus) return;
    setOpen((s) => new Set(s).add(focus.name));
    if (used.findIndex((s) => s.name === focus.name) >= USES_SHOWN) setAll(true);
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(`[data-use="${CSS.escape(focus.name)}"]`);
      el?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    });
  }, [focus]);
  const toggle = (name: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });
  const facts = fileFacts(view);
  const u = view.usedBy;
  const anyUse = u.files + u.testFiles > 0;
  const listed = all ? used : used.slice(0, USES_SHOWN);
  const p = view.purpose;

  return (
    <div className={`nb${compact ? " nb-compact" : ""}`} ref={root}>
      {(p || facts.length > 0) && (
        <section className="nb-sec nb-purpose" aria-labelledby="nb-purpose-h">
          <Eyebrow id="nb-purpose-h">What this file is for</Eyebrow>
          {p ? (
            <p className="nb-lead">{p.text}</p>
          ) : (
            view.tier !== "text" && <p className="muted nb-none">No comment at the top of the file says. What the code shows:</p>
          )}
          {facts.length > 0 && <p className={p ? "nb-facts" : "nb-facts nb-facts-lead"}>{facts.join(" ")}</p>}
          {p && (
            <p className="caption">
              {p.doc ? "From the file's doc comment" : "From the first comment in the file"},{" "}
              <button type="button" className="link-quiet" onClick={() => onReveal(p.start)}>
                {p.end > p.start ? `lines ${p.start}–${p.end}` : `line ${p.start}`}
              </button>
              .
            </p>
          )}
        </section>
      )}

      <section className="nb-sec nb-used" aria-labelledby="nb-used-h">
        <div className="nb-h">
          <h2 id="nb-used-h">Used by</h2>
          <span>{anyUse ? useCount(u) : view.tier === "outline" ? "no use found" : "no other file"}</span>
        </div>
        {!anyUse && (
          <p className="muted nb-none">
            {view.tier === "text"
              ? "No file in the repo imports this one."
              : view.tier === "outline"
                ? `No use found. ${view.langLabel} is in the outline tier: calls are not followed and few imports resolve to a file, so this says little.`
                : "No other file in the repo calls or imports this one. It may be where a program starts, or be loaded in a way the index cannot follow."}
          </p>
        )}
        {used.length > 0 && (
          <ul className="nb-uses">
            {listed.map((s) => (
              <UseRow
                key={s.name}
                use={s}
                title={s.name || "The file as a whole"}
                hint={s.name ? undefined : "imported without naming anything from it, or declared as a module"}
                open={open.has(s.name)}
                onToggle={() => toggle(s.name)}
                onOpenFile={onOpenFile}
                onSymbol={onSymbol}
              />
            ))}
          </ul>
        )}
        {used.length > listed.length && (
          <button type="button" className="link-quiet nb-more" onClick={() => setAll(true)}>
            Show {fmtInt(used.length - listed.length)} more used {used.length - listed.length === 1 ? "symbol" : "symbols"}
          </button>
        )}
        {u.more > 0 && (all || used.length <= USES_SHOWN) && <p className="caption nb-more">{plural(u.more, "more symbol")} used less are not listed.</p>}
        {unused.length > 0 && view.tier === "full" && (
          <div className="nb-unused">
            <span className="caption">Exported, no use found in the repo</span>
            <span className="chips">
              {unused.map((s) => (
                <button key={s.name} type="button" className="iso-chip" onClick={() => onSymbol(s.name, s.line)}>
                  {s.name}
                </button>
              ))}
            </span>
          </div>
        )}
      </section>

      {inside}

      {/* A file that is not parsed has no imports to show: saying "nothing" would be a guess. */}
      {(view.tier !== "text" || view.dependsOn.length > 0) && <Depends view={view} compact={!!compact} onOpenFile={onOpenFile} onReveal={onReveal} />}
    </div>
  );
}

function UseRow({ use, title, hint, open, onToggle, onOpenFile, onSymbol }: { use: SymbolUse; title: string; hint?: string; open: boolean; onToggle(): void; onOpenFile: NeighbourhoodProps["onOpenFile"]; onSymbol(name: string, line: number): void }) {
  const listedFiles = use.groups.reduce((n, g) => n + g.files, 0);
  return (
    <li className={`nb-use${open ? " open" : ""}`} data-use={use.name}>
      <div className="nb-use-h">
        <button type="button" className="nb-twist" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} who uses ${title}`} onClick={onToggle}>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
        {use.name ? (
          <button type="button" className="nb-sym" onClick={() => onSymbol(use.name, use.line)} title={use.line ? `Line ${use.line} of this file` : "Passed on from another file"}>
            <code>{use.name}</code>
          </button>
        ) : (
          <span className="nb-sym-plain">{title}</span>
        )}
        {use.kind && <span className="nb-kind">{use.kind}</span>}
        {!use.kind && use.name && <span className="nb-kind">passed on</span>}
        <button type="button" className="nb-count" onClick={onToggle} title={use.callers ? `${plural(use.callers, "function")} in other files call it` : undefined}>
          {useCount(use)}
        </button>
      </div>
      {!open && <div className="nb-folders">{hint ? `${hint} · ${folderLine(use)}` : folderLine(use)}</div>}
      {open && (
        <div className="nb-groups">
          {hint && <div className="caption">{hint}</div>}
          {use.groups.map((g) => (
            <UseFolder key={(g.test ? "t:" : "") + g.folder} group={g} onOpenFile={onOpenFile} />
          ))}
          {use.moreGroups > 0 && (
            <div className="caption">
              and {plural(use.moreFiles, "file")} in {plural(use.moreGroups, "more folder")}, not listed
            </div>
          )}
          {use.groups.length === 0 && listedFiles === 0 && <div className="caption">No use listed.</div>}
        </div>
      )}
    </li>
  );
}

function UseFolder({ group, onOpenFile }: { group: UseGroup; onOpenFile: NeighbourhoodProps["onOpenFile"] }) {
  const more = group.files - group.refs.length;
  return (
    <div className={`nb-group${group.test ? " test" : ""}`}>
      <div className="nb-folder">
        {group.test && <span className="nb-tag">tests</span>}
        <FilePath path={group.folder || "repo root"} />
        <span className="nb-n">{fmtInt(group.files)}</span>
      </div>
      <ul className="nb-refs">
        {group.refs.map((r) => (
          <li key={r.path + r.line}>
            <button type="button" className="use-ref" title={`${r.by ? `${r.by}, ` : ""}${r.path}:${r.line}`} onClick={() => onOpenFile(r.path, { line: r.line })}>
              {r.by ? <code>{r.by}</code> : <span className="use-how">{r.kind === "type" ? "as a type" : "import"}</span>}
              <span className="use-at">
                {basename(r.path)}:{r.line}
              </span>
            </button>
          </li>
        ))}
        {more > 0 && <li className="caption">+ {plural(more, "more file")}</li>}
      </ul>
    </div>
  );
}

function Depends({ view, compact, onOpenFile, onReveal }: { view: FileView; compact: boolean; onOpenFile: NeighbourhoodProps["onOpenFile"]; onReveal(line: number): void }) {
  const groups = view.dependsOn;
  const count = depCount(groups);
  const [names, setNames] = useState<boolean | null>(null);
  useEffect(() => setNames(null), [view.path]);
  const showNames = names ?? (!compact && count.files + count.packages <= DENSE_DEPS);
  const here = dirname(view.path);
  return (
    <section className="nb-sec nb-deps" aria-labelledby="nb-deps-h">
      <div className="nb-h">
        <h2 id="nb-deps-h">Depends on</h2>
        <span>{groups.length ? depSummary(groups) : "nothing"}</span>
        {groups.length > 0 && (
          <button type="button" className="link-quiet nb-toggle" aria-pressed={showNames} onClick={() => setNames(!showNames)}>
            {showNames ? "Files only" : "Show what it takes"}
          </button>
        )}
      </div>
      {groups.length === 0 && <p className="muted nb-none">This file imports nothing and calls nothing outside itself.</p>}
      {groups.map((g) => (
        <DepFolder key={g.kind + g.folder} group={g} here={here} names={showNames} onOpenFile={onOpenFile} onReveal={onReveal} />
      ))}
    </section>
  );
}

const DEP_LABEL: Record<DepGroup["kind"], string> = { repo: "", package: "Packages", unresolved: "Not resolved" };

function DepFolder({ group, here, names, onOpenFile, onReveal }: { group: DepGroup; here: string; names: boolean; onOpenFile: NeighbourhoodProps["onOpenFile"]; onReveal(line: number): void }) {
  const repo = group.kind === "repo";
  const items = useMemo(() => (repo ? group.items.slice().sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)) : group.items), [group, repo]);
  return (
    <div className={`nb-group nb-dep-${group.kind}`}>
      <div className="nb-folder">
        {repo ? <FilePath path={group.folder || "repo root"} /> : <span>{DEP_LABEL[group.kind]}</span>}
        {repo && group.folder === here && <span className="nb-tag">this folder</span>}
        <span className="nb-n">{fmtInt(group.items.length)}</span>
      </div>
      {names ? (
        <ul className="nb-deplist">
          {items.map((it) => (
            <li key={it.path ?? it.name}>
              <DepName item={it} folder={group.folder} onOpenFile={onOpenFile} />
              <span className="nb-names" title={it.names.join(", ")}>
                {it.names.length ? it.names.join(", ") : repo ? "the file itself" : ""}
              </span>
              <span className="nb-dep-meta">
                {it.byCall && <span title="Nothing is imported from it here: a function declared there is called.">call only · </span>}
                {it.typeOnly && it.names.length > 0 && <span>types only · </span>}
                {it.calls > 0 && <span>{plural(it.calls, "call")} · </span>}
                <button type="button" className="link-quiet" title={it.byCall ? "The first call, in this file" : "The import, in this file"} onClick={() => onReveal(it.line)}>
                  line {it.line}
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="chips nb-depchips">
          {items.map((it) => (
            <DepName key={it.path ?? it.name} item={it} folder={group.folder} onOpenFile={onOpenFile} chip />
          ))}
        </div>
      )}
    </div>
  );
}

/** A dependency by name: a repo file opens; a package is only named. */
function DepName({ item, folder, onOpenFile, chip }: { item: DepItem; folder: string; onOpenFile: NeighbourhoodProps["onOpenFile"]; chip?: boolean }) {
  // Below the group's folder, the rest of the path says which file this is.
  const rel = item.path && folder && item.path.startsWith(folder + "/") ? item.path.slice(folder.length + 1) : item.name;
  const title = [item.path ?? item.name, item.names.length ? `takes ${item.names.join(", ")}` : "", item.calls ? plural(item.calls, "call") : ""].filter(Boolean).join(" · ");
  if (!item.path)
    return (
      <code className={chip ? "iso-chip static nb-pkg" : "nb-pkg"} title={title}>
        {item.name}
      </code>
    );
  return (
    <button type="button" className={chip ? "iso-chip nb-file" : "pathlink nb-file"} title={title} onClick={() => onOpenFile(item.path!)}>
      {rel}
      {chip && item.calls > 1 && <span className="chip-line"> {fmtInt(item.calls)}</span>}
    </button>
  );
}
