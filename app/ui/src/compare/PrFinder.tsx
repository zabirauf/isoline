// Find a pull request on GitHub, through `gh`: by words, author, number or link, open or not. Shown in a popover in
// Changes, and on the page itself when there is nothing else to read.
import { useEffect, useRef, useState } from "react";
import type { PrState } from "../ipc/bindings/PrState";
import type { PullRequest } from "../ipc/bindings/PullRequest";
import type { PullRequests } from "../ipc/bindings/PullRequests";
import { api } from "../ipc/api";
import { Seg } from "../components/ui";
import { fmtAgo, fmtInt, plural } from "../lib/format";
import { namesPr, type PrRef } from "../lib/prs";

type Which = PrState | "all";
const WORD: Record<Which, string> = { open: "open ", merged: "merged ", closed: "closed ", all: "" };

export function PrFinder({ current, onPick, seed = "", focus = false }: { current: number | null; onPick(pr: PrRef): void; seed?: string; focus?: boolean }) {
  const [q, setQ] = useState(seed);
  // Words brought from the main search have matched nothing open there: look everywhere.
  const [which, setWhich] = useState<Which>(seed ? "all" : "open");
  const [found, setFound] = useState<PullRequests | null>(null);
  const [busy, setBusy] = useState(true);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const query = q.trim();
  useEffect(() => {
    let alive = true;
    setBusy(true);
    const t = setTimeout(
      () =>
        api
          .gitPrs(query, which)
          .catch((e: unknown): PullRequests => ({ available: false, message: e instanceof Error ? e.message : String(e), items: [] }))
          .then((r) => alive && (setFound(r), setBusy(false), setActive(0))),
      query ? 300 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, which]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const items = found?.items ?? [];
  const pick = (p: PullRequest | undefined) => p && onPick({ number: p.number, title: p.title });
  return (
    <div className="picklist pr-find">
      <input
        className="search pick-filter"
        type="search"
        placeholder="Words, author:name, a number or a link"
        aria-label="Find a pull request"
        value={q}
        autoFocus={focus}
        spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.max(0, Math.min(items.length - 1, a + 1))));
          else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
          // While the answer to other words is on screen, Enter would open the wrong one.
          else if (e.key === "Enter") (e.preventDefault(), !busy && pick(items[active]));
        }}
      />
      {!namesPr(query) && (
        <Seg
          label="Which pull requests"
          value={which}
          onChange={setWhich}
          options={[
            ["open", "Open"],
            ["merged", "Merged"],
            ["closed", "Closed", "Closed without merging"],
            ["all", "All"],
          ]}
        />
      )}
      <div className={`pick-list${busy ? " stale" : ""}`} ref={list} role="listbox" aria-label="Pull requests" aria-busy={busy}>
        {items.map((p, i) => (
          <div key={p.number} className={`pick-row${i === active ? " on" : ""}${p.number === current ? " cur" : ""}`} data-i={i} role="option" aria-selected={i === active} onPointerMove={() => i !== active && setActive(i)}>
            <button type="button" className="pick-main" onFocus={() => setActive(i)} onClick={() => pick(p)}>
              <span className="pick-label">
                <span className="pr-num">#{p.number}</span> {p.title} {p.state !== "open" ? <span className={`tag pr-${p.state}`}>{p.state}</span> : p.draft && <span className="tag">draft</span>}
              </span>
              <span className="pick-cap">
                {p.author} · {fmtAgo(p.updated)} · {plural(p.changedFiles, "file")} <span className="c-add">+{fmtInt(p.additions)}</span> <span className="c-del">−{fmtInt(p.deletions)}</span> · <code>{p.headRef}</code>
              </span>
            </button>
          </div>
        ))}
        {!items.length && (
          <p className="caption pick-empty" role="status">
            {busy ? "Asking GitHub…" : (found?.message ?? (query ? `No ${WORD[which]}pull request matches “${query}”.` : `There are no ${WORD[which]}pull requests.`))}
          </p>
        )}
        {items.length >= (query ? 30 : 100) && <p className="caption pick-empty">The first {items.length}. {query ? "Add words" : "Type"} to narrow it down.</p>}
      </div>
    </div>
  );
}
