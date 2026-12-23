// The app's icons, drawn by hand on a 16 px grid with one line weight. They stand beside a word
// or carry an aria-label on their button; they are never the only name of a thing.
const PATHS = {
  back: "M9.5 3.5 5 8l4.5 4.5",
  forward: "M6.5 3.5 11 8l-4.5 4.5",
  down: "M4.5 6.5 8 10l3.5-3.5",
  up: "M8 12.5v-9M4.5 7 8 3.5 11.5 7",
  close: "M4.5 4.5l7 7M11.5 4.5l-7 7",
  plus: "M8 3.5v9M3.5 8h9",
  tree: "M3 3.5h4M3 3.5v9h4M3 8h4M9 3.5h4M9 8h4M9 12.5h4",
  map: "M8 2.8c3.3 0 5.4 2 5.4 4.9 0 3.3-2.4 5.5-5.6 5.5S2.6 11 2.6 8 4.8 2.8 8 2.800ZM8.2 5.800c1.3 0 2.2.8 2.2 2s-1 2.3-2.4 2.300S5.7 9.2 5.7 8s1.1-2.2 2.5-2.200Z",
  flow: "M4 2.500v11M12 2.500v11M4 5h6M8 3l2.2 2L8 7M12 11H6M8 9l-2.2 2L8 13",
  changes: "M5 3v7M5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5 5.500c0 2 6 1 6 4.500M11 3v0M11 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  search: "M7 11.500a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.3 10.300l3.2 3.2",
  help: "M6 6.200c0-1.2.9-2 2.050-2s2 .7 2 1.800c0 1.5-2 1.6-2 3.200M8.050 11.800v.1",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  info: "M8 13.500a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM8 7.500v3M8 5.300v.1",
  play: "M5.5 3.700v8.600L12 8Z",
  link: "M3.5 5.500a1.7 1.7 0 1 0 0-.01M12.5 10.500a1.7 1.7 0 1 0 0 .01M5.2 5.500h3.300a2 2 0 0 1 2 2v1.3",
  file: "M4 2.500h5l3 3v8H4ZM9 2.500v3h3",
  code: "M5.5 4.5 2.5 8l3 3.500M10.5 4.500l3 3.5-3 3.5",
  branch: "M5 3v10M5 9c0-3 6-1.5 6-5M11 4V3",
  terminal: "M3 4.5 6.5 8 3 11.500M8 11.500h5",
  gear: "M8 10.200a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.400ZM8 2.500v1.600M8 11.900v1.600M2.5 8h1.600M11.9 8h1.600M4.1 4.100l1.150 1.150M10.750 10.750l1.150 1.150M11.9 4.100l-1.150 1.150M5.250 10.750 4.1 11.9",
  spark: "M8 2.500c.4 3 1.7 4.7 5 5.5-3.3.8-4.6 2.5-5 5.5-.4-3-1.7-4.7-5-5.5 3.3-.8 4.6-2.5 5-5.500Z",
  save: "M4 2.500h8v11L8 10.8 4 13.500Z",
  share: "M8 10V2.800M5.2 5.3 8 2.500l2.8 2.800M3.5 8.500v5h9v-5",
  undo: "M5.5 3 2.8 5.700l2.7 2.700M3 5.700h6a3.7 3.7 0 0 1 0 7.300H6",
  redo: "M10.5 3l2.7 2.7-2.7 2.700M13 5.700H7a3.7 3.7 0 0 0 0 7.300h3",
  check: "M3.5 8.500l3 3 6-7",
  swap: "M3 5.500h9M9.5 3 12 5.5 9.5 8M13 10.500H4M6.5 8 4 10.5 6.5 13",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className={`ic ic-${name}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={name === "more" ? 2.2 : 1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
