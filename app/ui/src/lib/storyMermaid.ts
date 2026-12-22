// Mermaid text for the three drawings, from the same rows and links that are on screen: folded
// runs stay folded, hidden parts stay out and names are the reader's.
import type { GNode, Graph } from "./storyGraph";
import { joinData } from "./storyGraph";
import type { Sequence } from "./storySeq";

/**
 * Text for a message, a note or a fragment. `#` and `;` end a line of a sequence diagram and
 * `<…>` is read as HTML, so they are written as entity codes. Control characters and line breaks
 * become spaces.
 */
export function mermaidText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
    .trim()
    .replace(/[#;<>&]/g, (c) => ({ "#": "#35;", ";": "#59;", "<": "#lt;", ">": "#gt;", "&": "#amp;" })[c]!);
}

/** Text inside `"…"` of a flowchart. A backtick at the start would switch on Markdown. */
export function mermaidLabel(s: string): string {
  return mermaidText(s).replace(/"/g, "#quot;").replace(/`/g, "#96;");
}

const OPS: Record<string, "alt" | "opt" | "loop" | "critical"> = { alt: "alt", opt: "opt", loop: "loop", try: "critical", catch: "critical", with: "critical" };

export function sequenceMermaid(s: Sequence, name: (id: string) => string, caption: string | null = null): string {
  const id = new Map(s.parts.map((p, i) => [p, `p${i + 1}`]));
  const out: string[] = ["sequenceDiagram"];
  if (caption) out.push(`    %% ${caption.replace(/\s+/g, " ")}`);
  for (const p of s.parts) out.push(`    participant ${id.get(p)} as ${mermaidText(name(p)) || "unnamed"}`);
  let nest = 1;
  const put = (line: string) => out.push("    ".repeat(nest) + line);
  // Lifelines stay active from an opened call to its end. Mermaid stops at an unmatched
  // `deactivate`, so ends are counted against the calls that started them.
  const active: { depth: number; part: string }[] = [];
  const closeTo = (depth: number) => {
    while (active.length && active[active.length - 1].depth >= depth) put(`deactivate ${id.get(active.pop()!.part)}`);
  };
  const frames: string[] = [];
  for (const r of s.rows) {
    const from = id.get(r.from);
    const to = id.get(r.to);
    if (r.k !== "ret" && r.k !== "entry") closeTo(r.depth);
    const text = mermaidText(r.text) + (r.match === "name" ? " (likely)" : "");
    switch (r.k) {
      case "entry":
        put(`Note over ${from}: starts at ${text}`);
        break;
      case "call":
      case "self":
        put(`${from}->>${to}: ${text}`);
        if (r.open) {
          put(`activate ${to}`);
          active.push({ depth: r.depth, part: r.to });
        }
        break;
      case "lost":
        put(`Note right of ${from}: ${text}, target not known`);
        break;
      case "steps":
        put(`${from}->>${from}: ${text}${r.sub ? ` (${mermaidText(short(r.sub))})` : ""}`);
        break;
      case "exit":
        put(`Note over ${from}: ${text}`);
        break;
      case "ret":
        // The return of the start goes to a caller that is not a participant.
        if (to) put(`${from}-->>${to}: ${text || "done"}`);
        else {
          closeTo(0);
          put(`Note over ${from}: returns ${text}`);
        }
        closeTo(r.depth);
        break;
      case "frame":
        if (r.open) {
          const op = OPS[r.op] ?? "opt";
          const word = OPS[r.op] && r.op !== "with" ? "" : `${r.op} `;
          put(`${op} ${`${word}${text}`.trim() || r.op}`);
          frames.push(op);
          nest++;
        } else {
          frames.push("");
          put(`Note over ${from}: ${r.op} ${text}: ${r.calls.length} ${r.calls.length === 1 ? "call" : "calls"}${r.sub ? ` (${mermaidText(short(r.sub))})` : ""}`);
        }
        break;
      case "section": {
        const op = frames[frames.length - 1];
        nest--;
        // `else` belongs to alt, `option` to critical; opt and loop have no second part.
        put(`${op === "critical" ? "option" : "else"} ${text || "otherwise"}`);
        nest++;
        break;
      }
      case "frameEnd":
        if (frames.pop()) {
          nest--;
          put("end");
        }
        break;
    }
    if (r.note && from) put(`Note right of ${to ?? from}: ${mermaidText(r.note)}`);
  }
  closeTo(0);
  return out.join("\n") + "\n";
}

const short = (s: string) => (s.length > 70 ? s.slice(0, 69).trimEnd() + "…" : s);

function shape(n: GNode, label: string): string {
  if (n.kind === "caller") return `(["${label}"])`;
  if (n.kind === "store") return n.store === "files" || n.store === "database" ? `[("${label}")]` : `{{"${label}"}}`;
  if (n.kind === "package") return `[["${label}"]]`;
  return `["${label}"]`;
}

/** The same in a sentence: "reaches the network". */
export const REACH_WORD = { files: "files", network: "the network", database: "a database", process: "other programs" } as const;
export const STORE_WORD = { files: "files", network: "network", database: "database", process: "other programs" } as const;

/** What a box says about itself, on screen and in exports. */
export function nodeWords(n: GNode, name: (id: string) => string): string {
  if (n.kind === "caller") return "Caller";
  return n.store ? `${name(n.id)} (${STORE_WORD[n.store]})` : name(n.id);
}

export function graphMermaid(g: Graph, kind: "dataflow" | "architecture", name: (id: string) => string, caption: string | null = null): string {
  const id = new Map(g.nodes.map((n, i) => [n.id, `n${i + 1}`]));
  const out = [`flowchart ${kind === "dataflow" ? "LR" : "TD"}`];
  if (caption) out.push(`    %% ${caption.replace(/\s+/g, " ")}`);
  for (const n of g.nodes) out.push(`    ${id.get(n.id)}${shape(n, mermaidLabel(nodeWords(n, name)))}`);
  for (const l of g.links) {
    const a = id.get(l.from);
    const b = id.get(l.to);
    if (kind === "architecture") {
      out.push(`    ${a} ${l.match === "name" ? "-.->" : "-->"}|"calls ${l.calls.length}"| ${b}`);
      continue;
    }
    const pass = joinData(l.passes, 60);
    out.push(pass ? `    ${a} -->|"${mermaidLabel(pass)}"| ${b}` : `    ${a} --> ${b}`);
    if (l.returns.length) out.push(`    ${b} -.->|"${mermaidLabel(joinData(l.returns, 60))}"| ${a}`);
  }
  return out.join("\n") + "\n";
}
