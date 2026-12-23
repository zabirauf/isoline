// Jump to any file or function by name. "/" or Cmd-K focuses it from anywhere. Empty, it offers
// the places seen last. A function can be opened, or followed as a flow.
import { useEffect, useRef, useState } from "react";
import type { SearchHit } from "../ipc/bindings/SearchHit";
import { api } from "../ipc/api";
import { dirname, plural } from "../lib/format";
import { Icon, type IconName } from "./Icon";

export interface Recent {
  label: string;
  where: string;
  icon: IconName;
  go(): void;
}

const runs = (h: SearchHit) => h.symbolKind === "function" || h.symbolKind === "method";

export function SearchBox({ recent, onPick, onFlow }: { recent: Recent[]; onPick(hit: SearchHit): void; onFlow(path: string, unit: string): void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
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

  const done = (f: () => void) => {
    setOpen(false);
    setQ("");
    input.current?.blur();
    f();
  };
  const count = query ? (hits?.length ?? 0) : recent.length;
  const enter = (flow: boolean) => {
    if (!query) return recent[active] && done(recent[active].go);
    const h = hits?.[active];
    if (h) done(() => (flow && runs(h) ? onFlow(h.path, h.name) : onPick(h)));
  };
  const show = open && (query.length > 0 || recent.length > 0);
  const row = (i: number, props: { key: string; icon: IconName; name: string; where: string; flow?: () => void; pick: () => void }) => (
    <li key={props.key} id={`hit-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => done(props.pick)}>
      <Icon name={props.icon} />
      <code className="hn">{props.name}</code>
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
  );
  return (
    <div className="searchbox main-search" data-guide="search">
      <Icon name="search" />
      <input
        ref={input}
        className="iso-search top-search"
        type="text"
        placeholder="Go to a file or function"
        aria-label="Go to a file or function"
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
          {!query && recent.map((r, i) => row(i, { key: String(i), icon: r.icon, name: r.label, where: r.where, pick: r.go }))}
          {query && !hits && <li className="empty">Searching…</li>}
          {query && hits?.length === 0 && <li className="empty">{failed ? "The search did not work. Try again." : `No file or function matches “${query}”.`}</li>}
          {query &&
            hits?.map((h, i) =>
              row(i, {
                key: h.kind + h.path + h.name + (h.line ?? ""),
                icon: h.kind === "file" ? "file" : "code",
                name: h.name,
                where: h.kind === "file" ? dirname(h.path) : `${h.path}${h.line ? `:${h.line}` : ""}`,
                flow: runs(h) ? () => onFlow(h.path, h.name) : undefined,
                pick: () => onPick(h),
              }),
            )}
          {query && !!hits?.length && <li className="sr-only" role="presentation" aria-live="polite">{plural(hits.length, "result")}</li>}
        </ul>
      )}
    </div>
  );
}
