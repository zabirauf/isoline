// A Story as a tree the diagrams can work on: every call has a key that survives edits to the
// code around it, stories loaded later are spliced in, and labels are short enough to draw.
import type { Story } from "../ipc/bindings/Story";
import type { StoryItem } from "../ipc/bindings/StoryItem";
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import type { ParamInfo } from "../ipc/bindings/ParamInfo";

export type CallItem = Extract<StoryItem, { t: "call" }>;
export type BlockItem = Extract<StoryItem, { t: "block" }>;
export type ExitItem = Extract<StoryItem, { t: "exit" }>;

/** A call, or the function the story starts at (`parent` null, key ROOT). */
export interface SCall {
  t: "call";
  /** What it calls, and the how-manyeth call of that in its function, from the root down. */
  key: string;
  /** What it calls: `path#name`, `ext:package:label` or `?:label`. */
  ref: string;
  item: CallItem;
  target: StoryTarget | null;
  /** The function the call is written in; null for the root. */
  parent: SCall | null;
  /** 0 for the root, 1 for what it calls. */
  depth: number;
  children: SNode[];
  /** Calls inside that are not loaded yet. */
  more: boolean;
}
export interface SBlock {
  t: "block";
  key: string;
  item: BlockItem;
  /** The function the block is written in. */
  owner: SCall;
  children: SNode[];
}
export interface SExit {
  t: "exit";
  key: string;
  item: ExitItem;
  owner: SCall;
}
export type SNode = SCall | SBlock | SExit;

export interface StoryTree {
  root: SCall;
  /** Every call and block by key. */
  byKey: Map<string, SCall | SBlock>;
  story: Story;
  /** Calls that only make an empty string or list, left out like the language's other built-ins. */
  trimmed: number;
}

export const ROOT = "root";
/** Between the calls of a key. A character code does not use, so keys split cleanly. */
export const SEP = " › ";

export function targetId(t: StoryTarget): string {
  return `${t.path}#${t.name}`;
}

export function callRef(it: CallItem): string {
  if (it.target) return targetId(it.target);
  if (it.resolution === "external") return `ext:${it.external ?? ""}:${it.label}`;
  return `?:${it.label}`;
}

/** How sure the index is of a call's target. `exact`: in the same file, or confirmed by a precise
 *  indexer. `import`: followed through an import or the declared type of the receiver, which is as
 *  sure as reading the code gets, and drawn like `exact`. `name`: real doubt, drawn dashed: the
 *  call goes through an interface or a trait, so the code that runs can be any implementation. */
export type Match = "exact" | "import" | "name";
export function matchOf(c: SCall): Match {
  if (!c.target || c.item.confidence === "exact") return "exact";
  return c.item.confidence === "inferred" ? "name" : "import";
}

/** A call as written, without its arguments and line breaks: `st.query_row(…).optional`. */
export function cleanLabel(label: string): string {
  let s = label.replace(/\s+/g, " ").replace(/\s*(\.|::|->)\s*/g, "$1").trim();
  for (let prev = ""; prev !== s; ) [prev, s] = [s, s.replace(/\((?:[^()]|\(\))+\)/g, "()")];
  // Cut off inside its arguments.
  const cut = s.search(/\((?!\))/);
  return cut > 0 ? s.slice(0, cut) : s;
}

/** Rust's `?`: the function ends here if the call before it failed. Every other throw is written out. */
export function endsOnError(x: SExit): boolean {
  return x.item.kind === "throw" && !!x.owner.target?.path.endsWith(".rs") && !/^(Err\b|return\b|[\w:]*(bail|anyhow|panic|unreachable|todo|unimplemented|ensure)!)/.test(x.item.label);
}

const MAKES_VALUE = /^(String|Vec|VecDeque|HashMap|HashSet|BTreeMap|BTreeSet|Box|Arc|Rc|Cell|RefCell|Mutex|RwLock|Option|Some|Path|PathBuf|Duration|Instant)::\w+$/;

/** Builds the tree. `splices` holds stories loaded for calls that had `more`, by call key. */
export function buildTree(story: Story, splices: ReadonlyMap<string, Story> = new Map()): StoryTree {
  const byKey = new Map<string, SCall | SBlock>();
  const rootItem: CallItem = {
    t: "call",
    id: "",
    label: story.root.name,
    line: story.root.start,
    awaited: false,
    resolution: "repo",
    confidence: "exact",
    target: story.root,
    external: null,
    children: story.items,
    more: false,
    recursive: false,
    importance: 100,
  };
  let trimmed = 0;
  const root: SCall = { t: "call", key: ROOT, ref: targetId(story.root), item: rootItem, target: story.root, parent: null, depth: 0, children: [], more: false };
  byKey.set(ROOT, root);

  const fill = (owner: SCall, items: StoryItem[]) => {
    const prefix = owner.key === ROOT ? "" : `${owner.key}${SEP}`;
    // Counted over the whole function, blocks included: a call keeps its key when it moves into
    // an `if`.
    const seen = new Map<string, number>();
    const nth = (id: string) => {
      const n = (seen.get(id) ?? 0) + 1;
      seen.set(id, n);
      return `${prefix}${id}~${n}`;
    };
    const plain = (it: StoryItem) => it.t === "call" && it.resolution === "external" && MAKES_VALUE.test(it.label);
    const walk = (list: StoryItem[]): SNode[] =>
      list.filter((it) => !plain(it) || !++trimmed).map((it): SNode => {
        if (it.t === "exit") return { t: "exit", key: nth(`${it.kind} ${it.label}`), item: it, owner };
        if (it.t === "block") {
          const b: SBlock = { t: "block", key: nth(`{${it.kw} ${it.label}}`), item: it, owner, children: [] };
          byKey.set(b.key, b);
          b.children = walk(it.children);
          return b;
        }
        const ref = callRef(it);
        const c: SCall = { t: "call", key: nth(ref), ref, item: it, target: it.target, parent: owner, depth: owner.depth + 1, children: [], more: it.more };
        byKey.set(c.key, c);
        const sp = splices.get(c.key);
        if (sp) c.more = false;
        fill(c, sp ? sp.items : it.children);
        return c;
      });
    owner.children = walk(items);
  };
  fill(root, story.items);
  return { root, byKey, story, trimmed };
}

/** The calls written directly in a list, blocks looked into but not other functions. */
export function directCalls(nodes: SNode[], out: SCall[] = []): SCall[] {
  for (const n of nodes) {
    if (n.t === "call") out.push(n);
    else if (n.t === "block") directCalls(n.children, out);
  }
  return out;
}

/** Whether the call can show what happens inside. */
export function canOpen(c: SCall): boolean {
  return !c.item.recursive && (c.more || directCalls(c.children).length > 0);
}

/** Ways down to a call, the root first. */
export function chain(c: SCall): SCall[] {
  const out: SCall[] = [];
  for (let p: SCall | null = c; p; p = p.parent) out.unshift(p);
  return out;
}

/** File that holds the call's line. */
export function callSite(c: SCall): { path: string; line: number; fn: string } | null {
  const at = c.parent ?? c;
  return at.target ? { path: at.target.path, line: c.item.line, fn: at.target.name } : null;
}

// ---------- wording ----------

const SELF = new Set(["self", "&self", "&mut self", "mut self", "this", "cls", "_"]);

export function realParams(params: ParamInfo[]): ParamInfo[] {
  return params.filter((p) => !SELF.has(p.name.trim()));
}

/** `Engine.open` -> `open`, `a::b::c` -> `c`. */
export function lastName(name: string): string {
  const parts = name.split(/::|\./).filter(Boolean);
  return parts[parts.length - 1] ?? name;
}

export function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : one.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
}

/** Name of a parameter for a label: patterns such as `{ a, b }` shorten to `{…}`. */
export function paramName(p: ParamInfo): string {
  const n = p.name.trim();
  const base = /^[{[(]/.test(n) ? (n.length > 14 ? `${n[0]}…${n[0] === "{" ? "}" : n[0] === "[" ? "]" : ")"}` : n) : n;
  return p.rest && !/^[*.]/.test(base) ? `...${base}` : base;
}

/** `open(path, limit)`; long lists end in `…`. Calls out of the repo keep the code's own words. */
export function callText(c: { target: StoryTarget | null; item: CallItem }): string {
  if (!c.target) return `${clip(cleanLabel(c.item.label), 40)}()`;
  return `${shownName(c.target)}(${paramText(c.target)})`;
}

/** A Rust method keeps its type, as the code writes it: `Engine::open` and `Index::open` are two things. */
export function shownName(t: StoryTarget): string {
  const name = lastName(t.name);
  return t.owner && t.path.endsWith(".rs") ? `${lastName(t.owner)}::${name}` : name;
}

export function paramText(t: StoryTarget, max = 34): string {
  const names = realParams(t.params).map(paramName);
  let out = "";
  for (let i = 0; i < names.length; i++) {
    const next = out ? `${out}, ${names[i]}` : names[i];
    const rest = i < names.length - 1 ? 3 : 0;
    if (next.length + rest > max) return out ? `${out}, …` : "…";
    out = next;
  }
  return out;
}

const NOTHING = new Set(["void", "undefined", "()", "none", "never", "!", "null"]);

/** The return type when the function gives something back; null for `void` and the like. */
export function givesBack(t: StoryTarget | null): string | null {
  const r = t?.returns?.replace(/^(->|:)\s*/, "").replace(/\s+/g, " ").trim();
  if (!r) return null;
  const inner = /^(?:Promise|PromiseLike|Awaitable|Coroutine)\s*[<[](.*)[>\]]$/.exec(r)?.[1] ?? r;
  return NOTHING.has(inner.trim().toLowerCase()) ? null : r;
}

/** First sentence of a doc comment. */
export function firstSentence(doc: string | null | undefined): string | null {
  if (!doc) return null;
  const one = doc.replace(/\s+/g, " ").trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(one);
  return (m ? m[1] : one) || null;
}
