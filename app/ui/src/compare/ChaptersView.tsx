// A comparison as chapters: on the left the table of contents with what has been read, on the
// right the chosen chapter with its small diagram and its files' diffs in reading order.
import "../styles/chapters.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeStory } from "../ipc/bindings/ChangeStory";
import type { Chapter } from "../ipc/bindings/Chapter";
import type { ChapterKind } from "../ipc/bindings/ChapterKind";
import type { ChapterSymbol } from "../ipc/bindings/ChapterSymbol";
import type { Comparison } from "../ipc/bindings/Comparison";
import type { FileChange } from "../ipc/bindings/FileChange";
import { comparisonKey, filesOf, impactOf, isRead, loadReading, matchesFilter, readCount, saveReading, setRead, startChapter, whyParts, type Reading } from "../lib/chapters";
import { basename, fmtInt, plural } from "../lib/format";
import { useAiTexts } from "../lib/aiTexts";
import { Icon } from "../components/Icon";
import { Seg } from "../components/ui";
import { ChangeBadge } from "./FileList";
import { ChapterFile, type DiffMemory } from "./ChapterFile";
import { ChapterMap } from "./ChapterMap";
import type { RevealRequest } from "./DiffPane";

const KIND_WORD: Record<ChapterKind, string> = { core: "", support: "", tests: "Tests", config: "Config", docs: "Docs" };
/** From here on the contents get a filter. */
const FILTER_FROM = 15;
const FILES_PAGE = 60;

const VIEW_KEY = "isoline.chapterDiffs";
function initialChangesOnly(): boolean {
  try {
    return localStorage.getItem(VIEW_KEY) !== "whole";
  } catch {
    return true;
  }
}

export function ChaptersView({ result, story, stale, canOpen, onOpenFile }: { result: Comparison; story: ChangeStory; stale: boolean; canOpen: boolean; onOpenFile(path: string, line?: number | null): void }) {
  const { chapters } = story;
  const key = comparisonKey(result);
  const byPath = useMemo(() => new Map(result.files.map((f) => [f.path, f])), [result]);
  const [reading, setReading] = useState<Reading>(() => loadReading(key));
  const [at, setAt] = useState(() => chapters[startChapter(chapters, byPath, loadReading(key))].id);
  const [current, setCurrent] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const [changesOnly, setChangesOnly] = useState(initialChangesOnly);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(FILES_PAGE);
  const page = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLOListElement>(null);
  const memory = useMemo<DiffMemory>(() => ({ texts: new Map(), heights: new Map() }), [result]);

  // By id: the working tree can change while it is read, and the chapters with it.
  const index = Math.max(0, chapters.findIndex((c) => c.id === at));
  const chapter = chapters[index];
  const files = useMemo(() => filesOf(chapter, byPath), [chapter, byPath]);
  const total = result.files.length;
  const done = readCount(reading.marks, result.files);
  const chapterDone = readCount(reading.marks, files);
  const one = chapters.length === 1;
  const marks = total > 1;

  useEffect(() => saveReading(key, { ...reading, chapter: chapter.id }), [key, reading, chapter.id]);

  const go = useCallback(
    (i: number) => {
      if (i < 0 || i >= chapters.length) return;
      setAt(chapters[i].id);
      setReveal(null);
      setLimit(FILES_PAGE);
    },
    [chapters],
  );
  useLayoutEffect(() => {
    page.current?.scrollTo({ top: 0 });
    pinned.current = false;
    setCurrent(chapter.files[0] ?? null);
    toc.current?.querySelector('[aria-current="step"]')?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, [chapter.id]);

  // A file gone to stays the current one, also when it is too near the end to reach the top; until
  // the reader scrolls.
  const pinned = useRef(false);
  const section = (path: string) => [...(page.current?.querySelectorAll<HTMLElement>(".chf") ?? [])].find((s) => s.dataset.path === path);
  const showFile = useCallback(
    (path: string) => {
      const i = chapter.files.indexOf(path);
      if (i >= limit) setLimit(i + FILES_PAGE);
      requestAnimationFrame(() => {
        const s = section(path);
        if (s && page.current) page.current.scrollTo({ top: s.offsetTop });
        setCurrent(path);
        pinned.current = true;
      });
    },
    [chapter, limit],
  );
  const showSymbol = (s: ChapterSymbol) => {
    showFile(s.path);
    setReveal({ path: s.path, symbol: s.name, nonce: Date.now() });
  };

  const markFile = useCallback((path: string, read: boolean) => setReading((r) => ({ ...r, marks: setRead(r.marks, [byPath.get(path)!], read) })), [byPath]);
  const markChapter = (read: boolean) => setReading((r) => ({ ...r, marks: setRead(r.marks, files, read) }));

  // The file being read: the last one whose header is at or above the top of the page.
  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const p = page.current;
      if (!p || pinned.current) return;
      let cur: string | null = null;
      for (const s of p.querySelectorAll<HTMLElement>(".chf")) {
        if (cur !== null && s.offsetTop > p.scrollTop + 60) break;
        cur = s.dataset.path ?? null;
      }
      setCurrent(cur);
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    // The view stays mounted while the reader covers it.
    if (!page.current?.offsetParent) return;
    if (/^(Arrow|Page|Home|End| )/.test(e.key)) pinned.current = false;
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : null;
    // Diffs are read-only, so letters typed in them are ours too.
    if (t?.closest("input, textarea, select, [contenteditable], dialog, [role=dialog], [role=menu], [role=listbox]") && !t.closest(".chf")) return;
    if (document.querySelector("dialog[open], [aria-modal=true]")) return;
    const k = files.findIndex((f) => f.path === current);
    const act: Record<string, (() => void) | undefined> = {
      "]": () => go(index + 1),
      "[": () => go(index - 1),
      j: () => files[k + 1] && showFile(files[k + 1].path),
      k: () => files[k - 1] && showFile(files[k - 1].path),
      // Marking a file as read goes on to the next one.
      m:
        marks && files[k]
          ? () => {
              const read = !isRead(reading.marks, files[k]);
              markFile(files[k].path, read);
              if (read && files[k + 1]) showFile(files[k + 1].path);
            }
          : undefined,
    };
    const f = act[e.key];
    if (f) (e.preventDefault(), f());
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  const texts = useAiTexts(useMemo(() => files.slice(0, limit).filter((f) => f.change !== "deleted").map((f) => f.path), [files, limit]));
  const next = chapters[index + 1];
  const allRead = chapterDone === files.length;
  const nextUnread = chapters.findIndex((c, i) => i !== index && readCount(reading.marks, filesOf(c, byPath)) < c.files.length);
  return (
    <div className={`chp${one ? " one" : ""}${stale ? " stale" : ""}`}>
      {!one && (
        <nav className="chp-toc" aria-label="Chapters">
          <div className="chp-toc-h">
            <div className="chp-count" role="status">
              <b>{fmtInt(done)}</b> of {plural(total, "file")} read
            </div>
            <div className="chp-bar" aria-hidden="true">
              <span style={{ width: `${(done / total) * 100}%` }} />
            </div>
            {chapters.length >= FILTER_FROM && <input className="search cmp-filter" type="search" placeholder="Filter chapters, files and symbols" aria-label="Filter chapters, files and symbols" value={query} onChange={(e) => setQuery(e.target.value)} />}
            {result.truncated && <div className="caption">Large change: symbols were compared for the first files only.</div>}
          </div>
          <ol className="chp-list" ref={toc}>
            {chapters.map((c, i) => matchesFilter(c, query) && <TocItem key={c.id} chapter={c} n={i + 1} files={i === index ? files : filesOf(c, byPath)} reading={reading} on={i === index} current={current} onPick={() => go(i)} onFile={showFile} />)}
            {query && !chapters.some((c) => matchesFilter(c, query)) && <li className="caption chp-none">No chapter matches.</li>}
          </ol>
        </nav>
      )}
      <div className="chp-main">
        <div className="chp-tools">
          {!one && (
            <>
              <button type="button" className="icon-btn" disabled={index === 0} onClick={() => go(index - 1)} title="Previous chapter ([)" aria-label="Previous chapter">
                <Icon name="back" />
              </button>
              <button type="button" className="icon-btn" disabled={!next} onClick={() => go(index + 1)} title="Next chapter (])" aria-label="Next chapter">
                <Icon name="forward" />
              </button>
              <span className="chp-pos" aria-live="polite">
                Chapter {index + 1} of {chapters.length}
              </span>
            </>
          )}
          {one && marks && (
            <span className="chp-pos">
              {fmtInt(done)} of {plural(total, "file")} read
            </span>
          )}
          <span className="cmp-spacer" />
          <Seg
            label="Diff view"
            value={changesOnly ? "changes" : "whole"}
            onChange={(v) => {
              setChangesOnly(v === "changes");
              try {
                localStorage.setItem(VIEW_KEY, v);
              } catch {
                /* storage unavailable */
              }
            }}
            options={[
              ["whole", "Whole files"],
              ["changes", "Changes only"],
            ]}
          />
        </div>
        <div className="chp-page" ref={page} onScroll={onScroll} onWheel={() => (pinned.current = false)} onPointerDown={() => (pinned.current = false)} tabIndex={-1}>
          <header className="chp-h">
            <h2>{chapter.title}</h2>
            <p className="chp-why">
              {whyParts(chapter.why, chapters.length).map((p, i) =>
                p.chapter === undefined ? (
                  <span key={i}>{p.text}</span>
                ) : (
                  <button key={i} type="button" className="chp-ref" onClick={() => go(p.chapter!)} title={chapters[p.chapter].title} aria-label={`Chapter ${p.text}: ${chapters[p.chapter].title}`}>
                    {p.text}
                  </button>
                ),
              )}
            </p>
            <ChapterMap key={chapter.id} chapter={chapter} impactOf={(s) => impactOf(s, result.impact, byPath)} onSymbol={showSymbol} onOpenFile={onOpenFile} />
          </header>
          {files.slice(0, limit).map((f) => (
            <ChapterFile key={f.path} file={f} base={result.mergeBase ?? result.base.sha} head={result.head.sha} root={page} memory={memory} changesOnly={changesOnly} read={isRead(reading.marks, f)} marks={marks} current={!one && f.path === current} reveal={reveal?.path === f.path ? reveal : null} canOpen={canOpen} says={texts.file(f.path)} onRead={markFile} onOpenFile={onOpenFile} />
          ))}
          {files.length > limit && (
            <button type="button" className="iso-btn-reveal chp-morefiles" onClick={() => setLimit(limit + FILES_PAGE)}>
              Show {fmtInt(Math.min(FILES_PAGE, files.length - limit))} more of {plural(files.length - limit, "file")}
            </button>
          )}
          {!one && (
            <footer className="chp-foot">
              {allRead ? (
                <button type="button" className="link-quiet" onClick={() => markChapter(false)}>
                  Mark chapter as not read
                </button>
              ) : null}
              {next ? (
                <button
                  type="button"
                  className="iso-btn primary"
                  onClick={() => {
                    markChapter(true);
                    go(index + 1);
                  }}
                >
                  {allRead ? "Next chapter" : "Mark as read and continue"}
                </button>
              ) : !allRead ? (
                <button type="button" className="iso-btn primary" onClick={() => markChapter(true)}>
                  Mark chapter as read
                </button>
              ) : null}
              {next ? (
                <span className="caption chp-next">Next: {next.title}</span>
              ) : done === total ? (
                <span className="caption">You have read every file.</span>
              ) : allRead && nextUnread >= 0 ? (
                <button type="button" className="link-quiet accentish" onClick={() => go(nextUnread)}>
                  Go to chapter {nextUnread + 1}, which has unread files
                </button>
              ) : null}
            </footer>
          )}
        </div>
      </div>
    </div>
  );
}

function TocItem({ chapter, n, files, reading, on, current, onPick, onFile }: { chapter: Chapter; n: number; files: FileChange[]; reading: Reading; on: boolean; current: string | null; onPick(): void; onFile(path: string): void }) {
  const read = readCount(reading.marks, files);
  const all = read === files.length;
  const kind = KIND_WORD[chapter.kind];
  return (
    <li className={`chp-item${on ? " on" : ""}${all ? " done" : ""}`}>
      <button type="button" className="chp-pick" aria-current={on ? "step" : undefined} onClick={onPick}>
        <span className="chp-n" aria-hidden="true">
          {all ? <Icon name="check" size={14} /> : n}
        </span>
        <span className="chp-t">
          <span className="chp-title">{chapter.title}</span>
          <span className="chp-sub">{chapter.why}</span>
          <span className="chp-meta">
            {kind && <span className="chp-kind">{kind}</span>}
            <span>
              <span className="c-add">+{fmtInt(chapter.additions)}</span> <span className="c-del">−{fmtInt(chapter.deletions)}</span>
            </span>
            <span>{all ? `${plural(files.length, "file")}, read` : read > 0 ? `${fmtInt(read)} of ${plural(files.length, "file")} read` : plural(files.length, "file")}</span>
          </span>
        </span>
      </button>
      {on && files.length > 1 && (
        <ul className="chp-files">
          {files.slice(0, 40).map((f) => (
            <li key={f.path}>
              <button type="button" className={`${f.path === current ? "cur" : ""}${isRead(reading.marks, f) ? " read" : ""}`} aria-current={f.path === current ? "location" : undefined} onClick={() => onFile(f.path)} title={f.path}>
                <ChangeBadge change={f.change} />
                <span className="chp-fname">{basename(f.path)}</span>
                {isRead(reading.marks, f) && <Icon name="check" size={12} />}
              </button>
            </li>
          ))}
          {files.length > 40 && <li className="caption">and {fmtInt(files.length - 40)} more</li>}
        </ul>
      )}
    </li>
  );
}
