// The map itself: one folder's parts as boxes in rows, with an SVG layer of links behind them.
// Boxes are real buttons: a click or Enter goes in, Space or the "i" shows details instead. At
// rest only each part's main link is drawn; the active box (hovered, focused or selected) shows
// all of its own, with the number of places at the far end.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeRest } from "../ipc/bindings/ScopeRest";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { Icon } from "../components/Icon";
import type { AiSays } from "../lib/aiTexts";
import { fmtInt, middleEllipsis, plural } from "../lib/format";
import { firstSentence } from "../lib/storyTree";
import { boxHolding, boxLine, fmtCompact, kindNoun, layoutScope, lowered, linkKey, linkKind, linkWeight, neighbour, relationsOf, mainLinks, routeLinks, usersOf, type Arrow, type MapLayout, type Rect, type Route } from "../lib/scopeMap";

export type LinkRef = { from: string; to: string };

/** Where a reader who comes back to a level left it. */
export interface Landing {
  box: string | null;
  scroll: number;
}

interface Props {
  view: ScopeView;
  /** The scrolling element, read when the level is left. */
  area: RefObject<HTMLDivElement | null>;
  landing: Landing | null;
  selected: string | null;
  link: LinkRef | null;
  /** Choosing the other end of a path from the selected box. */
  picking: boolean;
  /** Draw the links that go against the order. */
  back: boolean;
  /** Boxes that are drawn because the reader asked for them. */
  shown: string[];
  /** Text a model wrote about a part. */
  says(id: string): AiSays | null;
  /** Said at the foot of the map: still reading, or what went wrong. */
  note: ReactNode;
  /** Shows a part's details without going in. */
  onDetails(id: string | null): void;
  /** The pointer or the keyboard is on a part: it may be opened next. */
  onWarm(id: string): void;
  onBack(on: boolean): void;
  onOpen(box: ScopeBox): void;
  onOpenRest(part: ScopeRest): void;
  /** Opens every part without a box, by name. */
  onAllRest(): void;
  onLink(link: LinkRef): void;
  onPick(id: string): void;
  onOutside(path: string): void;
}

const MS = 260;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What a box says about its size. */
function sizeText(b: ScopeBox): string {
  return b.kind === "file" ? `${fmtCompact(b.lines)} lines` : `${fmtInt(b.files)} files · ${fmtCompact(b.lines)} lines`;
}

/** How a link reads: "uses", or "reaches … through commands" when no call or import joins the two. */
function linkSays(from: string, to: string, l: ScopeLink): string {
  const kind = linkKind(l);
  return kind ? `${from} reaches ${to} through ${plural(linkWeight(l), kindNoun(kind, 1), kindNoun(kind))}, not by a call` : `${from} uses ${to}: ${plural(linkWeight(l), "place")}`;
}

/** How much is inside: drawn as contour lines within the box's edge. */
const depthOf = (b: ScopeBox) => (b.kind === "file" ? 0 : b.files > 100 ? 3 : b.files > 10 ? 2 : 1);

export function ScopeMap({ view, area: areaRef, landing, selected, link, picking, back, shown, says: aiSays, note, onDetails, onWarm, onBack, onOpen, onOpenRest, onAllRest, onLink, onPick, onOutside }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [came, setCame] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = areaRef.current!;
    const read = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => (size ? lowered(layoutScope(view.boxes, view.links, size.w, size.h), size.h) : null), [view, size]);
  const byId = useMemo(() => new Map(view.boxes.map((b) => [b.id, b])), [view]);

  // A level opens out of the box it was in, and closes back into it.
  const prev = useRef<{ view: ScopeView; layout: MapLayout; scroll: number } | null>(null);
  useLayoutEffect(() => {
    if (!layout) return;
    const old = prev.current;
    const area = areaRef.current!;
    const box = landing?.box && layout.rects.has(landing.box) ? landing.box : null;
    if (!old && landing) {
      // Back from a file: the sheet closes into its box.
      area.scrollTop = landing.scroll;
      setCame(box);
      if (box) {
        stageRef.current?.querySelector<HTMLElement>(`[data-box="${CSS.escape(box)}"]`)?.focus({ preventScroll: true });
        if (!reducedMotion()) animate(undefined, layout.rects.get(box), landing.scroll);
      }
    } else if (old && old.view.path !== view.path) {
      const hadFocus = !document.activeElement || document.activeElement === document.body || area.contains(document.activeElement);
      const into = boxHolding(old.view, view.path);
      const from = into ? null : (box ?? boxHolding(view, old.view.path)?.id ?? null);
      setHover(null);
      moved.current = false;
      setCame(from);
      area.scrollTop = landing?.scroll ?? 0;
      const home = from ?? layout.lines[0]?.[0];
      if (hadFocus && home) stageRef.current?.querySelector<HTMLElement>(`[data-box="${CSS.escape(home)}"]`)?.focus({ preventScroll: true });
      if (!reducedMotion()) animate(into ? old.layout.rects.get(into.id) : undefined, from ? layout.rects.get(from) : undefined, into ? old.scroll : area.scrollTop);
    }
    prev.current = { view, layout, scroll: area.scrollTop };
  }, [view, layout]);

  const animate = (into: Rect | undefined, out: Rect | undefined, scroll: number) => {
    const stage = stageRef.current!;
    const ghost = ghostRef.current!;
    const W = stage.clientWidth;
    const H = areaRef.current!.clientHeight;
    const easing = "cubic-bezier(.2, .7, .2, 1)";
    const r = into ?? out;
    if (!r) {
      stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 });
      return;
    }
    const y = r.y - scroll;
    const small = { left: `${r.x}px`, top: `${y}px`, width: `${r.w}px`, height: `${r.h}px`, opacity: 1 };
    const full = { left: "0px", top: "0px", width: `${W}px`, height: `${H}px`, opacity: into ? 0 : 0.4 };
    ghost.animate(into ? [small, { ...full, opacity: 0.9, offset: 0.8 }, full] : [full, small, { ...small, opacity: 0 }], { duration: into ? MS : MS + 60, easing });
    stage.style.transformOrigin = "0 0";
    stage.animate(
      into
        ? [
            { transform: `translate(${r.x}px, ${y}px) scale(${r.w / W}, ${Math.max(r.h / H, 0.05)})`, opacity: 0 },
            { opacity: 0.15, offset: 0.35 },
            { transform: "none", opacity: 1 },
          ]
        : [{ transform: `translate(${-r.x * 0.35}px, ${-y * 0.35}px) scale(1.35)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: MS, easing },
    );
  };

  useEffect(() => {
    if (!came) return;
    const t = setTimeout(() => setCame(null), 1800);
    return () => clearTimeout(t);
  }, [came]);

  const active = selected && byId.has(selected) ? selected : link ? null : (hover ?? focused);
  const rel = useMemo(() => (active && byId.has(active) ? relationsOf(active, view.links) : null), [active, byId, view]);
  const drawn = useMemo((): ScopeLink[] => {
    if (link) return view.links.filter((l) => l.from === link.from && l.to === link.to);
    if (rel) return [...rel.uses, ...rel.usedBy];
    if (back) return view.links.filter((l) => l.upward);
    return mainLinks(view.boxes, view.links);
  }, [link, rel, back, view]);
  const routes = useMemo(() => (layout ? routeLinks(layout, drawn, link ? null : active) : []), [layout, drawn, link, active]);
  const users = useMemo(() => usersOf(view.links), [view]);
  /** Said on the box instead of drawn as many lines: most of the other parts use this one. */
  const shared = (id: string) => {
    const n = users.get(id) ?? 0;
    return !lit && view.boxes.length >= 5 && n >= 4 && n >= (view.boxes.length - 1) * 0.6 ? n : 0;
  };
  const maxW = useMemo(() => Math.max(1, ...view.links.map(linkWeight)), [view]);
  const lit = link ? new Set([link.from, link.to]) : rel ? rel.ids : back ? new Set(drawn.flatMap((l) => [l.from, l.to])) : null;
  // With a box selected, pointing at another one picks out the link between them.
  const picked = selected && hover && hover !== selected && rel?.ids.has(hover) ? hover : null;

  const tabStop = focused && byId.has(focused) ? focused : (selected ?? layout?.lines[0]?.[0] ?? null);
  const focusBox = useCallback((id: string) => stageRef.current?.querySelector<HTMLElement>(`[data-box="${CSS.escape(id)}"]`)?.focus(), []);
  const onKey = (e: React.KeyboardEvent, b: ScopeBox) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key.startsWith("Arrow") && layout) {
      const to = neighbour(layout, b.id, e.key as Arrow);
      e.preventDefault();
      if (to) focusBox(to);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (picking) onPick(b.id);
      else onOpen(b);
    } else if (e.key === " ") {
      e.preventDefault();
      onDetails(b.id === selected ? null : b.id);
    }
  };
  // Arrow keys work before anything has focus.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!e.key.startsWith("Arrow") || e.altKey || e.metaKey || e.ctrlKey || document.activeElement !== document.body || !tabStop) return;
      e.preventDefault();
      focusBox(tabStop);
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [tabStop, focusBox]);

  const linkOf = useMemo(() => new Map(drawn.map((l) => [linkKey(l.from, l.to), l])), [drawn]);
  const relClass = (r: Route) => (link ? "one" : active ? (r.from === active ? "uses" : "used") : back ? "back" : "");
  const nameOf = (id: string) => byId.get(id)?.name ?? id;
  const ups = useMemo(() => view.links.filter((l) => l.upward).length, [view]);
  const pointed = hover ?? focused;
  /** The box that offers its details: the pointer or the keyboard is on it. */
  const offer = !picking && pointed && layout?.rects.has(pointed) ? pointed : null;
  // A new level can put a box under a pointer that stays still: that is not pointing at it.
  const moved = useRef(true);
  const enter = (id: string) => {
    if (!moved.current) return;
    setHover(id);
    onWarm(id);
  };
  const leave = (id: string) => setHover((h) => (h === id ? null : h));

  return (
    <div className="smap">
      <Outside label="Used by" list={view.usedBy} dir={view.path} onOpen={onOutside} />
      <div
        className={`smap-area${picking ? " picking" : ""}`}
        ref={areaRef}
        onPointerMove={(e) => {
          if (moved.current) return;
          moved.current = true;
          const id = (e.target as Element).closest<HTMLElement>("[data-box]")?.dataset.box;
          if (id) enter(id);
        }}
        onScroll={(e) => prev.current && (prev.current.scroll = e.currentTarget.scrollTop)}
        onClick={(e) => !(e.target as Element).closest("button, .slink") && onDetails(null)}
      >
        <div className="smap-ghost" ref={ghostRef} aria-hidden="true" />
        <div className={`smap-stage d-${layout?.density ?? "full"}`} ref={stageRef} role="group" aria-label="Parts of this folder, in reading order" style={{ height: layout?.height }}>
          {layout && (
            <svg className="smap-links" width={layout.width} height={layout.height} aria-hidden="true">
              {routes.map((r) => {
                const l = linkOf.get(r.key);
                if (!l) return null;
                const quiet = picked && r.from !== picked && r.to !== picked;
                const s = r.tip.down ? -1 : 1;
                return (
                  <g key={r.key} className={`slink ${relClass(r)}${l.upward ? " up" : ""}${linkKind(l) ? " kind" : ""}${quiet ? " quiet" : ""}`} onClick={() => onLink({ from: r.from, to: r.to })}>
                    <title>{linkSays(nameOf(r.from), nameOf(r.to), l)}</title>
                    <path className="hit" d={r.d} />
                    <path className="ln" d={r.d} style={{ strokeWidth: 1 + 1.6 * Math.sqrt(linkWeight(l) / maxW) }} />
                    <path className="hd" d={`M${r.tip.x} ${r.tip.y}l-4 ${7 * s}h8z`} />
                  </g>
                );
              })}
            </svg>
          )}
          {layout &&
            layout.lines.flat().map((id) => {
              const b = byId.get(id)!;
              const r = layout.rects.get(id)!;
              // A long name is worth more than the number.
              const room = (used: number) => Math.floor((r.w - used) / (b.kind === "file" ? 7.8 : 7.9));
              const words = b.name.length <= room(104);
              const number = words || b.name.length <= room(76);
              const cls = ["sbox", `k-${b.kind}`, `depth-${depthOf(b)}`];
              // The smallest boxes have one line: the sentence goes beside the name where it fits.
              const small = layout.density === "small";
              const beside = small ? Math.floor((r.w - 150 - b.name.length * 7.5) / 6.2) : 0;
              // Its authors' words first, then a model's, then what it holds.
              const ai = b.doc ? null : aiSays(id);
              const says = ai ? { label: null, names: false, text: firstSentence(ai.text), source: `Written by AI (${ai.model})` } : boxLine(b, small ? beside : Math.floor((r.w - 30) / 6.6), layout.density === "full" ? 2 : 1);
              const inline = small && says !== null && beside >= 20;
              if (id === selected) cls.push("sel");
              if (id === came) cls.push("came");
              if (id === offer) cls.push("offer");
              if (lit && !lit.has(id)) cls.push("dim");
              if (rel && !link && active !== id) {
                // Used both ways: the border says which way is the stronger.
                const out = rel.uses.find((l) => l.to === id);
                const into = rel.usedBy.find((l) => l.from === id);
                if (out || into) cls.push((out ? linkWeight(out) : 0) >= (into ? linkWeight(into) : 0) ? "uses" : "used");
              }
              return (
                <button
                  key={id}
                  type="button"
                  data-box={id}
                  className={cls.join(" ")}
                  style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
                  tabIndex={id === tabStop ? 0 : -1}
                  aria-pressed={id === selected}
                  title={`${b.id}\n${b.doc ?? ai?.text ? (b.doc ?? ai?.text) + "\n" : ""}${sizeText(b)}${says ? `\n${says.source}` : ""}${shown.includes(id) ? "\nDrawn because you asked for it" : ""}`}
                  onPointerEnter={() => enter(id)}
                  onPointerLeave={() => leave(id)}
                  onFocus={(e) => {
                    if (!e.currentTarget.matches(":focus-visible")) return setFocused(null);
                    setFocused(id);
                    onWarm(id);
                  }}
                  onBlur={() => setFocused(null)}
                  onClick={(e) => (picking ? id !== selected && onPick(id) : e.shiftKey ? onDetails(id) : e.detail < 2 && onOpen(b))}
                  onKeyDown={(e) => onKey(e, b)}
                >
                  {shared(id) > 0 && <span className="shared">used by {shared(id)} parts</span>}
                  <span className="nm">
                    <span>{middleEllipsis(b.name, Math.max(8, room(number ? 0 : 38)))}</span>
                    {inline && (
                      <span className="inl">
                        {says.label && <span className="lbl">{says.label} </span>}
                        {says.text}
                      </span>
                    )}
                    <span className={number ? "sz" : "sr-only"}>
                      {fmtCompact(b.lines)}
                      <span className={words ? "" : "sr-only"}> lines</span>
                    </span>
                  </span>
                  {says && !small && (
                    <span className={`doc${says.label ? " made" : ""}`}>
                      {says.label && <span className="lbl">{says.label} </span>}
                      {ai && <span className="ai-mark">AI</span>}
                      {says.names ? <span className="syms">{says.text}</span> : says.text}
                    </span>
                  )}
                </button>
              );
            })}
          {offer && layout && (
            <button
              type="button"
              className="sinfo"
              tabIndex={-1}
              aria-label={`Details of ${nameOf(offer)}`}
              title="Details, without going in (Space)"
              style={{ left: layout.rects.get(offer)!.x + layout.rects.get(offer)!.w - 30, top: layout.rects.get(offer)!.y + 5 }}
              onPointerEnter={() => enter(offer)}
              onPointerLeave={() => leave(offer)}
              onClick={() => onDetails(offer)}
            >
              <Icon name="info" />
            </button>
          )}
          {layout?.apartY != null && (
            <div className="smap-apart" style={{ top: layout.apartY - 26 }}>
              No calls or imports found with the others
            </div>
          )}
          {layout &&
            !active &&
            !link &&
            routes.map((r) => {
              const l = linkOf.get(r.key);
              const kind = l && linkKind(l);
              if (!l || !kind) return null;
              // Just past the box the link leaves, where no other box is.
              const y = r.tail.y + (r.tail.down ? 15 : -15);
              return (
                <button key={r.key} type="button" tabIndex={-1} className="skind" style={{ left: r.tail.x, top: y }} onClick={() => onLink({ from: r.from, to: r.to })} title={`${linkSays(nameOf(r.from), nameOf(r.to), l)}. Show the lines.`}>
                  {kindNoun(kind)}
                </button>
              );
            })}
          {active &&
            routes.map((r) => {
              const l = linkOf.get(r.key);
              if (!l || (picked && r.from !== picked && r.to !== picked)) return null;
              // The number sits at the other box's end of the link.
              const at = r.from === active ? { x: r.tip.x, y: r.tip.y + (r.tip.down ? -15 : 15) } : { x: r.tail.x, y: r.tail.y + (r.tail.down ? 12 : -12) };
              const kind = linkKind(l);
              return (
                <button key={r.key} type="button" tabIndex={-1} className={`scount ${relClass(r)}`} style={{ left: at.x, top: at.y }} onClick={() => onLink({ from: r.from, to: r.to })} aria-label={`${linkSays(nameOf(r.from), nameOf(r.to), l)}. Show them.`} title="Show the lines">
                  {fmtCompact(linkWeight(l))}
                  {kind ? ` ${kindNoun(kind, linkWeight(l))}` : ""}
                </button>
              );
            })}
        </div>
      </div>
      <Rest view={view} selected={selected} onOpen={onOpenRest} onDetails={onDetails} onAll={onAllRest} />
      <Outside label="Uses" list={view.uses} dir={view.path} onOpen={onOutside} />
      <div className="mfoot">
        {picking && selected ? (
          <span className="say">Click the part you want to reach from {nameOf(selected)}. Esc stops.</span>
        ) : rel && active ? (
          <span className="say">
            <b>{nameOf(active)}</b>
            <i className="k-uses" /> uses {rel.uses.length} here
            <i className="k-used" /> used by {rel.usedBy.length}
          </span>
        ) : back ? (
          <span className="say">
            <i className="k-back" /> {ups === 1 ? "This link goes" : "These links go"} back up, against the reading order.
          </span>
        ) : (
          <span className="say">{view.links.length ? "Click a part to go in. Point at it to see everything it is linked to." : view.boxes.length > 1 && !note ? "Click a part to go in. No calls or imports join these parts." : "Click a part to go in."}</span>
        )}
        {note}
        {ups > 0 && !picking && (
          <button type="button" className="link-quiet accentish" aria-pressed={back} onClick={() => onBack(!back)}>
            {back ? "Show the main links again" : `Show ${plural(ups, "link")} that ${ups === 1 ? "goes" : "go"} back up`}
          </button>
        )}
      </div>
    </div>
  );
}

/** Names tried before the list is opened: one line of them, cut where the line ends. */
const REST_SHORT = 12;

/**
 * The parts of the folder that have no box: named, with their size, the most important first.
 * One line until it is opened, so that the map keeps its room. They act like boxes: a click goes
 * in, Space or a Shift-click shows details, where a part can be put on the map.
 */
function Rest({ view, selected, onOpen, onDetails, onAll }: { view: ScopeView; selected: string | null; onOpen(part: ScopeRest): void; onDetails(id: string | null): void; onAll(): void }) {
  const [open, setOpen] = useState(false);
  // Another folder, or a part was drawn as a box: the map gets its room back.
  useEffect(() => setOpen(false), [view.path, view.boxes.length]);
  if (!view.rest.length) return null;
  // The selected one stays in sight.
  const all = open || view.rest.findIndex((r) => r.id === selected) >= REST_SHORT;
  const list = all ? view.rest : view.rest.slice(0, REST_SHORT);
  const unnamed = view.restParts - view.rest.length;
  return (
    <div className={`smap-rest${all ? " open" : ""}`} aria-label="Smaller parts of this folder">
      <p title={`${plural(view.restFiles, "file")}, ${fmtInt(view.restLines)} lines`}>{plural(view.restParts, "smaller part")}</p>
      <div className="rests">
        {list.map((r) => (
          <span key={r.id} className={`rest k-${r.kind}${r.id === selected ? " sel" : ""}`}>
            <button
              type="button"
              data-rest={r.id}
              title={`${r.id}\n${r.kind === "file" ? "" : `${plural(r.files, "file")} · `}${fmtInt(r.lines)} lines`}
              onClick={(e) => (e.shiftKey ? onDetails(r.id) : onOpen(r))}
              onKeyDown={(e) => {
                if (e.key !== " ") return;
                e.preventDefault();
                onDetails(r.id === selected ? null : r.id);
              }}
            >
              {middleEllipsis(r.name, 28)}
            </button>
            {all && (
              <button type="button" className="rest-i" aria-label={`Details of ${r.name}`} title="Details, and put it on the map" onClick={() => onDetails(r.id === selected ? null : r.id)}>
                <Icon name="info" size={13} />
              </button>
            )}
          </span>
        ))}
        {all && unnamed > 0 && (
          <button type="button" className="link-quiet accentish" onClick={onAll}>
            and {fmtInt(unnamed)} more
          </button>
        )}
      </div>
      <button type="button" className="link-quiet accentish tog" aria-expanded={all} onClick={() => (all ? (setOpen(false), onDetails(null)) : setOpen(true))}>
        {all ? "Show fewer" : "Show all"}
      </button>
    </div>
  );
}

/** Folders outside this one that use it (above the map) or that it uses (below). */
function Outside({ label, list, onOpen }: { label: "Used by" | "Uses"; list: ScopeView["uses"]; dir: string; onOpen(path: string): void }) {
  if (!list.length) return null;
  return (
    <div className={`smap-out ${label === "Uses" ? "below" : "above"}`} aria-label={label === "Uses" ? "Outside this folder: used here" : "Outside this folder: users"}>
      <span className="caption">{label}</span>
      <span className="outs">
        {list.map((o) => (
          <button key={o.path} type="button" onClick={() => onOpen(o.path)} title={`${o.path}: ${plural(o.imports, "import")}`}>
            {o.name} <span>{fmtCompact(o.imports)}</span>
          </button>
        ))}
      </span>
    </div>
  );
}
