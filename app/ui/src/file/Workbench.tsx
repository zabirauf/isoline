// The file page for languages whose calls are followed. The large pane is the map one level
// further in (who uses the file, how its functions call each other, what it uses) or its code.
// The panel says what the file is and lists its functions; one opens in place, and "See what
// happens when it runs" goes on to its flow.
import type { FileAi } from "../lib/aiRuns";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FileView } from "../ipc/bindings/FileView";
import type { SymbolTarget } from "../ipc/bindings/SymbolTarget";
import { asRead, groupCards, isRuntimeModule, relations, searchText, symbolIndex, usesByName, type Order, type Rel } from "../lib/cards";
import { cardState, focusSets, type Target } from "../lib/focus";
import { lineRange, plural } from "../lib/format";
import { scrollBack, useKeep, type Slot } from "../lib/kept";
import { indexTargets } from "../lib/sig";
import { prefersReducedMotion } from "../lib/theme";
import type { CodeContext } from "../editor/EditorHost";
import { CodeView } from "../editor/CodeView";
import { Icon } from "../components/Icon";
import { Seg } from "../components/ui";
import { SideSplit, useSide } from "../story/SideSplit";
import { Menu } from "../components/Menu";
import { usePeek, type PeekSubject, type SymbolPeek } from "../components/Peek";
import { FileAbout } from "./FileAbout";
import { FunctionCard } from "./FunctionCard";
import { Inside } from "./Inside";
import { Neighbourhood } from "./Neighbourhood";
import type { TypeLinkHandlers } from "./Signature";
import "./file.css";

export interface WorkbenchProps {
  view: FileView;
  slot: Slot;
  /** A symbol to open with the file (from search, a link or go to definition). */
  focusName?: string | null;
  focusLine?: number | null;
  /** Changes when the place that is already shown is asked for again. */
  nudge: number;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  /** What happens when a function runs, across files. */
  onOpenFlow(path: string, unit: string): void;
  onOpenAi(): void;
  ai: FileAi;
  /** Have this file described now. */
  onSummarize(): void;
}

/** How the page looked when it was left. */
interface Kept {
  sel: Target | null;
  tab: Tab;
  line: number | null;
  allOpen: boolean;
  code: string[];
  q: string;
  order: Order;
  types: boolean;
  imports: boolean;
  scroll: [number, number];
}

/** The large pane: the map around and inside the file, or its code. */
type Tab = "around" | "code";

const NO_RELS: Rel[] = [];

export function Workbench({ view: sent, slot, focusName, focusLine, nudge, onOpenFile, onOpenFlow, onOpenAi, ai, onSummarize }: WorkbenchProps) {
  const view = useMemo(() => asRead(sent), [sent]);
  const path = view.path;
  const cards = view.functions;
  const peek = usePeek();
  const [sel, setSel] = useState<Target | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [order, setOrder] = useState<Order>("role");
  const [q, setQ] = useState("");
  const [openCode, setOpenCode] = useState<Set<string>>(new Set());
  const [allOpen, setAllOpen] = useState(false);
  const [importsOf, setImportsOf] = useState<Set<string>>(new Set());
  const [moreParams, setMoreParams] = useState<Set<string>>(new Set());
  const [typesOpen, setTypesOpen] = useState(cards.length === 0);
  const [importsOpen, setImportsOpen] = useState(false);
  const [typeFocus, setTypeFocus] = useState<{ name: string; nonce: number } | null>(null);
  const [tab, setTab] = useState<Tab>("around");
  const [reveal, setReveal] = useState<{ line: number; nonce: number } | null>(null);
  const [usesFocus, setUsesFocus] = useState<{ name: string; nonce: number } | null>(null);
  const seenNudge = useRef(nudge);
  const listRef = useRef<HTMLElement>(null);
  const aroundRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const side = useSide(page, "isoline.file.side", 40);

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

  useKeep(slot, (): Kept => ({ sel, tab, line: tab === "code" ? (reveal?.line ?? null) : null, allOpen, code: [...openCode], q, order, types: typesOpen, imports: importsOpen, scroll: [listRef.current?.scrollTop ?? 0, aroundRef.current?.scrollTop ?? 0] }));

  const scrollCard = useCallback((name: string) => {
    const el = document.getElementById(`card-${name}`);
    if (!el || !listRef.current) return;
    el.style.scrollMarginTop = (toolbarRef.current?.offsetHeight ?? 0) + 12 + "px";
    el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  }, []);

  /** Show a line of this file in the code pane. */
  const revealLine = useCallback((line: number) => {
    setTab("code");
    setReveal((r) => ({ line, nonce: (r?.nonce ?? 0) + 1 }));
  }, []);

  const select = useCallback(
    (t: Target | null, from: "graph" | "chip" | "list" | "code") => {
      setSel(t);
      setHover(null);
      if (!t) return;
      if (t.kind === "fn") {
        // The code pane follows the selection: the function is shown where it starts.
        const start = byName.get(t.id)?.start;
        if (start) setReveal((r) => ({ line: start, nonce: (r?.nonce ?? 0) + 1 }));
        if (from !== "list") requestAnimationFrame(() => scrollCard(t.id));
      } else {
        const first = groups.flatMap((g) => g.cards).find((f) => f.uses.includes(t.id) || f.typeUses.includes(t.id));
        if (first && from !== "list") requestAnimationFrame(() => scrollCard(first.name));
      }
    },
    [scrollCard, groups, byName],
  );

  // A visit starts here: as it was left, or at the symbol or line that was asked for. A line is
  // shown in the code: that line is the evidence. The page stays mounted from one place in this
  // file to the next.
  useEffect(() => {
    const k = nudge === seenNudge.current ? (slot.kept as Kept | null) : null;
    seenNudge.current = nudge;
    if (k) {
      setSel(k.sel);
      setTab(k.tab);
      if (k.line) setReveal((r) => ({ line: k.line!, nonce: (r?.nonce ?? 0) + 1 }));
      setAllOpen(k.allOpen);
      setOpenCode(new Set(k.code));
      setQ(k.q);
      setOrder(k.order);
      setTypesOpen(k.types);
      setImportsOpen(k.imports);
      requestAnimationFrame(() => {
        scrollBack(listRef.current, k.scroll[0]);
        scrollBack(aroundRef.current, k.scroll[1]);
      });
      return;
    }
    if (!focusName && !focusLine) return;
    setQ("");
    const card = (focusName && byName.get(focusName)) || cards.find((c) => c.qualifiedName === focusName) || cards.find((c) => focusLine && c.start <= focusLine && focusLine <= c.end);
    if (card) select({ kind: "fn", id: card.name }, "chip");
    else if (focusName && typeNames.has(focusName)) {
      setTypesOpen(true);
      setTypeFocus({ name: focusName, nonce: Date.now() });
    }
    const line = focusLine ?? card?.start;
    if (line) revealLine(line);
  }, [slot.id, nudge]);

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

  const goTo = useCallback(
    (name: string, target: SymbolTarget | null, anchor?: Element | null) => {
      peek.close();
      const t = target ?? idx.get(name) ?? null;
      if (byName.has(name) && (!t || t.origin === "local")) {
        onOpenFile(path, { symbol: name });
        return;
      }
      if (typeNames.has(name) || (t?.origin === "local" && t.path === path)) {
        onOpenFile(path, { symbol: name, line: t?.start || view.types.find((x) => x.name === name)?.start || null });
        return;
      }
      if (t && (t.origin === "imported" || t.origin === "local") && t.path) {
        onOpenFile(t.path, { symbol: name, line: t.start || null });
        return;
      }
      if (t && t.origin === "external" && anchor) peek.show(peekFor(name, t), anchor.getBoundingClientRect(), true);
    },
    [peek, idx, byName, typeNames, path, view, onOpenFile, peekFor],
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

  // Esc closes what is open; f goes to the filter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.closest("input, textarea, select, .monaco-editor, [contenteditable], .term-panel");
      if (typing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || t.closest("[role=dialog], dialog")) return;
      if (e.key === "Escape") {
        if (!document.querySelector(".search-pop, .iso-peek, .menu-pop, .popover")) select(null, "list");
      } else if (e.key === "f") {
        e.preventDefault();
        filterRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [select]);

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
      if (cmd) toggleCode(name);
      if (cmd || !(sel?.kind === "fn" && sel.id === name)) select({ kind: "fn", id: name }, "list");
      else select(null, "list");
    },
    [select, sel, toggleCode],
  );
  const onTarget = useCallback(
    (t: Target, cmd: boolean) => {
      if (!cmd) select(t, "chip");
      else goToRef.current(t.id, idx.get(t.id) ?? null);
    },
    [select, idx],
  );
  /** A call between two functions: the calling line in the code, and the other one opened. */
  const onCallLine = useCallback(
    (_caller: string, line: number, other: string) => {
      select({ kind: "fn", id: other }, "chip");
      revealLine(line);
    },
    [select, revealLine],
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

  const selFn = sel?.kind === "fn" ? sel.id : null;

  return (
    <div className={`split ${side.below ? "below" : "beside"}`} ref={page} style={side.style}>
      <div className="f-main">
        <div className="f-bar">
          <Seg
            label="Show"
            value={tab}
            onChange={setTab}
            options={[
              ["around", "Map", "Who uses this file, how its functions call each other, and what it uses"],
              ["code", "Code", "The whole file"],
            ]}
          />
          <span className="caption">{tab === "around" ? "Click a function to open it on the right." : "Hover a name for its definition, click it to go there."}</span>
        </div>
        <div className="stage">
          <div className="nb-scroll" hidden={tab !== "around"} ref={aroundRef}>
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

      <SideSplit side={side} label="Resize the panel" />

      <aside className="f-side" ref={listRef} aria-label="This file and its functions">
        <div className="side-sec">
          <FileAbout view={view} ai={ai} onOpenAi={onOpenAi} onSummarize={onSummarize} onReveal={revealLine} />
          {cards.length > 0 && (
            <div className="toolbar" role="toolbar" aria-label="Function list" ref={toolbarRef}>
              <div className="searchbox">
                <Icon name="search" />
                <input ref={filterRef} className="iso-search" type="text" placeholder={`Filter ${plural(cards.length, "function")}`} aria-label="Filter functions (f)" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), q ? setQ("") : e.currentTarget.blur())} />
              </div>
              <Menu
                bare
                label={<Icon name="more" />}
                ariaLabel="How the list looks"
                title="Order, and open all"
                items={[
                  { kind: "radio", label: "Used from outside first", checked: order === "role", onSelect: () => setOrder("role") },
                  { kind: "radio", label: "In the order of the file", checked: order === "file", onSelect: () => setOrder("file") },
                  { kind: "sep" },
                  { kind: "toggle", label: "Open every function", checked: allOpen, onSelect: () => setAllOpen(!allOpen) },
                ]}
              />
            </div>
          )}
          {cards.length === 0 && <p className="muted">No functions here. Its types and imports are below.</p>}
          {query && matches.size === 0 && (
            <p className="muted">
              No function matches “{q}”.{" "}
              <button type="button" className="link-quiet accentish" onClick={() => setQ("")}>
                Clear
              </button>
            </p>
          )}
          {groups.map((g) => {
            const visible = g.cards.filter((c) => matches.has(c.name));
            return (
              <section className="group" key={g.role} hidden={visible.length === 0}>
                <h3 title={g.subtitle}>
                  {g.title} <span>{g.cards.length}</span>
                </h3>
                {g.cards.map((c) => (
                  <FunctionCard
                    key={c.name}
                    card={c}
                    path={path}
                    state={cardState(c.name, sel, S)}
                    hidden={!matches.has(c.name)}
                    open={allOpen || selFn === c.name}
                    codeOpen={openCode.has(c.name)}
                    syms={syms}
                    codeContext={cardContexts.get(c.name)!}
                    links={links}
                    calls={rels.calls.get(c.name) ?? NO_RELS}
                    callers={rels.callers.get(c.name) ?? NO_RELS}
                    use={uses.get(c.qualifiedName)}
                    importsOpen={importsOf.has(c.name)}
                    allParams={moreParams.has(c.name)}
                    onToggleCode={toggleCode}
                    onToggleImports={toggleImports}
                    onMoreParams={onMoreParams}
                    onHeader={onHeader}
                    onTarget={onTarget}
                    onCallLine={onCallLine}
                    onPreview={setHover}
                    onOpenFile={openFileCb}
                    onOpenFlow={onOpenFlow}
                    onShowUses={onShowUses}
                  />
                ))}
              </section>
            );
          })}
          <LocalTypes view={view} context={codeContext} open={typesOpen} onToggle={setTypesOpen} focus={typeFocus} />
          <Imports view={view} context={codeContext} open={importsOpen} onToggle={setImportsOpen} onOpenFile={(p) => onOpenFile(p)} onTarget={(t) => select(t, "chip")} />
        </div>
      </aside>
    </div>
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
        Types<span>{plural(view.types.length, "declaration")}</span>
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
