// A drawing as a file of its own: every row (not only the ones in view), colors and fonts written
// out, a title and the line that says what it is. Rendered with the components that draw the
// screen, so the two cannot differ.
import { createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { HEAD_H, layoutSequence, type Sequence } from "../lib/storySeq";
import type { Graph } from "../lib/storyGraph";
import { GraphSvg } from "./GraphSvg";
import { BODY_FONT, MONO_FONT, resolvedPaint, type Paint } from "./paint";
import { SeqHeads, SequenceSvg } from "./SequenceSvg";

export const NOT_A_RUN = "Possible calls read from the source, not a recorded run.";
const TOP = 44;
const never = () => false;

export interface DrawingInfo {
  title: string;
  name: (id: string) => string;
}

export function sequenceFile(seq: Sequence, info: DrawingInfo, width: number): string {
  const layout = layoutSequence(seq, width);
  return toFile(layout.width, layout.height + HEAD_H, info, (paint) => (
    <>
      <SeqHeads layout={layout} parts={seq.parts} name={info.name} paint={paint} />
      <g transform={`translate(0 ${HEAD_H})`}>
        <SequenceSvg layout={layout} parts={seq.parts} from={0} to={layout.rows.length} top={0} bottom={layout.height} paint={paint} current={null} lit={never} dim={false} busy={null} />
      </g>
    </>
  ));
}

export function graphFile(graph: Graph, kind: "dataflow" | "architecture", rootId: string, info: DrawingInfo): string {
  return toFile(graph.width, graph.height, info, (paint) => <GraphSvg graph={graph} kind={kind} name={info.name} paint={paint} rootId={rootId} litLink={never} litNode={never} only={null} dim={false} />);
}

function toFile(w: number, h: number, info: DrawingInfo, draw: (p: Paint) => ReactNode): string {
  const paint = resolvedPaint();
  const width = Math.ceil(w) + 24;
  const height = Math.ceil(h) + TOP + 34;
  const box = document.createElement("div");
  const root = createRoot(box);
  flushSync(() =>
    root.render(
      createElement(
        "svg",
        { xmlns: "http://www.w3.org/2000/svg", width, height, viewBox: `0 0 ${width} ${height}` },
        <title>{info.title}</title>,
        <rect width={width} height={height} fill={paint.bg} />,
        <text x={16} y={27} fontFamily={MONO_FONT} fontSize={14} fontWeight={600} fill={paint.ink}>
          {info.title}
        </text>,
        <g transform={`translate(12 ${TOP})`}>{draw(paint)}</g>,
        <text x={16} y={height - 12} fontFamily={BODY_FONT} fontSize={11.5} fill={paint.muted}>
          {NOT_A_RUN}
        </text>,
      ),
    ),
  );
  const svg = box.querySelector("svg")!;
  // The fold buttons do nothing in a picture.
  svg.querySelectorAll("[data-toggle]").forEach((e) => e.querySelector("text")?.textContent === "−" && e.remove());
  svg.querySelectorAll(".sq-hit").forEach((e) => e.remove());
  svg.querySelectorAll("*").forEach((e) => ["class", "data-row", "data-toggle", "data-link", "data-node", "pointer-events"].forEach((a) => e.removeAttribute(a)));
  const text = new XMLSerializer().serializeToString(svg);
  root.unmount();
  return `<?xml version="1.0" encoding="UTF-8"?>\n${text}\n`;
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
