// Participants: the folder, file, class or function a call belongs to, and the packages outside
// the repo. Also what a package is for (files, network, a database, other programs).
import type { StoryTarget } from "../ipc/bindings/StoryTarget";
import { basename, dirname } from "./format";
import type { Group } from "./storyEdits";
import { lastName, targetId, type SCall, type SNode, type StoryTree } from "./storyTree";

export type PartKind = "repo" | "package";
export type StoreKind = "files" | "network" | "database" | "process";

export interface Part {
  id: string;
  kind: PartKind;
  /** Name from the code, before the reader renames it. */
  name: string;
  /** Path under the name; null for packages. */
  path: string | null;
  store: StoreKind | null;
}

export interface Grouping {
  group: Group;
  /** Folders are cut to this many segments, so a story never has dozens of them. */
  folderDepth: number;
  /** One participant for every package. */
  mergePackages: boolean;
}

export const ALL_PACKAGES = "pk:*";
export const MAX_PARTS = 8;
export const MIN_PARTS = 3;

export function folderAt(path: string, depth: number): string {
  return dirname(path).split("/").slice(0, depth).join("/");
}

/** Participant of a function in the repo. */
export function partIdOf(t: StoryTarget, g: Grouping): string {
  switch (g.group) {
    case "folder":
      return `fo:${folderAt(t.path, g.folderDepth)}`;
    case "file":
      return `fi:${t.path}`;
    case "class":
      // Methods of one type can sit in several files of a folder (Rust `impl` blocks).
      return t.owner ? `cl:${dirname(t.path)}#${t.owner}` : `fi:${t.path}`;
    case "function":
      return `fn:${targetId(t)}`;
  }
}

/** Package of a call out of the repo: `node:fs/promises` and `node:fs` are one. */
export function packageOf(c: SCall): string {
  const raw = (c.item.external ?? "").trim();
  if (!raw) return "";
  // `std::fs` and `std::process` are as different as two packages.
  const std = /^std(::[a-z_]\w*)::/.exec(raw === "std" ? c.item.label : "");
  if (std) return `std${std[1]}`;
  return raw.replace(/^(node:[^/]+)\/.*$/, "$1");
}

/** Participant a call goes to; null when the index does not know the target. */
export function partOfCall(c: SCall, g: Grouping): string | null {
  if (c.target) return partIdOf(c.target, g);
  if (c.item.resolution !== "external") return null;
  return g.mergePackages ? ALL_PACKAGES : `pk:${packageOf(c)}`;
}

// ---------- names ----------

const GENERIC = new Set(["src", "lib", "app", "dist", "source", "sources", "pkg", "internal", "main"]);
const INDEX_FILE = /^(index|mod|lib|main|__init__|init)\.[a-z]+$/;

function folderName(path: string): string {
  if (!path) return "(root)";
  const parts = path.split("/");
  let i = parts.length - 1;
  while (i > 0 && GENERIC.has(parts[i])) i--;
  return parts[i];
}

/** A file's name, with its folder when the name alone says nothing (`mod.rs`, `index.ts`). */
export function fileName(path: string): string {
  const b = basename(path);
  if (!INDEX_FILE.test(b)) return b;
  const f = folderName(dirname(path));
  return f === "(root)" ? b : `${f}/${b}`;
}

export function describePart(id: string): Part {
  const body = id.slice(3);
  switch (id.slice(0, 3)) {
    case "fo:":
      return { id, kind: "repo", name: folderName(body), path: body, store: null };
    case "fi:":
      return { id, kind: "repo", name: fileName(body), path: body, store: null };
    case "cl:": {
      const i = body.indexOf("#");
      return { id, kind: "repo", name: body.slice(i + 1), path: body.slice(0, i), store: null };
    }
    case "fn:": {
      const i = body.indexOf("#");
      return { id, kind: "repo", name: lastName(body.slice(i + 1)), path: body.slice(0, i), store: null };
    }
    default:
      if (id === ALL_PACKAGES) return { id, kind: "package", name: "Packages", path: null, store: null };
      return { id, kind: "package", name: body || "outside the repo", path: null, store: storeOf(body) };
  }
}

/** Names for a set of participants, with a parent folder added where two would look the same. */
export function partNames(ids: string[], renamed: Record<string, string>): Map<string, string> {
  const base = new Map(ids.map((id) => [id, describePart(id)]));
  const count = new Map<string, number>();
  for (const p of base.values()) count.set(p.name, (count.get(p.name) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const [id, p] of base) {
    let name = p.name;
    if (count.get(name)! > 1 && p.path) {
      const parts = p.path.split("/").filter((x) => !GENERIC.has(x));
      const own = id.startsWith("cl:") || id.startsWith("fn:") ? parts : parts.slice(0, -1);
      const up = own[own.length - 1];
      if (up) name = id.startsWith("fn:") ? `${name} (${basename(p.path)})` : `${up}/${name}`;
    }
    out.set(id, renamed[id] ?? name);
  }
  return out;
}

// ---------- packages by what they reach ----------

// Whole names or first segments. Only packages whose purpose is plain are listed; everything else
// is just a package.
const STORES: [StoreKind, RegExp][] = [
  ["files", /^(node:fs|fs|fs-extra|graceful-fs|std::fs|tokio::fs|async_fs|fs_err|walkdir|ignore|tempfile|memmap2|notify|chokidar|glob|fast-glob|globby|pathlib|shutil|aiofiles)$/],
  ["network", /^(node:https?|https?|node:net|net|node:tls|node:dgram|std::net|tokio::net|undici|axios|node-fetch|got|ws|express|fastify|hono|reqwest|hyper|ureq|axum|actix_web|tonic|requests|httpx|aiohttp|urllib|urllib3|urllib\.request|socket|websockets|grpc|@grpc\/grpc-js|nodemailer)$/],
  ["database", /^(rusqlite|sqlx|diesel|redis|redb|sled|rocksdb|heed|mongodb|postgres|tokio_postgres|pg|mysql2?|sqlite3|node:sqlite|better-sqlite3|sqlite-vec|@prisma\/client|typeorm|drizzle-orm|knex|kysely|sequelize|mongoose|ioredis|sqlalchemy|psycopg2?|pymongo|lmdb|tantivy)$/],
  ["process", /^(node:child_process|child_process|std::process|tokio::process|execa|cross-spawn|node-pty|portable_pty|subprocess|node:worker_threads|node:cluster|zx)$/],
];

export function storeOf(pkg: string): StoreKind | null {
  const tries = [pkg, pkg.startsWith("@") ? pkg.split("/").slice(0, 2).join("/") : pkg.split("/")[0], pkg.split("::").slice(0, 2).join("::"), pkg.split("::")[0], pkg.split(".")[0]];
  for (const t of tries) for (const [k, re] of STORES) if (re.test(t)) return k;
  return null;
}

// ---------- choosing a grouping ----------

export function eachCall(nodes: SNode[], visit: (c: SCall) => boolean | void): void {
  for (const n of nodes) {
    if (n.t === "exit") continue;
    if (n.t === "call" && visit(n) === false) continue;
    eachCall(n.children, visit);
  }
}

/** Deepest cut that keeps the story to at most `max` folders. */
export function folderDepthFor(tree: StoryTree, max = MAX_PARTS): number {
  const paths = new Set<string>([tree.root.target!.path]);
  eachCall(tree.root.children, (c) => void (c.target && paths.add(c.target.path)));
  let deepest = 1;
  for (const p of paths) deepest = Math.max(deepest, p.split("/").length - 1);
  const count = (d: number) => new Set([...paths].map((p) => folderAt(p, d))).size;
  let d = deepest;
  while (d > 1 && count(d) > max) d--;
  // Cut so short that one folder holds everything, they say nothing: a few too many are better.
  while (d < deepest && count(d) < MIN_PARTS) d++;
  return d;
}

/** Every participant id the story can have, in any grouping: what saved choices may name. */
export function allPartIds(tree: StoryTree, folderDepth: number): Set<string> {
  const out = new Set<string>([ALL_PACKAGES]);
  const add = (t: StoryTarget) => {
    for (const group of ["folder", "file", "class", "function"] as const) out.add(partIdOf(t, { group, folderDepth, mergePackages: false }));
  };
  add(tree.root.target!);
  eachCall(tree.root.children, (c) => {
    if (c.target) add(c.target);
    else if (c.item.resolution === "external") out.add(`pk:${packageOf(c)}`);
  });
  return out;
}
