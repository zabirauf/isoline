// The file page for full-tier files. Left: the reading list, one card per function, saying who
// calls each one before anything else. Right: the file's neighbourhood (what it is for, who
// uses it, how its functions call each other, what it depends on), or the whole file's code.
// Everything said about calls comes from the functions' stories, and "What happens when this
// runs" on a card opens that story: one call drawing per function.
import { AiLine } from "../components/AiLine";
import type { FileAi } from "../lib/aiRuns";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FileView } from "../ipc/bindings/FileView";
import type { SymbolTarget } from "../ipc/bindings/SymbolTarget";
import { asRead, groupCards, isRuntimeModule, relations, searchText, symbolIndex, usesByName, type Order, type Rel } from "../lib/cards";
import { cardState, focusSets, type Target } from "../lib/focus";
import { lineRange, plural } from "../lib/format";
import { detailForKey, getPrefs, setPrefs, subscribePrefs, type Detail } from "../lib/prefs";
import { indexTargets } from "../lib/sig";
import { prefersReducedMotion } from "../lib/theme";
import type { CodeContext } from "../editor/EditorHost";
import { CodeView } from "../editor/CodeView";
import { AiMark, Eyebrow, RichText, Seg } from "../components/ui";
import { Menu } from "../components/Menu";
import { usePeek, type PeekSubject, type SymbolPeek } from "../components/Peek";
import { FileHeader } from "./FileHeader";
import { FunctionCard } from "./FunctionCard";
import { Inside } from "./Inside";
import { Neighbourhood } from "./Neighbourhood";
import { Splitter, initialSplit } from "./Splitter";
import type { TypeLinkHandlers } from "./Signature";
import "./file.css";

/** Where the reader is, for the location history. */
export interface WorkbenchLocation {
  selection: string | null;
  scroll: number;
}

export interface WorkbenchProps {
  view: FileView;
  /** A symbol to focus when the file opens (from search, a link or go to definition). */
  focusName?: string | null;
  focusLine?: number | null;
  /** Changes on every open, so the same symbol can be focused again. */
  focusNonce?: number;
  /** Restore a previous selection and scroll (Back, Forward). Changes with `restoreNonce`. */
  restore?: WorkbenchLocation | null;
  restoreNonce?: number;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  /** What happens when a function runs: its story, across files. */
  onOpenStory(path: string, unit: string): void;
  /** Record the current location before an in-file go to definition. */
  onPushHistory(): void;
  /** Lets the app read the current location when it records history. */
  registerLocation(get: (() => WorkbenchLocation) | null): void;
  /** Open the AI panel (the "Turn on AI…" line). */
  onOpenAi(): void;
  /** What the summary line shows for this file. */
  ai: FileAi;
  /** Summarize this file now. */
  onSummarize(): void;
}

/** The right pane: the file's neighbourhood, or its code. */
type Tab = "around" | "code";

const usePrefs = () => useSyncExternalStore(subscribePrefs, getPrefs);
const NO_RELS: Rel[] = [];

export function Workbench({ view: sent, focusName, focusLine, focusNonce, restore, restoreNonce, onOpenFile, onOpenStory, onPushHistory, registerLocation, onOpenAi, ai, onSummarize }: WorkbenchProps) {
  const view = useMemo(() => asRead(sent), [sent]);
  const path = view.path;
  const cards = view.functions;
  const prefs = usePrefs();
  const detail = prefs.detail;
  const peek = usePeek();
  const [sel, setSel] = useState<Target | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [order, setOrder] = useState<Order>("role");
  const [q, setQ] = useState("");
  const [openCode, setOpenCode] = useState<Set<string>>(new Set());
  const [allOpen, setAllOpen] = useState(false);
  const [importsOf, setImportsOf] = useState<Set<string>>(new Set());
  const [moreParams, setMoreParams] = useState<Set<string>>(new Set());
  const [typesOpen, setTypesOpen] = useState(false);
  const [importsOpen, setImportsOpen] = useState(false);
  const [typeFocus, setTypeFocus] = useState<{ name: string; nonce: number } | null>(null);
  const [tab, setTab] = useState<Tab>("around");
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | null>(null);
  const [usesFocus, setUsesFocus] = useState<{ name: string; nonce: number } | null>(null);
  const [codeStep, setCodeStep] = useState<{ card: string; line: number; nonce: number } | null>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const [split] = useState(initialSplit);

  const syms = useMemo(() => symbolIndex(view), [view]);
  const idx = useMemo(() => indexTargets(view.targets ?? []), [view]);
  const byName = useMemo(() => new Map(cards.map((c) => [c.name, c])), [cards]);
  const typeNames = useMemo(() => new Set(view.types.map((t) => t.name)), [view]);
  const groups = useMemo(() => groupCards(cards, order), [cards, order]);
  const rels = useMemo(() => relations(view.links, new Set(cards.filter((c) => c.test).map((c) => c.name))), [view]);
  const uses = useMemo(() => usesByName(view), [view]);
  const users = useMemo(() => new Map(cards.map((c) => [c.name, uses.get(c.qualifiedName)?.files ?? 0])), [cards, uses]);
  const texts = useMemo(() => new Map(cards.map((c) => [c.name, searchText(c)])), [cards]);
  const query = q.trim().toLowerCase();
  const matches = useMemo(() => new Set(cards.filter((c) => !query || texts.get(c.name)!.includes(query)).map((c) => c.name)), [cards, texts, query]);
  const S = useMemo(() => (sel ? focusSets(cards, sel, { transitive: false, showTypes: true }) : null), [sel, cards]);

  // Reset per-file state when another file opens (per-card overrides are session-only).
  useEffect(() => {
    setSel(null);
    setHover(null);
    setOpenCode(new Set());
    setAllOpen(false);
    setImportsOf(new Set());
    setMoreParams(new Set());
    setTypesOpen(cards.length === 0);
    setImportsOpen(false);
    setTypeFocus(null);
    setCodeStep(null);
    setUsesFocus(null);
    setQ("");
  }, [path, cards.length]);

  // The app records history from here: the selected card and how far the list is scrolled.
  const selRef = useRef(sel);
  selRef.current = sel;
  useEffect(() => {
    registerLocation(() => ({ selection: selRef.current?.kind === "fn" ? selRef.current.id : null, scroll: leftRef.current?.scrollTop ?? 0 }));
    return () => registerLocation(null);
  }, [registerLocation]);

  const scrollCard = useCallback((name: string) => {
    const el = document.getElementById(`card-${name}`);
    if (!el || !leftRef.current) return;
    el.style.scrollMarginTop = (toolbarRef.current?.offsetHeight ?? 0) + 12 + "px";
    el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  }, []);

  /** Show a line of this file in the code pane. */
  const revealLine = useCallback((line: number) => {
    setTab("code");
    setReveal((r) => ({ line, nonce: (r?.nonce ?? 0) + 1 }));
  }, []);

  const select = useCallback(
    (t: Target | null, from: "graph" | "chip" | "list" | "code" | "history") => {
      setSel(t);
      setHover(null);
      if (!t) return;
      if (t.kind === "fn") {
        // The code pane follows the selection: the function is shown where it starts.
        const start = byName.get(t.id)?.start;
        if (start) setReveal((r) => ({ line: start, nonce: (r?.nonce ?? 0) + 1 }));
        if (from !== "list" && from !== "history") requestAnimationFrame(() => scrollCard(t.id));
      } else {
        const first = groups.flatMap((g) => g.cards).find((f) => f.uses.includes(t.id) || f.typeUses.includes(t.id));
        if (first && from !== "list") requestAnimationFrame(() => scrollCard(first.name));
      }
    },
    [scrollCard, groups, byName],
  );

  // Open with a symbol or a line focused (search result, a use in another file, go to
  // definition). A line is shown in the code pane: that line is the evidence.
  useEffect(() => {
    if (!focusName && !focusLine) return;
    const card = (focusName && byName.get(focusName)) || cards.find((c) => focusLine && c.start <= focusLine && focusLine <= c.end);
    if (focusLine) revealLine(focusLine);
    if (card) {
      const t = setTimeout(() => {
        select({ kind: "fn", id: card.name }, "chip");
        if (focusLine) revealLine(focusLine);
      }, 60);
      return () => clearTimeout(t);
    }
    if (focusName && typeNames.has(focusName)) {
      setTypesOpen(true);
      setTypeFocus({ name: focusName, nonce: Date.now() });
    }
  }, [view, focusName, focusLine, focusNonce]);

  // Back and Forward: the same card selected and the same scroll position.
  useEffect(() => {
    if (!restore) return;
    if (restore.selection && byName.has(restore.selection)) select({ kind: "fn", id: restore.selection }, "history");
    else select(null, "history");
    let n = 0;
    const apply = () => {
      if (leftRef.current) leftRef.current.scrollTop = restore.scroll;
      if (++n < 4) requestAnimationFrame(apply);
    };
    requestAnimationFrame(apply);
  }, [restoreNonce]);

  // ---------- go to definition ----------
  const cardOf = useCallback(
    (name: string) => {
      const c = byName.get(name);
      return c ? { desc: c.summary?.desc ?? c.doc, start: c.start, end: c.end } : null;
    },
    [byName],
  );
  const peekFor = useCallback(
    (name: string, target: SymbolTarget | null): SymbolPeek => ({
      kind: "symbol",
      name,
      target: target ?? idx.get(name) ?? null,
      idx,
      langLabel: view.langLabel,
      viewPath: path,
      card: cardOf(name),
      cardOf,
      onGoTo: (n, t) => goToRef.current(n, t ?? null),
    }),
    [idx, view.langLabel, path, cardOf],
  );

  /** Focus a function card, open its code and scroll to it. */
  const revealCard = useCallback(
    (name: string) => {
      setOpenCode((s) => (s.has(name) ? s : new Set(s).add(name)));
      select({ kind: "fn", id: name }, "code");
      requestAnimationFrame(() => scrollCard(name));
    },
    [select, scrollCard],
  );

  const goTo = useCallback(
    (name: string, target: SymbolTarget | null, anchor?: Element | null) => {
      peek.close();
      const t = target ?? idx.get(name) ?? null;
      if (byName.has(name) && (!t || t.origin === "local")) {
        onPushHistory();
        revealCard(name);
        return;
      }
      if (typeNames.has(name) || (t?.origin === "local" && t.path === path)) {
        onPushHistory();
        setTypesOpen(true);
        setTypeFocus({ name, nonce: Date.now() });
        return;
      }
      if (t && (t.origin === "imported" || t.origin === "local") && t.path) {
        onOpenFile(t.path, { symbol: name, line: t.start || null });
        return;
      }
      if (t && t.origin === "external" && anchor) peek.show(peekFor(name, t), anchor.getBoundingClientRect(), true);
    },
    [peek, idx, byName, typeNames, path, onPushHistory, revealCard, onOpenFile, peekFor],
  );
  const goToRef = useRef(goTo);
  goToRef.current = goTo;

  const links = useMemo<TypeLinkHandlers>(
    () => ({
      idx,
      peekFor: (name, target) => peekFor(name, target),
      onType: (name, target, el) => goToRef.current(name, target, el),
    }),
    [idx, peekFor],
  );

  // Keyboard: Esc clears, F focuses the filter, 1 and 2 pick the level.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.closest("input, textarea, select, .monaco-editor, [contenteditable]");
      if (e.key === "Escape") {
        if (t === filterRef.current && q) return;
        if (document.querySelector(".search-pop, .iso-peek, .menu-pop")) return;
        select(null, "list");
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const d = detailForKey(e.key);
      if (d) {
        e.preventDefault();
        setPrefs({ detail: d });
        return;
      }
      if (e.key === "f") {
        e.preventDefault();
        filterRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [select, q]);

  const toggleIn = (set: React.Dispatch<React.SetStateAction<Set<string>>>) => (name: string) =>
    set((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });
  const toggleCode = useCallback(toggleIn(setOpenCode), []);
  const toggleImports = useCallback(toggleIn(setImportsOf), []);
  const onMoreParams = useCallback((name: string) => setMoreParams((s) => new Set(s).add(name)), []);

  const onHeader = useCallback(
    (name: string, cmd: boolean) => {
      if (cmd) {
        onPushHistory();
        revealCard(name);
      } else select(sel && sel.kind === "fn" && sel.id === name ? null : { kind: "fn", id: name }, "list");
    },
    [select, sel, revealCard, onPushHistory],
  );
  const onTarget = useCallback(
    (t: Target, cmd: boolean) => {
      if (!cmd) select(t, "chip");
      else goToRef.current(t.id, idx.get(t.id) ?? null);
    },
    [select, idx],
  );
  /** A call between two cards: open the caller's code at the calling line, and focus the other. */
  const onCallLine = useCallback(
    (caller: string, line: number, other: string) => {
      onPushHistory();
      setOpenCode((s) => (s.has(caller) ? s : new Set(s).add(caller)));
      setCodeStep((c) => ({ card: caller, line, nonce: (c?.nonce ?? 0) + 1 }));
      setSel({ kind: "fn", id: other });
      setHover(null);
    },
    [onPushHistory],
  );
  const onShowUses = useCallback((name: string) => {
    setTab("around");
    setUsesFocus((f) => ({ name, nonce: (f?.nonce ?? 0) + 1 }));
  }, []);
  const openFileCb = useCallback((p: string, line?: number | null) => onOpenFile(p, { line }), [onOpenFile]);
  /** A symbol named in the neighbourhood: its card, its type, or its line. */
  const onSymbol = useCallback(
    (name: string, line: number) => {
      if (byName.has(name)) select({ kind: "fn", id: name }, "chip");
      else if (typeNames.has(name)) {
        setTypesOpen(true);
        setTypeFocus({ name, nonce: Date.now() });
      } else if (line) revealLine(line);
    },
    [byName, typeNames, select, revealLine],
  );

  const codeContext = useMemo<CodeContext>(
    () => ({
      path,
      cards: new Map(cards.map((c) => [c.name, { name: c.name, start: c.start, end: c.end, desc: c.summary?.desc ?? c.doc }])),
      syms: new Map(
        [...syms.entries()].map(([n, s]) => [n, { name: n, label: s.label, from: s.module.id, member: s.sym.member, receiver: s.sym.member ? s.label.split(".")[0] : null, typeOnly: s.sym.typeOnly }]),
      ),
      types: new Map(view.types.map((t) => [t.name, { name: t.name, start: t.start, end: t.end, desc: t.summary ?? t.doc }])),
      targets: idx,
      onGoTo: (name) => goToRef.current(name, null),
      onJumpToCard: (name) => select({ kind: "fn", id: name }, "code"),
      onSymbol: (name) => select({ kind: "sym", id: name }, "code"),
      onHoverName: (name, rect) => peek.hoverAt(name ? (peekFor(name, null) as PeekSubject) : null, rect),
    }),
    [path, cards, syms, view.types, idx, select, peek, peekFor],
  );
  const cardContexts = useMemo(() => new Map(cards.map((c) => [c.name, { ...codeContext, self: c.name }])), [cards, codeContext]);

  const nDeps = S ? S.deps.size : 0;
  const nUsers = S ? S.users.size : 0;
  const selFn = sel?.kind === "fn" ? sel.id : null;

  return (
    <div className="workbench">
      <FileHeader view={view} />
      <div className="main" ref={mainRef} style={{ ["--left" as string]: split + "%" }}>
        <div className="pane-left" ref={leftRef}>
          <div className="inner">
            <Overview view={view} prefs={prefs} onOpenAi={onOpenAi} ai={ai} onSummarize={onSummarize} />

            <div className="toolbar" role="toolbar" aria-label="List controls" ref={toolbarRef}>
              <input ref={filterRef} className="search" type="search" placeholder="Filter functions (f)" aria-label="Filter functions" value={q} onChange={(e) => setQ(e.target.value)} />
              <Seg
                label="Detail"
                value={detail}
                onChange={(d: Detail) => setPrefs({ detail: d })}
                options={[
                  ["glance", "List", "One row per function (1)"],
                  ["read", "Cards", "Who calls it, its signature and what it calls (2)"],
                ]}
              />
              <Menu
                label={order === "role" ? "By use" : "File order"}
                ariaLabel="Order"
                align="left"
                items={[
                  { kind: "radio", label: "By use", checked: order === "role", onSelect: () => setOrder("role") },
                  { kind: "radio", label: "File order", checked: order === "file", onSelect: () => setOrder("file") },
                  { kind: "sep" },
                  {
                    kind: "action",
                    label: allOpen ? "Hide all code" : "Show all code",
                    onSelect: () => {
                      const next = !allOpen;
                      setAllOpen(next);
                      setOpenCode(next ? new Set(cards.map((c) => c.name)) : new Set());
                      if (next) setPrefs({ detail: "read" });
                    },
                  },
                ]}
              />
              {sel && (
                <div className="focusbar">
                  <span>
                    Focused on <code>{sel.kind === "sym" ? (syms.get(sel.id)?.label ?? sel.id) : sel.id}</code> · <span className="fb-dep">calls {nDeps} here</span> · <span className="fb-user">{sel.kind === "sym" ? `used by ${nUsers}` : `called by ${nUsers} here`}</span>
                  </span>
                  <button type="button" className="iso-btn quiet" onClick={() => select(null, "list")}>
                    Clear (Esc)
                  </button>
                </div>
              )}
            </div>

            {!prefs.hintSeen && (
              <div className="hint-strip" role="note">
                <span>Hover a type to see its definition. Click to go there, ⌘-click anything to open its definition, ⌘[ to come back. Hold ⌘ to see every link.</span>
                <button type="button" className="iso-btn quiet" onClick={() => setPrefs({ hintSeen: true })}>
                  Got it
                </button>
              </div>
            )}

            {cards.length === 0 && <p className="muted empty-note">No functions in this file. Its types and imports are listed below.</p>}
            {query && matches.size === 0 && (
              <p className="muted empty-note">
                No function matches “{q}”.{" "}
                <button type="button" className="iso-btn quiet" onClick={() => setQ("")}>
                  Clear filter (Esc)
                </button>
              </p>
            )}
            {groups.map((g) => {
              const visible = g.cards.filter((c) => matches.has(c.name));
              return (
                <section className={`group group-${detail}`} key={g.role} hidden={visible.length === 0}>
                  <div className="group-h">
                    <h2>{g.title}</h2>
                    <span>
                      {g.cards.length} · {g.subtitle}
                    </span>
                  </div>
                  {g.cards.map((c) => (
                    <FunctionCard
                      key={c.name}
                      card={c}
                      path={path}
                      state={cardState(c.name, sel, S)}
                      hidden={!matches.has(c.name)}
                      detail={detail}
                      codeOpen={openCode.has(c.name)}
                      syms={syms}
                      codeContext={cardContexts.get(c.name)!}
                      links={links}
                      calls={rels.calls.get(c.name) ?? NO_RELS}
                      callers={rels.callers.get(c.name) ?? NO_RELS}
                      use={uses.get(c.qualifiedName)}
                      importsOpen={importsOf.has(c.name)}
                      allParams={moreParams.has(c.name)}
                      stepLine={codeStep && codeStep.card === c.name ? codeStep.line : null}
                      stepNonce={codeStep && codeStep.card === c.name ? codeStep.nonce : 0}
                      onToggleCode={toggleCode}
                      onToggleImports={toggleImports}
                      onMoreParams={onMoreParams}
                      onHeader={onHeader}
                      onTarget={onTarget}
                      onCallLine={onCallLine}
                      onPreview={setHover}
                      onOpenFile={openFileCb}
                      onOpenStory={onOpenStory}
                      onShowUses={onShowUses}
                    />
                  ))}
                </section>
              );
            })}

            {(detail !== "glance" || cards.length === 0) && (
              <>
                <LocalTypes view={view} context={codeContext} open={typesOpen} onToggle={setTypesOpen} focus={typeFocus} />
                <Imports view={view} context={codeContext} open={importsOpen} onToggle={setImportsOpen} onOpenFile={(p) => onOpenFile(p)} onTarget={(t) => select(t, "chip")} />
              </>
            )}
          </div>
        </div>

        <Splitter target={mainRef} />

        <div className="pane-right">
          <div className="rbar">
            <div className="tabs" role="tablist" aria-label="Beside the cards">
              <button type="button" role="tab" aria-selected={tab === "around"} onClick={() => setTab("around")} title="What it is for, who uses it, what it depends on">
                Neighbourhood
              </button>
              <button type="button" role="tab" aria-selected={tab === "code"} onClick={() => setTab("code")} title="The whole file">
                Code
              </button>
            </div>
            <span className="rbar-note" title="Calls are possible calls read from the source, the same ones each function's story shows.">
              {tab === "around" ? "Read from the code. No model wrote this." : `${view.name}, ${plural(view.lines, "line")}`}
            </span>
          </div>
          <div className="stage">
            <div className="nb-scroll" hidden={tab !== "around"}>
              <Neighbourhood
                view={view}
                focus={usesFocus}
                onOpenFile={onOpenFile}
                onReveal={revealLine}
                onSymbol={onSymbol}
                inside={<Inside cards={cards} links={view.links} users={users} sel={selFn} hover={hover} onSelect={(n) => select(n ? { kind: "fn", id: n } : null, "graph")} onHover={setHover} onCallLine={onCallLine} />}
              />
            </div>
            {tab === "code" && (
              <div className="whole-file">
                <CodeView key={path} path={path} fit={false} context={codeContext} stepLine={reveal?.line ?? null} stepNonce={reveal?.nonce ?? 0} ariaLabel={`${view.name}, whole file`} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Model text about the file, when there is some, and the line that says whether summaries are on. */
function Overview({ view, prefs, onOpenAi, ai, onSummarize }: { view: FileView; prefs: ReturnType<typeof getPrefs>; onOpenAi(): void; ai: FileAi; onSummarize(): void }) {
  const [more, setMore] = useState(false);
  const aiLine = ai.kind !== "none" && !(ai.kind === "off" && prefs.aiNoticeHidden);
  if (!view.overview && !aiLine) return null;
  return (
    <section className={`overview${view.overview ? "" : " overview-quiet"}`} aria-labelledby="ov-h">
      {view.overview && (
        <>
          <Eyebrow id="ov-h">What this file does</Eyebrow>
          <p className={!more ? "clamp3" : undefined}>
            <RichText text={view.overview.text} />
            <AiMark model={view.overview.model} />
          </p>
          {!more && (
            <button type="button" className="link-quiet" onClick={() => setMore(true)}>
              More
            </button>
          )}
        </>
      )}
      {aiLine && <AiLine ai={ai} hidden={prefs.aiNoticeHidden} onOpenAi={onOpenAi} onSummarize={onSummarize} id={view.overview ? undefined : "ov-h"} />}
    </section>
  );
}

function LocalTypes({ view, context, open, onToggle, focus }: { view: FileView; context: CodeContext; open: boolean; onToggle(o: boolean): void; focus: { name: string; nonce: number } | null }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focus) return;
    requestAnimationFrame(() => {
      const el = ref.current?.querySelector<HTMLElement>(`[data-type="${CSS.escape(focus.name)}"]`);
      el?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    });
  }, [focus]);
  if (!view.types.length) return null;
  return (
    <details className="misc" open={open} ref={ref} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
      <summary>
        Local types<span>{plural(view.types.length, "declaration")}</span>
      </summary>
      <div className="tlist">
        {view.types.map((t) => (
          <div key={t.id} data-type={t.name} className={focus?.name === t.name ? "type-focus" : undefined}>
            <p>
              <code className="iso-fname">{t.name}</code> <span className="iso-lines">{lineRange(t.start, t.end)}</span>
              {t.exported && <span className="iso-pill">export</span>}
              <br />
              {t.summary ?? t.doc ?? null}
            </p>
            {open && <CodeView path={view.path} start={t.start} end={t.end} fit context={context} stepLine={focus?.name === t.name ? t.start : null} stepNonce={focus?.name === t.name ? focus.nonce : 0} ariaLabel={`Code of ${t.name}`} />}
          </div>
        ))}
      </div>
    </details>
  );
}

function Imports({ view, context, open, onToggle, onOpenFile, onTarget }: { view: FileView; context: CodeContext; open: boolean; onToggle(o: boolean): void; onOpenFile(p: string): void; onTarget(t: Target): void }) {
  if (!view.modules.length) return null;
  const r = view.importsRange;
  return (
    <details className="misc" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
      <summary>
        Imports<span>{r ? `lines ${r.start}–${r.end}` : plural(view.modules.length, "module")}</span>
      </summary>
      <div className="tlist">
        <ul className="imports">
          {view.modules.map((m) => (
            <li key={m.id}>
              {m.resolved ? (
                <button type="button" className="pathlink" onClick={() => onOpenFile(m.resolved!)}>
                  {m.id}
                </button>
              ) : (
                <code className={isRuntimeModule(m) ? "muted" : "ext"}>{m.id}</code>
              )}
              <span className="caption">{isRuntimeModule(m) ? "parameter, not an import" : m.external ? "outside the repo" : m.resolved ? `→ ${m.resolved}` : "unresolved"}</span>
              <span className="chips">
                {m.symbols.map((s) => (
                  <button key={s.name} type="button" className={`iso-chip iso-chip-ext${s.typeOnly ? " iso-chip-type" : ""}`} onClick={() => onTarget({ kind: "sym", id: s.name })}>
                    {s.member ? "." : ""}
                    {s.name}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
        {open && r && <CodeView path={view.path} start={r.start} end={r.end} fit context={context} ariaLabel="Import block" />}
      </div>
    </details>
  );
}
