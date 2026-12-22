// The map itself: one folder's parts as boxes in rows, with an SVG layer of links behind them.
// Boxes are real buttons. At rest only each part's main link is drawn; the active box (hovered,
// focused or selected) shows all of its own, with the number of places at the far end.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ScopeBox } from "../ipc/bindings/ScopeBox";
import type { ScopeLink } from "../ipc/bindings/ScopeLink";
import type { ScopeRest } from "../ipc/bindings/ScopeRest";
import type { ScopeView } from "../ipc/bindings/ScopeView";
import { fmtInt, middleEllipsis, plural } from "../lib/format";
import { boxHolding, boxLine, fmtCompact, kindNoun, layoutScope, linkKey, linkKind, linkWeight, neighbour, relationsOf, mainLinks, routeLinks, usersOf, type Arrow, type MapLayout, type Rect, type Route } from "../lib/scopeMap";

export type LinkRef = { from: string; to: string };

interface Props {
  view: ScopeView;
  selected: string | null;
  link: LinkRef | null;
  /** Choosing the other end of a path from the selected box. */
  picking: boolean;
  /** Draw the links that go against the order. */
  back: boolean;
  /** Boxes that are drawn because the reader asked for them. */
  shown: string[];
  onSelect(id: string | null): void;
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

export function ScopeMap({ view, selected, link, picking, back, shown, onSelect, onOpen, onOpenRest, onAllRest, onLink, onPick, onOutside }: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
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

  const layout = useMemo(() => (size ? layoutScope(view.boxes, view.links, size.w, size.h) : null), [view, size]);
  const byId = useMemo(() => new Map(view.boxes.map((b) => [b.id, b])), [view]);
  const maxLines = useMemo(() => Math.max(1, ...view.boxes.map((b) => b.lines)), [view]);

  // A level opens out of the box it was in, and closes back into it.
  const prev = useRef<{ view: ScopeView; layout: MapLayout; scroll: number } | null>(null);
  useLayoutEffect(() => {
    if (!layout) return;
    const old = prev.current;
    const area = areaRef.current!;
    if (old && old.view.path !== view.path) {
      const hadFocus = !document.activeElement || document.activeElement === document.body || area.contains(document.activeElement);
      const into = boxHolding(old.view, view.path);
      const from = into ? null : boxHolding(view, old.view.path);
      setHover(null);
      setCame(from?.id ?? null);
      area.scrollTop = 0;
      const home = from?.id ?? layout.lines[0]?.[0];
      if (hadFocus && home) stageRef.current?.querySelector<HTMLElement>(`[data-box="${CSS.escape(home)}"]`)?.focus({ preventScroll: true });
      if (!reducedMotion()) animate(into ? old.layout.rects.get(into.id) : undefined, from ? layout.rects.get(from.id) : undefined, old.scroll);
    }
    prev.current = { view, layout, scroll: 0 };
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
    const y = r.y - (into ? scroll : 0);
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
    const t = setTimeout(() => setCame(null), 1400);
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

  return (
    <div className="smap">
      <Outside label="Used by" list={view.usedBy} dir={view.path} onOpen={onOutside} />
      <div
        className={`smap-area${picking ? " picking" : ""}`}
        ref={areaRef}
        onScroll={(e) => prev.current && (prev.current.scroll = e.currentTarget.scrollTop)}
        onClick={(e) => !(e.target as Element).closest("button, .slink") && onSelect(null)}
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
              // A long name is worth more than the number; the bar still shows the size.
              const room = (used: number) => Math.floor((r.w - used) / (b.kind === "file" ? 7.6 : 7.5));
              const words = b.name.length <= room(104);
              const number = words || b.name.length <= room(76);
              const cls = ["sbox", `k-${b.kind}`];
              // The smallest boxes have one line: the sentence goes beside the name where it fits.
              const small = layout.density === "small";
              const beside = small ? Math.floor((r.w - 150 - b.name.length * 7.5) / 6.2) : 0;
              const says = boxLine(b, small ? beside : Math.floor((r.w - 26) / 6.4), layout.density === "full" ? 2 : 1);
              const inline = small && says !== null && beside >= 20;
              if (id === selected) cls.push("sel");
              if (id === came) cls.push("came");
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
                  title={`${b.id}\n${b.doc ? b.doc + "\n" : ""}${sizeText(b)}${says ? `\n${says.source}` : ""}${shown.includes(id) ? "\nDrawn because you asked for it" : ""}`}
                  onPointerEnter={() => setHover(id)}
                  onPointerLeave={() => setHover((h) => (h === id ? null : h))}
                  onFocus={(e) => setFocused(e.currentTarget.matches(":focus-visible") ? id : null)}
                  onBlur={() => setFocused(null)}
                  onClick={() => (picking ? id !== selected && onPick(id) : onSelect(id))}
                  onDoubleClick={() => !picking && onOpen(b)}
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
                    {b.kind !== "file" && (
                      <span className="more" aria-hidden="true">
                        ›
                      </span>
                    )}
                  </span>
                  {says && !small && (
                    <span className={`doc${says.label ? " made" : ""}`}>
                      {says.label && <span className="lbl">{says.label} </span>}
                      {says.names ? <span className="syms">{says.text}</span> : says.text}
                    </span>
                  )}
                  <span className="track" aria-hidden="true">
                    <span style={{ width: `${Math.max(1.5, (b.lines / maxLines) * 100)}%` }} />
                  </span>
                </button>
              );
            })}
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
      <Rest view={view} selected={selected} onSelect={onSelect} onOpen={onOpenRest} onAll={onAllRest} />
      <Outside label="Uses" list={view.uses} dir={view.path} onOpen={onOutside} />
    </div>
  );
}

/** Names tried before the list is opened: one line of them, cut where the line ends. */
const REST_SHORT = 12;

/**
 * The parts of the folder that have no box: named, with their size, the most important first.
 * One line until it is opened, so that the map keeps its room. A click selects a part (the panel
 * then offers to draw it as a box), a double click opens it.
 */
function Rest({ view, selected, onSelect, onOpen, onAll }: { view: ScopeView; selected: string | null; onSelect(id: string | null): void; onOpen(part: ScopeRest): void; onAll(): void }) {
  const [open, setOpen] = useState(false);
  // Another folder, or a part was drawn as a box: the map gets its room back.
  useEffect(() => setOpen(false), [view.path, view.boxes.length]);
  if (!view.rest.length) return null;
  // The selected one stays in sight.
  const all = open || view.rest.findIndex((r) => r.id === selected) >= REST_SHORT;
  const list = all ? view.rest : view.rest.slice(0, REST_SHORT);
  const unnamed = view.restParts - view.rest.length;
  return (
    <div className={`smap-rest${all ? " open" : ""}`} aria-label="Parts of this folder without a box">
      <p className="caption">
        <span>
          Not drawn: {plural(view.restParts, "more part")}, {fmtCompact(view.restLines)} lines
        </span>
        {all && <span className="hint"> in {plural(view.restFiles, "file")}. Most important first. Their links are not drawn: select one to see them, or to draw it as a box.</span>}
      </p>
      <div className="rests">
        {list.map((r) => (
          <button key={r.id} type="button" data-rest={r.id} className={`rest k-${r.kind}`} aria-pressed={r.id === selected} title={`${r.id}\n${r.kind === "file" ? "" : `${plural(r.files, "file")} · `}${fmtInt(r.lines)} lines\nClick for more, double-click to open`} onClick={() => onSelect(r.id === selected ? null : r.id)} onDoubleClick={() => onOpen(r)}>
            <span className="n">{middleEllipsis(r.name, 28)}</span>
            <span className="sz">{fmtCompact(r.lines)}</span>
          </button>
        ))}
        {all && unnamed > 0 && (
          <button type="button" className="link-quiet accentish" onClick={onAll} title="Every part without a box, by name">
            and {fmtInt(unnamed)} smaller ones
          </button>
        )}
      </div>
      <button type="button" className="link-quiet accentish tog" aria-expanded={all} onClick={() => (all ? (setOpen(false), onSelect(null)) : setOpen(true))}>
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
