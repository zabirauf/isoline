// The bar on top of every page: which repo, the three places, search, and what is going on.
import type { ReactNode } from "react";
import type { IndexProgress } from "../ipc/bindings/IndexProgress";
import type { RepoSummary } from "../ipc/bindings/RepoSummary";
import { Icon, type IconName } from "../components/Icon";
import { Menu } from "../components/Menu";
import type { Area } from "../lib/history";
import { basename, dirname, fmtInt, fmtMs, num, plural } from "../lib/format";
import type { ThemeChoice } from "../lib/theme";

const MAC = navigator.platform.includes("Mac");
const PHASE = { walk: "Listing files", parse: "Reading", resolve: "Linking", graph: "Linking", done: "Done" } as const;

/** What the index is doing, in the reader's words. */
export function Indexing({ progress: p }: { progress: IndexProgress | null }) {
  if (!p) return null;
  if (p.phase === "done")
    return (
      <span className="indexing done" role="status">
        {p.total === 0 ? "Up to date" : `Read ${plural(p.total, "file")} in ${fmtMs(num(p.elapsedMs))}`}
      </span>
    );
  return (
    <span className="indexing" role="status" title={`${PHASE[p.phase]}: ${fmtInt(p.done)} of ${fmtInt(p.total)}. You can look around already.`}>
      {PHASE[p.phase]} {p.total > 0 && `${fmtInt(p.done)} of ${fmtInt(p.total)}`}
      <span className="pbar" aria-hidden="true">
        <span style={{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }} />
      </span>
    </span>
  );
}

export function RepoMenu({ repo, recent, onOpen, onPick, onAbout }: { repo: RepoSummary; recent: string[]; onOpen(path: string): void; onPick(): void; onAbout(): void }) {
  const others = recent.filter((r) => r !== repo.root).slice(0, 8);
  return (
    <Menu
      className="repo-menu"
      label={<b>{repo.name}</b>}
      ariaLabel={`Repo ${repo.name}`}
      title={repo.root}
      align="left"
      items={[
        { kind: "action", icon: "info", label: "About this repo", note: "The overview, folder groups, languages", onSelect: onAbout },
        { kind: "action", icon: "plus", label: "Open another repo…", hint: MAC ? "⌘O" : "Ctrl+O", onSelect: onPick },
        ...(others.length ? [{ kind: "sep" as const }, { kind: "label" as const, label: "Recent" }] : []),
        ...others.map((r) => ({ kind: "action" as const, label: basename(r), note: dirname(r), onSelect: () => onOpen(r) })),
      ]}
    />
  );
}

export function Places({ area, git, onMap, onFlows, onChanges }: { area: Area | null; git: boolean; onMap(): void; onFlows(): void; onChanges(): void }) {
  const tab = (id: Area, icon: IconName, label: string, title: string, go: () => void, off = false): ReactNode => (
    <button type="button" data-guide={id} aria-current={area === id ? "true" : undefined} disabled={off} title={title} onClick={go}>
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
  return (
    <nav className="places" aria-label="Places">
      {tab("map", "map", "Map", "What is in this repo and how it fits together", onMap)}
      {tab("flows", "flow", "Flows", "What happens when something runs", onFlows)}
      {tab("changes", "changes", "Changes", git ? "What a branch or a pull request changes" : "This folder is not a git repo, so there are no changes to read", onChanges, !git)}
    </nav>
  );
}

export function MoreMenu({ theme, onTheme, terminal, onTerminal, onSettings }: { theme: ThemeChoice; onTheme(t: ThemeChoice): void; terminal: boolean; onTerminal(): void; onSettings(): void }) {
  const themes: [ThemeChoice, string][] = [
    ["system", "Same as the system"],
    ["light", "Light"],
    ["dark", "Dark"],
  ];
  return (
    <Menu
      bare
      label={<Icon name="more" />}
      ariaLabel="More"
      title="Terminal, settings and appearance"
      items={[
        { kind: "action", icon: "terminal", label: terminal ? "Hide the terminal" : "Terminal", hint: MAC ? "⌃`" : "Ctrl+`", onSelect: onTerminal },
        { kind: "action", icon: "gear", label: "Settings…", hint: MAC ? "⌘," : "Ctrl+,", onSelect: onSettings },
        { kind: "sep" },
        { kind: "label", label: "Appearance" },
        ...themes.map(([t, label]) => ({ kind: "radio" as const, label, checked: theme === t, onSelect: () => onTheme(t) })),
      ]}
    />
  );
}

export function HelpMenu({ guide, onGuide, onKeys }: { guide: boolean; onGuide(): void; onKeys(): void }) {
  return (
    <Menu
      bare
      label={<Icon name="help" />}
      ariaLabel="Help"
      title="Guide and keyboard shortcuts"
      items={[
        ...(guide ? [{ kind: "action" as const, icon: "play" as const, label: "Show me around", note: "A guide in five short steps", onSelect: onGuide }] : []),
        { kind: "action", icon: "help", label: "Keyboard shortcuts", hint: "?", onSelect: onKeys },
      ]}
    />
  );
}
