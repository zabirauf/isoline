// The pickers of Changes: one revision (branch, tag, commit, or the working tree), and a pull
// request.
import { useCallback, useEffect, useRef, useState } from "react";
import type { GitRefs } from "../ipc/bindings/GitRefs";
import { fmtAgo } from "../lib/format";
import { refLabel, WORKTREE } from "../lib/refs";
import { Icon } from "../components/Icon";
import { PickList, useDismiss, type PickItem } from "../components/PickList";
import type { PrRef } from "../lib/prs";
import { PrFinder } from "./PrFinder";

export function RefPicker({ role, value, refs, onPick, allowWorktree }: { role: "from" | "in"; value: string | null; refs: GitRefs | null; onPick(spec: string): void; allowWorktree: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  const pick = (s: string) => {
    setOpen(false);
    onPick(s);
  };
  const items: PickItem[] = [];
  if (allowWorktree) items.push({ key: "wt", section: "", label: "Working tree", text: "working tree uncommitted", caption: "the files as they are on disk now", current: value === WORKTREE, onPick: () => pick(WORKTREE) });
  for (const b of refs?.branches ?? [])
    items.push({ key: "b:" + b.name, section: b.remote ? "Remote branches" : "Local branches", label: <code>{b.name}</code>, text: b.name, current: value === b.name, caption: <>{b.current ? <b className="pick-curtag">current · </b> : null}{b.subject} · {fmtAgo(b.date)}</>, onPick: () => pick(b.name) });
  for (const t of refs?.tags ?? []) items.push({ key: "t:" + t.name, section: "Tags", label: <code>{t.name}</code>, text: t.name, current: value === t.name, caption: <>{t.sha} · {fmtAgo(t.date)}</>, onPick: () => pick(t.name) });
  for (const c of refs?.commits ?? [])
    items.push({
      key: "c:" + c.sha,
      section: "Recent commits",
      label: <code>{c.short}</code>,
      text: `${c.short} ${c.sha} ${c.subject} ${c.author}`,
      current: value === c.sha,
      caption: (
        <>
          {c.subject} · {c.author} · {fmtAgo(c.date)}
        </>
      ),
      onPick: () => pick(c.sha),
    });
  // Anything git can resolve: HEAD~3, a sha from elsewhere, a remote branch not fetched in the list.
  const free = (q: string): PickItem[] =>
    q && !items.some((i) => i.text === q) && !/\s/.test(q)
      ? [{ key: "free", section: "", label: <>Use <code>{q}</code></>, text: q, caption: "any revision git understands", onPick: () => pick(q) }]
      : [];
  const label = value ? refLabel(value, refs) : "Choose…";
  return (
    <div className="menu ref-picker" ref={box}>
      <button type="button" className="iso-btn menu-btn ref-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`${role === "in" ? "Changes in" : "Compared with"} ${label}`} onClick={() => setOpen(!open)}>
        <span className={value === WORKTREE ? "ref-val" : "ref-val mono"}>{label}</span>
        <Icon name="down" size={12} />
      </button>
      {open && (
        <div className="popover branch-pop menu-left" role="dialog" aria-label={role === "in" ? "The side with the changes" : "What to compare it with"}>
          <PickList items={items} placeholder="Branch, tag or commit" extra={free} ariaLabel="Revisions" loading={!refs} empty="No branches or commits yet." />
        </div>
      )}
    </div>
  );
}

/** Asks for the finder with these words in it. */
export interface PrAsk {
  q: string;
  nonce: number;
}

export function PrPicker({ value, ask, onPick, github }: { value: number | null; ask: PrAsk | null; onPick(pr: PrRef): void; github: boolean }) {
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  useEffect(() => {
    if (!ask) return;
    setSeed(ask.q);
    setOpen(true);
  }, [ask?.nonce]);
  return (
    <div className="menu pr-picker" ref={box}>
      <button
        type="button"
        className="iso-btn menu-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={github ? "Search this repo's pull requests on GitHub" : "No GitHub remote: pull requests need a github.com remote and the GitHub CLI (gh)."}
        onClick={() => {
          setSeed("");
          setOpen(!open);
        }}
      >
        <Icon name="search" size={14} />
        Find a pull request
      </button>
      {open && (
        <div className="popover branch-pop pr-pop menu-right" role="dialog" aria-label="Find a pull request">
          <PrFinder
            key={ask?.nonce ?? 0}
            seed={seed}
            focus
            current={value}
            onPick={(p) => {
              setOpen(false);
              onPick(p);
            }}
          />
        </div>
      )}
    </div>
  );
}
