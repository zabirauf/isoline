// Before a repo is open: what the app shows, one button, and the repos opened before.
import { basename, dirname } from "../lib/format";
import { Icon } from "./Icon";

/** Faint contour lines, as on the app's mark. */
function Contours() {
  const line = (k: number) => {
    const r = 70 + k * 46;
    return `M${600 - r} ${330 + k * 3} C ${600 - r} ${330 - r * 0.92}, ${600 + r * 0.2} ${330 - r * 1.05}, ${600 + r * 0.86} ${330 - r * 0.42} S ${600 + r * 0.7} ${330 + r * 0.9}, ${600 - r * 0.1} ${330 + r * 0.82} S ${600 - r} ${330 + r * 0.6}, ${600 - r} ${330 + k * 3} Z`;
  };
  return (
    <svg className="start-lines" viewBox="0 0 1200 660" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {Array.from({ length: 13 }, (_, k) => (
        <path key={k} d={line(k)} />
      ))}
    </svg>
  );
}

const Box = ({ x, y, w = 26, c = "" }: { x: number; y: number; w?: number; c?: string }) => <rect className={`b ${c}`} x={x} y={y} width={w} height={13} rx={3} />;
const DRAW = {
  map: (
    <svg viewBox="0 0 96 64" aria-hidden="true">
      <path className="l" d="M48 17C48 26 23 22 23 28M48 17C48 26 73 22 73 28M23 41C23 48 48 44 48 50M73 41C73 48 48 44 48 50" />
      <Box x={35} y={4} c="on" />
      <Box x={10} y={28} />
      <Box x={60} y={28} />
      <Box x={35} y={50} />
    </svg>
  ),
  flow: (
    <svg viewBox="0 0 96 64" aria-hidden="true">
      <path className="r" d="M18 14v48M48 14v48M78 14v48" />
      <path className="l" d="M18 25h27M48 37h27M75 49H50" />
      <path className="h" d="M41 22l4 3-4 3M71 34l4 3-4 3M54 46l-4 3 4 3" />
      <Box x={7} y={1} w={22} c="on" />
      <Box x={37} y={1} w={22} />
      <Box x={67} y={1} w={22} />
    </svg>
  ),
  change: (
    <svg viewBox="0 0 96 64" aria-hidden="true">
      <path className="r" d="M34 9h52M34 31h44M34 53h48" />
      <path className="a" d="M34 16h30M34 38h22" />
      <path className="d" d="M68 16h10M34 60h18" />
      <Box x={8} y={4} w={16} c="on" />
      <Box x={8} y={26} w={16} />
      <Box x={8} y={48} w={16} />
    </svg>
  ),
};

export function StartScreen({ recent, onOpen, onPick, busy, error }: { recent: string[]; onOpen(path: string): void; onPick(): void; busy: boolean; error: string | null }) {
  return (
    <div className="start">
      <Contours />
      <div className="start-in">
        <h1>Find your way around any codebase</h1>
        <p className="start-lead">Isoline reads a repo on this computer and draws it, so you can walk through it.</p>
        <ul className="start-what">
          <li>
            {DRAW.map}
            <b>See the parts</b>
            <span>A map of the folders and how they depend on each other. Click to go deeper.</span>
          </li>
          <li>
            {DRAW.flow}
            <b>Follow what happens</b>
            <span>Pick a function and see every step it takes, across files.</span>
          </li>
          <li>
            {DRAW.change}
            <b>Read a change</b>
            <span>A branch or pull request in chapters, the core first.</span>
          </li>
        </ul>
        <div className="start-go">
          <button type="button" className="iso-btn primary big" onClick={onPick} disabled={busy}>
            {busy ? "Opening…" : "Open a repo"}
          </button>
          {error && (
            <p className="err" role="alert">
              {error}
            </p>
          )}
        </div>
        {recent.length > 0 && (
          <section className="start-recent" aria-labelledby="recent-h">
            <h2 id="recent-h">Recent</h2>
            <ul>
              {recent.slice(0, 6).map((r) => (
                <li key={r}>
                  <button type="button" disabled={busy} onClick={() => onOpen(r)}>
                    <b>{basename(r)}</b>
                    <span>{dirname(r)}</span>
                    <Icon name="forward" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
