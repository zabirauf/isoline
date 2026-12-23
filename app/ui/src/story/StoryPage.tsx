// What happens when a function runs (a "story" in the code and the engine): its calls, drawn as a sequence, a data flow or an
// architecture. The three share the selection, the depth, and everything the reader changed.
import "./story.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../ipc/api";
import type { Diagram } from "../ipc/bindings/Diagram";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import type { Story } from "../ipc/bindings/Story";
import { AiMark, RichText, Seg } from "../components/ui";
import { Icon } from "../components/Icon";
import { useAiTexts } from "../lib/aiTexts";
import { useKeep, type Slot } from "../lib/kept";
import { Menu, type MenuItem } from "../components/Menu";
import { fmtInt, plural } from "../lib/format";
import { allPartIds, folderDepthFor, partIdOf, partNames, storeOf, packageOf, eachCall, describePart, type Grouping } from "../lib/storyParts";
import { callsToLoad, decodeChoices, edit, encodeChoices, NO_CHOICES, prune, redo, RUN, startUndo, undo, type Choices, type Drawing, type Edit, type Group, type Undoable } from "../lib/storyEdits";
import { buildTree, chain, firstSentence, lastName, ROOT, targetId, type SCall, type StoryTree, matchOf } from "../lib/storyTree";
import { chooseView, sequence, type Counts, type PlacedRow, type Row } from "../lib/storySeq";
import { mainCalls } from "../lib/storyPick";
import { architecture, carries, dataFlow, seenCalls, type GLink, type GNode, type SeenCall } from "../lib/storyGraph";
import { graphMermaid, REACH_WORD, sequenceMermaid } from "../lib/storyMermaid";
import { Sequence, reorder } from "./Sequence";
import { GraphView } from "./GraphView";
import { Inspector, type Subject } from "./Inspector";
import { SaveButton } from "./Saved";
import { download, graphFile, NOT_A_RUN, sequenceFile } from "./exportDrawing";
import { SideSplit, useSide } from "./SideSplit";

export interface StoryPageProps {
  /** Mounted once for each visit, so this does not change. */
  start: { path: string; unit: string; diagram?: Diagram | null };
  slot: Slot;
  onOpenFile(path: string, opts?: { line?: number | null; symbol?: string | null }): void;
  onOpenFlow(path: string, unit: string): void;
}

/** The page as it was left. The calls that were opened come with it, so nothing is asked again. */
interface Kept {
  data: Loaded | null;
  u: Undoable;
  drawing: Drawing;
  sel: Selection | null;
  type: string | null;
  showHidden: boolean;
  saved: Diagram | null;
  known: string[];
  zoom: number | null;
  scroll: { top: number; left: number };
}

/** Levels of calls asked for at once, and for a call opened in place. */
const DEPTH = 3;
const SPLICE_DEPTH = 2;
/** At most this many calls are loaded again when a saved diagram opens. */
const RELOAD_MAX = 40;
/** Boxes of a data flow before functions are gathered into types or files. */
const FLOW_MAX = 24;
/** Folders in the architecture before they are cut shorter: boxes take less room than columns. */
const ARCH_MAX = 14;
/** Folders it starts with; more levels are one click away. */
const ARCH_BOXES = 7;

/** `focus`: picked in a data flow or an architecture, where the rest steps back. */
type Selection = { t: "row"; id: string; focus?: boolean } | { t: "part"; id: string; fns: string[] } | { t: "link"; from: string; to: string; keys: string[]; drawing: Drawing };

interface Loaded {
  story: Story;
  splices: Map<string, Story>;
}

const GROUP_WORD: Record<Group, string> = { folder: "Folder", file: "File", class: "Type", function: "Function" };
const DRAWINGS: [Drawing, string, string][] = [
  ["sequence", "Sequence", "Who calls whom, in order"],
  ["dataflow", "Data flow", "What is passed, what comes back, and what is reached outside the repo"],
  ["architecture", "Architecture", "The folders and packages these calls cross"],
];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function StoryPage({ start: at, slot, onOpenFile, onOpenFlow }: StoryPageProps) {
  const [was] = useState(() => slot.kept as Kept | null);
  const [data, setData] = useState<Loaded | null>(was?.data ?? null);
  const [error, setError] = useState<string | null>(null);
  const [u, setU] = useState<Undoable>(() => was?.u ?? startUndo(NO_CHOICES));
  const [drawing, setDrawing] = useState<Drawing>(was?.drawing ?? at.diagram?.kind ?? "sequence");
  const [sel, setSel] = useState<Selection | null>(was?.sel ?? null);
  const [showHidden, setShowHidden] = useState(was?.showHidden ?? false);
  const [type, setType] = useState<string | null>(was?.type ?? null);
  const [zoom, setZoom] = useState<number | null>(was?.zoom ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState<Diagram | null>(was ? was.saved : (at.diagram ?? null));
  const [stale, setStale] = useState(false);
  const known = useRef<string[]>(was?.known ?? []);
  const page = useRef<HTMLElement>(null);
  const side = useSide(page);
  const run = useRef(0);
  const scroller = () => page.current?.querySelector(".sq, .sg");
  useKeep(slot, (): Kept => ({ data, u, drawing, sel, type, showHidden, saved, known: known.current, zoom, scroll: { top: scroller()?.scrollTop ?? 0, left: scroller()?.scrollLeft ?? 0 } }));

  // ---------- loading ----------
  const load = useCallback(async (path: string, unit: string, state: string | null, fresh: boolean) => {
    const mine = ++run.current;
    if (fresh) {
      setData(null);
      setSel(null);
      setType(null);
      setShowHidden(false);
      known.current = [];
    }
    setError(null);
    setNotice(null);
    setStale(false);
    try {
      const story = await api.getStory(path, unit, DEPTH);
      const splices = new Map<string, Story>();
      let choices = NO_CHOICES;
      let note: string | null = null;
      if (state !== null) {
        const read = decodeChoices(state);
        if (!read) note = "This diagram was saved by a newer version, so its choices could not be read. Here is the plain one.";
        else {
          let tree = buildTree(story, splices);
          let left = RELOAD_MAX;
          for (const key of callsToLoad(read)) {
            const c = tree.byKey.get(key);
            if (c?.t !== "call" || !c.more || !c.target || left-- <= 0) continue;
            const inner = await api.getStory(c.target.path, c.target.name, SPLICE_DEPTH).catch(() => null);
            if (run.current !== mine) return;
            if (inner) splices.set(key, inner);
            tree = buildTree(story, splices);
          }
          const plain = buildTree(story);
          const p = prune(read, tree, new Set([folderDepthFor(plain), folderDepthFor(plain, ARCH_MAX)].flatMap((d) => [...allPartIds(tree, d)])));
          choices = p.choices;
          known.current = choices.order;
          if (p.dropped) note = `${plural(p.dropped, "choice")} left out: the code they were about has changed or is gone.`;
        }
      }
      if (run.current !== mine) return;
      setData({ story, splices });
      setU(startUndo(choices));
      setNotice(note);
    } catch (e) {
      if (run.current === mine) setError(message(e));
    }
  }, []);

  useEffect(() => {
    if (!was?.data) return void load(at.path, at.unit, at.diagram?.state ?? null, true);
    // Shown as it was left. Has the code changed since?
    const before = JSON.stringify(was.data.story);
    let gone = false;
    api.getStory(at.path, at.unit, DEPTH).then(
      (now) => !gone && JSON.stringify(now) !== before && setStale(true),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [load]);

  // The base tree decides how folders are cut, so opening a call never renames the columns.
  const base = useMemo(() => (data ? buildTree(data.story) : null), [data?.story]);
  const tree = useMemo(() => (data ? buildTree(data.story, data.splices) : null), [data]);
  const folderDepth = useMemo(() => (base ? folderDepthFor(base) : 1), [base]);

  const paths = useMemo(() => {
    const s = new Set<string>();
    if (tree) {
      s.add(tree.root.target!.path);
      eachCall(tree.root.children, (c) => void (c.target && s.add(c.target.path)));
    }
    return s;
  }, [tree]);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void api
      .listen("files_changed", (changed) => {
        if (changed.some((x) => pathsRef.current.has(x))) setStale(true);
      })
      .then((f) => (gone ? f() : (off = f)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // ---------- the three drawings ----------
  const c = u.now;
  // The calls that matter in each function; null when the reader asked for every call.
  const baseMain = useMemo(() => (base && !c.all ? mainCalls(base) : null), [base, c.all]);
  const main = useMemo(() => (tree && !c.all ? mainCalls(tree) : null), [tree, c.all]);
  // Picked from the story as it first loaded, and kept while calls open.
  const view = useMemo(() => (base ? chooseView(base, { ...NO_CHOICES, levels: c.levels, group: c.group, packages: c.packages, foldSteps: c.foldSteps }, folderDepth, data!.story.depth, baseMain) : null), [base, baseMain, folderDepth, c.levels, c.group, c.packages, c.foldSteps]);
  const seq = useMemo(() => {
    if (!tree || !view) return null;
    const s = sequence({ tree, choices: c, grouping: view.grouping, levels: view.levels, foldSteps: view.foldSteps, known: c.order.length ? [...c.order, ...known.current.filter((x) => !c.order.includes(x))] : known.current, showHidden, main });
    known.current = [...known.current, ...s.parts.filter((x) => !known.current.includes(x))];
    return s;
  }, [tree, view, c, showHidden, main]);

  const graphs = useMemo((): Record<"dataflow" | "architecture", { grouping: Grouping; levels: number }> | null => {
    if (!base || !view) return null;
    const archDepth = folderDepthFor(base, ARCH_MAX);
    const mk = (group: Group, depth = folderDepth): Grouping => ({ group, folderDepth: depth, mergePackages: false });
    const calls = (group: Group, levels: number, depth?: number) => seenCalls(base, NO_CHOICES, mk(group, depth), levels, false, baseMain);
    const boxes = (group: Group, levels: number, depth?: number) => new Set([partIdOf(base.root.target!, mk(group, depth)), ...calls(group, levels, depth).filter((x) => x.call.target).map((x) => x.to)]).size;
    // Data flow: functions as boxes while there are few enough, or else what they belong to.
    const flowLevels = c.levels.dataflow ?? (boxes("function", 2) <= FLOW_MAX ? 2 : 1);
    const flow = c.group.dataflow ?? (["function", "class", "file"] as const).find((g) => boxes(g, flowLevels) <= FLOW_MAX) ?? "folder";
    // Architecture gathers calls into few boxes, so it looks as deep as still reads well.
    const archLevels = c.levels.architecture ?? ([3, 2, 1].map((l) => Math.min(l, base.story.depth)).find((l) => boxes("folder", l, archDepth) <= ARCH_BOXES) ?? 1);
    const arch = c.group.architecture ?? (["folder", "file", "class"] as const).find((g) => boxes(g, archLevels, archDepth) > 1) ?? "file";
    return { dataflow: { grouping: mk(flow), levels: flowLevels }, architecture: { grouping: { ...mk(arch, archDepth), mergePackages: c.packages === "together" }, levels: archLevels } };
  }, [base, baseMain, view, folderDepth, c.group, c.packages, c.levels]);
  const kind = drawing === "sequence" ? null : drawing;
  const grouping = kind ? graphs?.[kind].grouping : view?.grouping;
  const levels = (kind ? graphs?.[kind].levels : view?.levels) ?? 2;
  const [seen, smaller] = useMemo((): [SeenCall[], number] => {
    const left = { smaller: 0 };
    return [tree && grouping ? seenCalls(tree, c, grouping, levels, showHidden, main, left) : [], left.smaller];
  }, [tree, grouping, levels, c, showHidden, main]);
  const rootId = tree && grouping ? partIdOf(tree.root.target!, grouping) : "";

  const names = useMemo(() => {
    const ids = new Set<string>([rootId, ...(kind ? seen.flatMap((s) => (s.to ? [s.to] : [])) : (seq?.parts ?? []))]);
    return partNames([...ids], c.names);
  }, [kind, seq, seen, rootId, c.names]);
  const name = useCallback((id: string) => names.get(id) ?? c.names[id] ?? describePart(id).name, [names, c.names]);
  const build = useCallback((w: number) => (kind === "dataflow" ? dataFlow(tree!, seen, grouping!, name, w) : architecture(tree!, seen, grouping!, w, c.packages === "each")), [kind, tree, seen, grouping, name, c.packages]);

  // ---------- selection ----------
  const rows = seq?.rows ?? [];
  const selRow = useMemo((): Row | null => {
    if (sel?.t !== "row") return null;
    const hit = rows.find((r) => r.id === sel.id);
    if (hit) return hit;
    // Folded away: the run it is in, or the closest open caller.
    const key = sel.id.startsWith(RUN) ? sel.id.slice(RUN.length) : sel.id;
    const inRun = rows.find((r) => r.calls.some((x) => x.key === key));
    if (inRun) return inRun;
    const n = tree?.byKey.get(key);
    const up = n ? chain(n.t === "call" ? n : n.owner).reverse() : [];
    for (const x of up) {
      const r = rows.find((y) => y.calls.includes(x));
      if (r) return r;
    }
    return null;
  }, [sel, rows, tree]);

  const selCalls = useMemo((): SCall[] => {
    if (!tree || !sel) return [];
    if (sel.t === "row") return selRow?.k === "frame" || selRow?.k === "exit" ? [] : (selRow?.calls ?? []);
    if (sel.t === "link") return sel.keys.map((k) => tree.byKey.get(k)).filter((x): x is SCall => x?.t === "call");
    return seen.filter((s) => s.to === sel.id || s.from === sel.id || (s.call.target && sel.fns.includes(targetId(s.call.target)))).map((s) => s.call);
  }, [tree, sel, selRow, seen]);
  const selKeys = useMemo(() => new Set(selCalls.map((x) => x.key)), [selCalls]);
  const selTargets = useMemo(() => new Set(sel?.t === "part" ? sel.fns : selCalls.flatMap((x) => [x, x.parent].flatMap((y) => (y?.target ? [targetId(y.target)] : [])))), [sel, selCalls]);
  const wide = sel?.t === "part" || sel?.t === "link" || !!type || (sel?.t === "row" && !!sel.focus);

  const litCalls = useCallback((calls: SCall[]) => (type ? calls.some((x) => carries(x, type)) : calls.some((x) => selKeys.has(x.key))), [type, selKeys]);
  const litRow = useCallback((r: PlacedRow) => (type ? r.calls.length > 0 && r.k !== "frame" && litCalls(r.calls) : wide && r.k !== "frame" && litCalls(r.calls)), [type, wide, litCalls]);
  const litPart = useCallback((id: string) => sel?.t === "part" && (sel.id === id || (!!tree && !!view && sel.fns.some((f) => partHolds(id, f, tree, view.grouping)))), [sel, tree, view]);
  const litLink = useCallback((l: GLink) => litCalls(l.calls), [litCalls]);
  const litNode = useCallback((n: GNode) => !type && (sel?.t === "part" ? n.id === sel.id || (!n.id.startsWith("pk:") && n.targets.some((x) => selTargets.has(x))) : n.targets.some((x) => selTargets.has(x)) || selCalls.some((x) => !x.target && n.id === `pk:${packageOf(x)}`)), [type, sel, selTargets, selCalls]);

  const selectPart = useCallback(
    (id: string) => {
      setType(null);
      const fns = new Set<string>();
      if (tree && grouping) {
        if (partIdOf(tree.root.target!, grouping) === id) fns.add(targetId(tree.root.target!));
        for (const s of seen) if (s.to === id && s.call.target) fns.add(targetId(s.call.target));
      }
      setSel({ t: "part", id, fns: [...fns] });
      side.show();
    },
    [tree, grouping, seen, side.show],
  );
  const selectRow = useCallback((id: string) => {
    setType(null);
    setSel({ t: "row", id });
  }, []);
  const clear = useCallback(() => {
    setSel(null);
    setType(null);
  }, []);
  /** A call picked in one drawing stays picked in the next, without the rest stepping back. */
  const switchDrawing = useCallback((d: Drawing) => {
    setDrawing(d);
    setZoom(null);
    setSel((s) => (s?.t === "row" && s.focus ? { t: "row", id: s.id } : s));
  }, []);
  // Esc lets go of the selection wherever the keyboard is on the page. Menus and popovers take
  // the key before it gets here, and a text field keeps it.
  const picked = !!sel || !!type;
  useEffect(() => {
    if (!picked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable], .monaco-editor, .term-panel")) return;
      e.preventDefault();
      clear();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [picked, clear]);

  // ---------- edits ----------
  const doEdit = useCallback((e: Edit) => setU((x) => edit(x, e)), []);
  const toggle = useCallback(
    async (rowId: string, open?: boolean) => {
      const r = rows.find((x) => x.id === rowId);
      if (!r || !r.openable || r.k === "entry" || !tree) return;
      const want = open ?? !r.open;
      const x = r.call;
      if (r.id.startsWith(RUN) || r.k === "frame" || !want || !x || !x.more || !x.target) {
        doEdit({ t: "open", key: rowId, open: want });
        return;
      }
      setBusy(rowId);
      try {
        const inner = await api.getStory(x.target.path, x.target.name, SPLICE_DEPTH);
        setData((d) => (d && d.story === tree.story ? { ...d, splices: new Map(d.splices).set(x.key, inner) } : d));
        doEdit({ t: "open", key: rowId, open: true });
        if (!inner.items.length) setNotice(`${lastName(x.target.name)} makes no calls that the index can see.`);
      } catch (e) {
        setNotice(`Could not open ${lastName(x.target.name)}: ${message(e)}`);
      } finally {
        setBusy(null);
      }
    },
    [rows, tree, doEdit],
  );
  const setHide = useCallback((key: string, hide: boolean) => doEdit({ t: hide ? "hide" : "show", key }), [doEdit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || el.closest("input, textarea, [contenteditable], .monaco-editor, .term-panel")) return;
      e.preventDefault();
      setU(e.shiftKey ? redo : undo);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ---------- saving and exports ----------
  /** The choices with everything picked automatically written down, so a reopened diagram looks the same. */
  const pinned = useMemo((): Choices | null => {
    if (!view || !graphs) return null;
    return { ...c, levels: { sequence: view.levels, dataflow: graphs.dataflow.levels, architecture: graphs.architecture.levels }, foldSteps: view.foldSteps, group: { sequence: view.grouping.group, dataflow: graphs.dataflow.grouping.group, architecture: graphs.architecture.grouping.group }, order: seq ? seq.parts : c.order };
  }, [c, view, graphs, seq]);
  const rootName = data?.story.root.name ?? at.unit;
  const save = async (title: string, asNew: boolean) => {
    if (!pinned) return;
    const d: Diagram = { id: saved && !asNew ? saved.id : crypto.randomUUID(), title, kind: drawing, path: at.path, unit: at.unit, state: encodeChoices(pinned), updatedAt: Math.floor(Date.now() / 1000) };
    try {
      await api.saveDiagram(d);
      setSaved(d);
    } catch (e) {
      setNotice(`Could not save the diagram: ${message(e)}`);
    }
  };
  const dirty = !!saved && !!pinned && (saved.state !== encodeChoices(pinned) || saved.kind !== drawing);

  const title = saved?.title ?? `${rootName}, ${DRAWINGS.find((d) => d[0] === drawing)![1].toLowerCase()}`;
  const mermaid = () => {
    const caption = `${title}. ${NOT_A_RUN}`;
    return kind ? graphMermaid(build(page.current?.querySelector(".sg")?.clientWidth ?? 900), kind, name, caption) : sequenceMermaid(seq!, name, caption);
  };
  const svg = () => (kind ? graphFile(build(page.current?.querySelector(".sg")?.clientWidth ?? 900), kind, rootId, { title, name }) : sequenceFile(seq!, { title, name }, page.current?.querySelector(".sq")?.clientWidth ?? 900));
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied as ${what}.`);
    } catch {
      setNotice(`The clipboard is not available, so nothing was copied.`);
    }
  };
  useEffect(() => {
    if (!notice?.startsWith("Copied")) return;
    const t = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(t);
  }, [notice]);

  // ---------- what is selected, for the side pane ----------
  const subject = useMemo((): Subject | null => {
    if (!tree) return null;
    if (sel?.t === "part" && seq) {
      const isRoot = sel.id === rootId;
      const into = seen.filter((s) => s.to === sel.id).map((s) => s.call);
      return { t: "part", id: sel.id, calls: isRoot ? [tree.root, ...into] : into.length ? into : selCalls, index: seq.parts.indexOf(sel.id), count: seq.parts.length, folded: c.foldedParts.includes(sel.id), hidden: c.hiddenParts.includes(sel.id), canMove: drawing === "sequence" && seq.parts.includes(sel.id), canHide: !isRoot, canFold: !isRoot && !sel.id.startsWith("pk:") };
    }
    if (sel?.t === "link") return { t: "link", from: sel.from, to: sel.to, calls: selCalls };
    if (selRow?.block && selRow.k === "frame") return { t: "block", rowId: selRow.id, op: selRow.op, text: selRow.text, path: selRow.block.owner.target!.path, line: selRow.line, calls: selRow.calls, open: selRow.open };
    if (selRow?.k === "exit") {
      const b = tree.byKey.get(selRow.id);
      const owner = b?.t === "block" ? b.owner : ownerOf(tree, selRow.id);
      return { t: "exit", text: selRow.text, path: owner.target!.path, line: selRow.line };
    }
    if (selRow?.call) return { t: "call", call: selRow.call, calls: selRow.calls, rowId: selRow.id, openable: selRow.openable, open: selRow.open };
    return { t: "call", call: tree.root, calls: [tree.root], rowId: ROOT, openable: false, open: true };
  }, [tree, sel, selRow, selCalls, seq, seen, rootId, c.foldedParts, c.hiddenParts, drawing]);

  // What a model wrote about the start and about the step that is selected.
  const stepTarget = subject?.t === "call" ? subject.call.target : null;
  const texts = useAiTexts(useMemo(() => (data ? [at.path, stepTarget?.path ?? at.path] : []), [data, at.path, stepTarget?.path]));

  const hiddenCount = c.hidden.length + c.hiddenParts.length;
  const facts = useMemo(() => (tree ? reach(tree) : null), [tree]);
  const root = data?.story.root;
  const says = root && !root.doc ? texts.fn(at.path, root.name) : null;
  const steps = rows.filter((r) => r.k === "call" || r.k === "self" || r.k === "lost" || r.k === "steps").length;

  if (error)
    return (
      <section className="story" ref={page}>
        <div className="st-empty">
          <h2 className="page-h">Could not draw {at.unit}</h2>
          <p>{error}</p>
          <div className="row-btns">
            <button type="button" className="iso-btn" onClick={() => void load(at.path, at.unit, at.diagram?.state ?? null, true)}>
              Try again
            </button>
            <button type="button" className="iso-btn" onClick={() => onOpenFile(at.path, { symbol: at.unit })}>
              Open the file
            </button>
          </div>
        </div>
      </section>
    );

  const setGroup = (g: Group) => {
    setSel((s) => (s?.t === "row" ? s : null));
    doEdit({ t: "group", drawing, group: g });
  };
  const groupNow = grouping?.group ?? "file";
  const groups = (["folder", "file", "class", "function"] as const).filter((g) => drawing !== "architecture" || g !== "function");
  const viewItems: MenuItem[] = [
    { kind: "label", label: drawing === "sequence" ? "A column for each" : "A box for each" },
    ...groups.map((g): MenuItem => ({ kind: "radio", label: g === "class" ? "Type, or file where there is none" : GROUP_WORD[g], checked: groupNow === g, onSelect: () => setGroup(g) })),
    { kind: "sep" },
    { kind: "toggle", label: "Every call, also the small ones", checked: c.all, onSelect: () => doEdit({ t: "all", on: !c.all }) },
    // With only the calls that matter on screen, the rest is folded already.
    ...(c.all ? ([{ kind: "toggle", label: "Fold internal steps", checked: !!view?.foldSteps, onSelect: () => doEdit({ t: "foldSteps", on: !view?.foldSteps }) }] satisfies MenuItem[]) : []),
    { kind: "sep" },
    { kind: "label", label: "Packages" },
    { kind: "radio", label: "Each on its own, while they fit", checked: c.packages === "auto", onSelect: () => doEdit({ t: "packages", packages: "auto" }) },
    { kind: "radio", label: "Always each on its own", checked: c.packages === "each", onSelect: () => doEdit({ t: "packages", packages: "each" }) },
    { kind: "radio", label: "All together", checked: c.packages === "together", onSelect: () => doEdit({ t: "packages", packages: "together" }) },
    { kind: "radio", label: "Leave out", checked: c.packages === "none", onSelect: () => doEdit({ t: "packages", packages: "none" }) },
  ];

  return (
    <section className="story" ref={page} aria-label={`What happens when ${at.unit} runs`}>
      <header className="st-head">
        <div className="st-title">
          <h2 className="page-h">
            What happens when <code>{rootName}</code> runs
          </h2>
          {(root?.doc || says || facts) && (
            <p className="st-sum">
              {root?.doc ? (
                firstSentence(root.doc)
              ) : (
                says && (
                  <>
                    <AiMark model={says.model} />
                    <RichText text={firstSentence(says.text) ?? says.text} />
                  </>
                )
              )}{" "}
              {facts && <span className="muted">{facts}</span>}
            </p>
          )}
        </div>
        <div className="st-tools">
          <Seg label="Drawing" value={drawing} onChange={switchDrawing} options={DRAWINGS} />
          <span className="st-levels">
            <span className="caption">Depth</span>
            <Seg label="How many calls deep" value={String(levels)} onChange={(v) => doEdit({ t: "levels", drawing, levels: Number(v) })} options={Array.from({ length: Math.max(DEPTH, levels) }, (_, i) => [String(i + 1), String(i + 1), i === 0 ? "Only what the start calls itself" : `Also what those call, ${plural(i, "level")} more`])} />
          </span>
          <Menu align="left" label="View" ariaLabel="What the drawing shows" items={viewItems} />
          {(u.past.length > 0 || u.future.length > 0) && (
            <span className="st-undo">
              <button type="button" className="icon-btn" disabled={!u.past.length} onClick={() => setU(undo)} aria-label="Undo" title="Undo (⌘Z)">
                <Icon name="undo" />
              </button>
              <button type="button" className="icon-btn" disabled={!u.future.length} onClick={() => setU(redo)} aria-label="Redo" title="Redo (⇧⌘Z)">
                <Icon name="redo" />
              </button>
            </span>
          )}
          {hiddenCount > 0 && (
            <>
              <button type="button" className="iso-btn" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
                Show hidden ({hiddenCount})
              </button>
              {showHidden && (
                <button type="button" className="iso-btn quiet" onClick={() => doEdit({ t: "showAll" })}>
                  Bring all back
                </button>
              )}
            </>
          )}
          <span className="st-spring" />
          <SaveButton saved={saved} dirty={dirty} disabled={!data} title={title} onSave={save} />
          <Menu
            label="Export"
            ariaLabel="Copy the drawing or save it as a file"
            items={[
              { kind: "action", label: "Copy as Mermaid", onSelect: () => void copy("Mermaid", mermaid()) },
              { kind: "action", label: "Copy as SVG", onSelect: () => void copy("SVG", svg()) },
              { kind: "action", label: "Save as an SVG file", onSelect: () => download(`${rootName.replace(/[^\w.-]+/g, "-")}-${drawing}.svg`, svg()) },
            ]}
          />
          {!side.open && (
            <button type="button" className="iso-btn" onClick={side.show}>
              Show details
            </button>
          )}
        </div>
      </header>
      {(notice || stale || type) && (
        <div className="st-notice" role="status">
          {type ? (
            <span>
              Calls that pass or return <code>{type}</code>.{" "}
              <button type="button" className="link" onClick={() => setType(null)}>
                Show all
              </button>
            </span>
          ) : stale ? (
            <span>
              The code changed.{" "}
              <button type="button" className="link" onClick={() => void load(at.path, at.unit, encodeChoices(c), false)}>
                Draw it again
              </button>
            </span>
          ) : (
            <span>
              {notice}{" "}
              <button type="button" className="link" onClick={() => setNotice(null)}>
                OK
              </button>
            </span>
          )}
        </div>
      )}
      <div className={`split${side.open ? (side.below ? " below" : " beside") : ""}`} style={side.style}>
        <div className="st-drawing">
          {!data || !seq || !tree ? (
            <div className="st-empty muted" aria-busy="true">
              Reading the calls of {at.unit}…
            </div>
          ) : steps === 0 && !hiddenCount ? (
            <div className="st-empty">
              <h2 className="page-h">No calls to draw</h2>
              <p>
                <code>{rootName}</code> calls nothing that the index can see{data.story.hidden ? `, only ${plural(data.story.hidden, "built-in function")}` : ""}. Its code is beside this.
              </p>
              <OtherFlows path={at.path} not={at.unit} onOpenFlow={onOpenFlow} />
            </div>
          ) : kind ? (
            <GraphView key={kind} startAt={was?.drawing === kind ? was.scroll : null} zoom={zoom} onZoom={setZoom} kind={kind} build={build} name={name} rootId={rootId} litLink={litLink} litNode={litNode} dim={wide} onNode={(n) => selectPart(n.id)} onLink={(l) => (setType(null), setSel(l.calls.length === 1 ? { t: "row", id: l.calls[0].key, focus: true } : { t: "link", from: l.from, to: l.to, keys: l.calls.map((x) => x.key), drawing }), side.show())} onClear={clear} />
          ) : (
            <Sequence
              startAt={was?.drawing === "sequence" ? was.scroll : null}
              seq={seq}
              name={name}
              current={selRow?.id ?? null}
              lit={litRow}
              litPart={litPart}
              dim={wide}
              busy={busy}
              hiddenParts={new Set(c.hiddenParts)}
              foldedParts={new Set(c.foldedParts)}
              onSelect={selectRow}
              onToggle={(id, open) => void toggle(id, open)}
              onPart={selectPart}
              onOrder={(ids) => doEdit({ t: "order", ids })}
              onOpenCode={(id) => {
                const r = rows.find((x) => x.id === id);
                const t = r?.call?.target;
                if (t) onOpenFile(t.path, { line: t.start, symbol: t.name });
              }}
              onClear={clear}
            />
          )}
          {data && seq && (
            <footer className="st-foot">
              <span>{NOT_A_RUN}</span> <LeftOut tree={tree!} counts={kind ? graphCounts(tree!, seen, smaller) : seq.counts} drawing={drawing} onAll={() => doEdit({ t: "all", on: true })} />
            </footer>
          )}
        </div>
        {side.open && subject && (
          <>
            <SideSplit side={side} canHide />
            <Inspector
              subject={subject}
              says={stepTarget ? texts.fn(stepTarget.path, stepTarget.name) : null}
              name={name}
              renamed={c.names}
              notes={c.notes}
              hidden={new Set(c.hidden)}
              type={type}
              onType={setType}
              onOpenFile={onOpenFile}
              onOpenFlow={onOpenFlow}
              onToggle={(id, open) => void toggle(id, open)}
              onHide={setHide}
              onHidePart={(id, hide) => {
                doEdit({ t: hide ? "hidePart" : "showPart", id });
                if (hide) setSel(null);
              }}
              onFoldPart={(id, folded) => doEdit({ t: "foldPart", id, folded, keys: seen.filter((s) => s.to === id).map((s) => s.call.key) })}
              onMovePart={(id, by) => {
                const i = seq!.parts.indexOf(id);
                doEdit({ t: "order", ids: reorder(seq!.parts, i, i + by) });
              }}
              onName={(id, n) => doEdit({ t: "name", id, name: n })}
              onNote={(key, text) => doEdit({ t: "note", key, text })}
              onSelectCall={(x) => selectRow(x.key)}
            />
          </>
        )}
      </div>
    </section>
  );
}

const targetMaps = new WeakMap<StoryTree, Map<string, StoryTarget>>();
/** Every function of the story by id, worked out once per tree. */
function targetsOf(tree: StoryTree): Map<string, StoryTarget> {
  let m = targetMaps.get(tree);
  if (!m) {
    m = new Map([[targetId(tree.root.target!), tree.root.target!]]);
    for (const n of tree.byKey.values()) if (n.t === "call" && n.target) m.set(targetId(n.target), n.target);
    targetMaps.set(tree, m);
  }
  return m;
}

/** Whether a participant holds a function, for a selection made in another drawing. */
function partHolds(id: string, fn: string, tree: StoryTree, g: Grouping): boolean {
  const t = targetsOf(tree).get(fn);
  return !!t && partIdOf(t, g) === id;
}

function ownerOf(tree: StoryTree, exitKey: string): SCall {
  for (const n of tree.byKey.values()) if (n.t === "call" && hasExit(n, exitKey)) return n;
  return tree.root;
}
function hasExit(call: SCall, key: string): boolean {
  const walk = (nodes: SCall["children"]): boolean => nodes.some((n) => (n.t === "exit" ? n.key === key : n.t === "block" && walk(n.children)));
  return walk(call.children);
}

/** What the loaded calls touch, in a sentence. */
function reach(tree: StoryTree): string | null {
  const fns = new Set<string>();
  const files = new Set<string>();
  const stores = new Map<string, Set<string>>();
  eachCall(tree.root.children, (x) => {
    if (x.target) {
      fns.add(targetId(x.target));
      files.add(x.target.path);
    } else if (x.item.resolution === "external") {
      const pkg = packageOf(x);
      const s = storeOf(pkg);
      if (s) stores.set(s, (stores.get(s) ?? new Set()).add(pkg));
    }
  });
  if (!fns.size) return null;
  const outside = [...stores].map(([s, pkgs]) => `${REACH_WORD[s as keyof typeof REACH_WORD]} (${[...pkgs].slice(0, 3).join(", ")})`);
  return `Within ${plural(tree.story.depth, "call")} it can run ${plural(fns.size, "function")} in ${plural(files.size, "file")}${outside.length ? `, and reaches ${outside.join(" and ")}` : ""}.`;
}

type Shown = Pick<Counts, "shown" | "folded" | "closed" | "unknown" | "smaller" | "likely">;

function graphCounts(tree: StoryTree, seen: SeenCall[], smaller: number): Shown {
  let all = 0;
  eachCall(tree.root.children, () => void all++);
  return { shown: seen.length, folded: 0, closed: all - seen.length - smaller, smaller, unknown: seen.filter((s) => s.to === null).length, likely: seen.filter((s) => matchOf(s.call) === "name").length };
}

/** What the drawing holds and what it leaves out, each with its count. The lines are the legend:
 *  solid for a call followed to its function, dashed and dotted for the two kinds of doubt. */
function LeftOut({ tree, counts: n, drawing, onAll }: { tree: StoryTree; counts: Shown; drawing: Drawing; onAll(): void }) {
  const story = tree.story;
  const builtin = story.hidden + tree.trimmed;
  const seq = drawing === "sequence";
  const bits = [
    `${plural(n.shown, "call")} here${n.folded && seq ? `, ${fmtInt(n.folded)} of them folded` : ""}`,
    n.smaller && !seq ? `${plural(n.smaller, "smaller call")} not drawn` : "",
    n.closed ? `${fmtInt(n.closed)} more inside closed calls` : "",
    n.likely ? `${fmtInt(n.likely)} through an interface or a trait (dashed)` : "",
    n.unknown ? `${fmtInt(n.unknown)} with an unknown target${seq ? " (dotted)" : ", not drawn"}` : "",
    builtin ? `${plural(builtin, "built-in call")} left out` : "",
    story.truncated ? "very long, so some calls load when opened" : "",
  ].filter(Boolean);
  return (
    <span className="muted">
      {bits.join(" · ")}
      {n.smaller > 0 && (
        <>
          {" · "}
          <button type="button" className="link" onClick={onAll}>
            Show all calls
          </button>
        </>
      )}
    </span>
  );
}

/** The way on from a function without calls: the others in its file that do more. */
function OtherFlows({ path, not, onOpenFlow }: { path: string; not: string; onOpenFlow: StoryPageProps["onOpenFlow"] }) {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    api.getFileView(path).then(
      (v) => {
        const calls = (f: (typeof v.functions)[number]) => (f.story ? f.story.here + f.story.elsewhere : 0);
        const best = v.functions.filter((f) => f.unit && f.unit !== not && !f.test && calls(f) > 0).sort((a, b) => calls(b) - calls(a));
        if (live) setList([...new Set(best.map((f) => f.unit!))].slice(0, 6));
      },
      () => {},
    );
    return () => void (live = false);
  }, [path, not]);
  if (!list.length) return null;
  return (
    <>
      <h3>Others in this file that do more</h3>
      <div className="chips">
        {list.map((u) => (
          <button key={u} type="button" className="iso-chip" onClick={() => onOpenFlow(path, u)}>
            {u}
          </button>
        ))}
      </div>
    </>
  );
}
