// Jump to any file, function or pull request by name. "/" or Cmd-K focuses it from anywhere. Empty, it offers
// the places seen last. A function can be opened, or followed as a flow.
import { Fragment, useEffect, useRef, useState } from "react";
import type { SearchHit } from "../ipc/bindings/SearchHit";
import { api } from "../ipc/api";
import { dirname, plural } from "../lib/format";
import type { PullRequest } from "../ipc/bindings/PullRequest";
import { matchPrs, namesPr, openPrs, type PrRef } from "../lib/prs";
import { Icon, type IconName } from "./Icon";

export interface Recent {
  label: string;
  where: string;
  icon: IconName;
  go(): void;
}

const runs = (h: SearchHit) => h.symbolKind === "function" || h.symbolKind === "method";

/** Files and functions shown before the pull requests, and how many of those. */
const HITS_FIRST = 8;
const PRS_SHOWN = 4;

interface Row {
  key: string;
  icon: IconName;
  name: string;
  where: string;
  /** A sentence, not a name from code. */
  words?: boolean;
  /** Set above the row. */
  head?: string;
  flow?(): void;
  pick(): void;
}

export function SearchBox({ github, recent, onPick, onFlow, onPr, onFindPr }: { /** The repo's root when it is on GitHub. */ github: string | null; onPr(pr: PrRef): void; onFindPr(q: string): void; recent: Recent[]; onPick(hit: SearchHit): void; onFlow(path: string, unit: string): void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [prs, setPrs] = useState<{ q: string; items: PullRequest[]; message: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const query = q.trim();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cmdK = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";
      if (!cmdK && (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey)) return;
      if ((e.target as HTMLElement).closest(cmdK ? ".term-panel, dialog" : "input, textarea, select, .monaco-editor, [contenteditable], .term-panel, dialog")) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const my = ++seq.current;
    setActive(0);
    if (!query) return setHits(null);
    const t = setTimeout(() => {
      api.search(query, 30).then(
        (h) => my === seq.current && (setHits(h), setFailed(false), setActive(0)),
        () => my === seq.current && (setHits([]), setFailed(true)),
      );
    }, 90);
    return () => clearTimeout(t);
  }, [query]);

  // Words are matched with the open pull requests here; a number or a link is looked up.
  const named = namesPr(query);
  useEffect(() => {
    if (!github || query.length < 2) return setPrs(null);
    let alive = true;
    const t = setTimeout(
      () =>
        (named ? api.gitPrs(query, "all") : openPrs(github)).then(
          (r) => alive && setPrs({ q: query, items: named && !/^\d+$/.test(query) ? r.items : named ? r.items.filter((p) => p.number === +query) : matchPrs(r.items, query), message: r.message }),
          () => alive && setPrs(null),
        ),
      named ? 300 : 90,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [github, query, named]);

  const done = (f: () => void) => {
    setOpen(false);
    setQ("");
    input.current?.blur();
    f();
  };
  const hitRow = (h: SearchHit): Row => ({
    key: h.kind + h.path + h.name + (h.line ?? ""),
    icon: h.kind === "file" ? "file" : "code",
    name: h.name,
    where: h.kind === "file" ? dirname(h.path) : `${h.path}${h.line ? `:${h.line}` : ""}`,
    flow: runs(h) ? () => onFlow(h.path, h.name) : undefined,
    pick: () => onPick(h),
  });
  const rows = ((): Row[] => {
    if (!query) return recent.map((r, i) => ({ key: String(i), icon: r.icon, name: r.label, where: r.where, pick: r.go }));
    const code = (hits ?? []).map(hitRow);
    if (!github || query.length < 2) return code;
    const pulls: Row[] = (prs?.items ?? []).slice(0, PRS_SHOWN).map((p) => ({ key: `pr${p.number}`, icon: "changes", name: `#${p.number} ${p.title}`, words: true, where: p.state === "open" ? p.author : `${p.author}, ${p.state}`, pick: () => onPr({ number: p.number, title: p.title }) }));
    if (!named) pulls.push({ key: "find-pr", icon: "search", name: `Search all pull requests for “${query}”`, words: true, where: "on GitHub", pick: () => onFindPr(query) });
    if (pulls.length) pulls[0] = { ...pulls[0], head: "Pull requests" };
    if (named) return [...pulls, ...code.map((r, i) => (i || !pulls.length ? r : { ...r, head: "Files and functions" }))];
    const rest = code.slice(HITS_FIRST);
    return [...code.slice(0, HITS_FIRST), ...pulls, ...rest.map((r, i) => (i ? r : { ...r, head: "More files and functions" }))];
  })();
  const count = rows.length;
  const enter = (flow: boolean) => {
    // The rows of an earlier word are still there for a moment.
    if (query && !hits && !(named && prs?.q === query)) return;
    const r = rows[active];
    if (r) done((flow && r.flow) || r.pick);
  };
  const show = open && (query.length > 0 || recent.length > 0);
  const row = (props: Row, i: number) => (
    <Fragment key={props.key}>
      {props.head && (
        <li className="pop-h" role="presentation">
          {props.head}
        </li>
      )}
      <li id={`hit-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => done(props.pick)}>
        <Icon name={props.icon} />
        {props.words ? <span className="hn words">{props.name}</span> : <code className="hn">{props.name}</code>}
        <span className="hp">{props.where}</span>
        {props.flow && (
          <button
            type="button"
            tabIndex={-1}
            className="iso-btn-drill"
            title="See what happens when it runs (Shift+Enter)"
            onClick={(e) => {
              e.stopPropagation();
              done(props.flow!);
            }}
          >
            Flow
          </button>
        )}
      </li>
    </Fragment>
  );
  return (
    <div className="searchbox main-search" data-guide="search">
      <Icon name="search" />
      <input
        ref={input}
        className="iso-search top-search"
        type="text"
        placeholder={github ? "File, function or pull request" : "Go to a file or function"}
        aria-label={github ? "Go to a file, function or pull request" : "Go to a file or function"}
        aria-expanded={show}
        aria-controls="search-results"
        aria-activedescendant={show && count ? `hit-${active}` : undefined}
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(count - 1, a + 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
          else if (e.key === "Enter") (e.preventDefault(), enter(e.shiftKey));
          else if (e.key === "Escape") {
            e.stopPropagation();
            if (q) setQ("");
            else input.current?.blur();
          }
        }}
      />
      {!q && !open && <kbd aria-hidden="true">/</kbd>}
      {show && (
        <ul className="search-pop" id="search-results" role="listbox" aria-label={query ? "Search results" : "Places seen last"}>
          {!query && <li className="pop-h" role="presentation">Seen last</li>}
          {query && !hits && !rows.length && <li className="empty">Searching…</li>}
          {query && hits?.length === 0 && !prs?.items.length && <li className="empty">{failed ? "The search did not work. Try again." : (named && prs?.q === query && prs.message) || `No file or function matches “${query}”.`}</li>}
          {rows.map(row)}
          {query && count > 0 && <li className="sr-only" role="presentation" aria-live="polite">{plural(count, "result")}</li>}
        </ul>
      )}
    </div>
  );
}
