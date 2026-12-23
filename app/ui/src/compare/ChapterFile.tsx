// One file of a chapter: a header that stays in view, and the diff at its full height, so the
// chapter scrolls as one page. The diff is drawn when it comes near the screen and dropped when it
// is far away; its height is kept.
import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { FileChange } from "../ipc/bindings/FileChange";
import type { FileDiffText } from "../ipc/bindings/FileDiffText";
import { api } from "../ipc/api";
import { guessHeight, waitsForClick } from "../lib/chapters";
import { basename, dirname, fmtInt, plural } from "../lib/format";
import type { AiSays } from "../lib/aiTexts";
import { firstSentence } from "../lib/storyTree";
import { Icon } from "../components/Icon";
import { AiMark, RichText } from "../components/ui";
import type { DiffHost } from "../editor/DiffHost";
import { ChangeBadge } from "./FileList";
import { loadHost, type RevealRequest } from "./DiffPane";

const NEAR = "900px 0px";
const HEADER = 38;

/** What the files of one comparison share: texts read and heights measured. */
export interface DiffMemory {
  texts: Map<string, Promise<FileDiffText>>;
  heights: Map<string, number>;
}

interface Props {
  file: FileChange;
  base: string;
  head: string;
  root: RefObject<HTMLDivElement | null>;
  memory: DiffMemory;
  changesOnly: boolean;
  read: boolean;
  /** Reading marks make no sense for a single file. */
  marks: boolean;
  current: boolean;
  reveal: RevealRequest | null;
  canOpen: boolean;
  /** What a model wrote about the file, if it did. */
  says: AiSays | null;
  onRead(path: string, read: boolean): void;
  onOpenFile(path: string, line?: number | null): void;
}

export const ChapterFile = memo(function ChapterFile({ file, base, head, root, memory, changesOnly, read, marks, current, reveal, canOpen, says, onRead, onOpenFile }: Props) {
  const el = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  // A file marked as read folds away; the reader can always unfold it.
  const [open, setOpen] = useState(!read);
  const [asked, setAsked] = useState(false);
  const wasRead = useRef(read);
  useEffect(() => {
    if (wasRead.current !== read) setOpen(!read);
    wasRead.current = read;
  }, [read]);

  useEffect(() => {
    const io = new IntersectionObserver((e) => setNear(e[e.length - 1].isIntersecting), { root: root.current, rootMargin: NEAR });
    io.observe(el.current!);
    return () => io.disconnect();
  }, [root]);

  // Folded from its header while its top was above the screen: stay at this file.
  useLayoutEffect(() => {
    const r = root.current;
    if (!open && r && el.current!.offsetTop < r.scrollTop) r.scrollTop = el.current!.offsetTop;
  }, [open]);

  const wanted = reveal?.path === file.path ? reveal : null;
  useEffect(() => {
    if (wanted) (setOpen(true), wanted.symbol && setAsked(true));
  }, [wanted?.nonce]);

  const dir = dirname(file.path);
  const waits = waitsForClick(file) && !asked;
  const lines = file.additions + file.deletions;
  return (
    <section className={`chf${current ? " cur" : ""}${read ? " read" : ""}`} ref={el} data-path={file.path} aria-label={file.path}>
      <header className="chf-h">
        <button type="button" className="chf-fold" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the diff of ${basename(file.path)}`} onClick={() => setOpen(!open)}>
          <span className="chf-chev">
            <Icon name="forward" size={12} />
          </span>
          <ChangeBadge change={file.change} />
          <span className="diff-path" title={file.path}>
            {dir && <span className="cf-dir">{dir}/</span>}
            <b>{basename(file.path)}</b>
          </span>
        </button>
        <span className="cf-nums">
          {file.binary ? (
            <span className="caption">binary</span>
          ) : (
            <>
              <span className="c-add">+{fmtInt(file.additions)}</span> <span className="c-del">−{fmtInt(file.deletions)}</span>
            </>
          )}
        </span>
        <span className="chf-tools">
          {canOpen && file.change !== "deleted" && (
            <button type="button" className="link-quiet" onClick={() => onOpenFile(file.path)} title="Open the working-tree version in the reader">
              Open file
            </button>
          )}
          {marks && (
            <button type="button" className="chf-read" role="checkbox" aria-checked={read} aria-label={`${basename(file.path)} read`} title={read ? "Mark as not read (m)" : "Mark as read (m)"} onClick={() => onRead(file.path, !read)}>
              <span className="tick" aria-hidden="true" />
              Read
            </button>
          )}
        </span>
      </header>
      {file.oldPath && (
        <div className="caption chf-from">
          Moved from <code>{file.oldPath}</code>
        </div>
      )}
      {open && says && (
        <p className="chf-says">
          <AiMark model={says.model} />
          <RichText text={firstSentence(says.text) ?? says.text} />
        </p>
      )}
      {open &&
        (file.binary ? (
          <div className="chf-note muted">Binary file: no text to compare.</div>
        ) : lines === 0 ? (
          <div className="chf-note muted">{file.change === "renamed" ? "Only the name changed." : "No line changed."}</div>
        ) : waits ? (
          <div className="chf-note muted">
            {plural(lines, "changed line")}.{" "}
            <button type="button" className="link-quiet accentish" onClick={() => setAsked(true)}>
              Show the diff
            </button>
          </div>
        ) : (
          <Diff file={file} base={base} head={head} root={root} memory={memory} changesOnly={changesOnly} near={near || !!wanted} reveal={wanted} />
        ))}
    </section>
  );
});

function Diff({ file, base, head, root, memory, changesOnly, near, reveal }: { file: FileChange; base: string; head: string; root: RefObject<HTMLDivElement | null>; memory: DiffMemory; changesOnly: boolean; near: boolean; reveal: RevealRequest | null }) {
  const key = `${changesOnly ? "c" : "w"} ${file.path}`;
  const oneSide = file.change === "added" || file.change === "deleted";
  // Monaco shows an added file as one that had a single empty line: that row is cut off (CSS).
  const cut = file.change === "added" ? 19 : 0;
  const [height, setHeight] = useState(() => memory.heights.get(key) ?? guessHeight(file));
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<DiffHost | null>(null);
  const shown = useRef(height);

  // A diff above the screen that turns out taller or shorter must not move what is being read.
  useLayoutEffect(() => {
    const r = root.current;
    const w = wrap.current;
    const delta = height - shown.current;
    shown.current = height;
    if (r && w && delta && w.getBoundingClientRect().top + height - delta < r.getBoundingClientRect().top) r.scrollTop += delta;
  }, [height]);

  useEffect(() => {
    if (!near) return;
    let alive = true;
    let off = () => {};
    setState((s) => (s === "ready" ? s : "loading"));
    let text = memory.texts.get(file.path);
    if (!text) {
      text = api.compareFile(base, head, file.path, file.oldPath ?? undefined);
      memory.texts.set(file.path, text);
      text.catch(() => memory.texts.delete(file.path));
    }
    Promise.all([text, loadHost()])
      .then(([t, { DiffHost }]) => {
        if (!alive || !box.current) return;
        const h = new DiffHost({ container: box.current, before: t.before ?? "", after: t.after ?? "", language: t.monacoLang, ariaLabel: `Changes in ${file.path}`, changesOnly, fit: true, inline: oneSide });
        host.current = h;
        let offHeight = () => {};
        const offReady = h.onReady(() => {
          offReady();
          offHeight = h.onHeight((px) => {
            memory.heights.set(key, px - cut);
            setHeight(px - cut);
          });
          setState("ready");
        });
        off = () => (offReady(), offHeight());
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setState("error");
      });
    return () => {
      alive = false;
      off();
      host.current?.dispose();
      host.current = null;
      setState("idle");
    };
  }, [near, base, head, file, key, attempt]);

  // Bring a symbol into view once the diff is drawn.
  const done = useRef(0);
  useEffect(() => {
    const h = host.current;
    const r = root.current;
    if (!reveal?.symbol || state !== "ready" || !h || !r || done.current === reveal.nonce) return;
    const s = file.symbols.find((x) => x.name === reveal.symbol);
    const range = s?.after ?? s?.before;
    if (!range) return;
    done.current = reveal.nonce;
    const side = s!.after ? "head" : "base";
    h.reveal(side, range.start, range.end);
    // After the editor has unfolded the lines it was asked to show.
    const id = requestAnimationFrame(() => {
      const top = wrap.current!.getBoundingClientRect().top - r.getBoundingClientRect().top + r.scrollTop;
      r.scrollTo({ top: top + h.topOf(side, range.start, range.end) - HEADER - 40 });
    });
    return () => cancelAnimationFrame(id);
  }, [reveal?.nonce, state]);

  return (
    <div className={`chf-diff${cut ? " added" : ""}`} ref={wrap} style={{ height: state === "error" ? undefined : height }} aria-busy={state === "loading"}>
      <div className="diff-host" ref={box} />
      {state === "loading" && <div className="chf-wait muted">Loading…</div>}
      {state === "error" && (
        <div className="chf-note err">
          {error}{" "}
          <button type="button" className="link-quiet accentish" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
