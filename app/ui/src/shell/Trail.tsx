// Under the bar on every page: Back and Forward, and where the reader stands. Every step of the
// trail is a way back up; the last one is the heading of the page.
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { canBack, canForward, describe, trail, type History, type Place, current } from "../lib/history";

const MAC = navigator.platform.includes("Mac");
/** Places listed under the caret. */
const LISTED = 14;

const ICON = { map: "map", file: "file", flows: "flow", flow: "flow", connect: "link", changes: "changes", about: "info" } as const;

export function Trail({ history: h, repo, onTravel, onGo }: { history: History; repo: string; onTravel(steps: number): void; onGo(to: Place): void }) {
  const at = h.at;
  const back = canBack(h) ? describe(h.entries[at - 1].place, repo) : null;
  const forward = canForward(h) ? describe(h.entries[at + 1].place, repo) : null;
  const crumbs = trail(current(h).place, repo);
  const first = Math.max(0, Math.min(h.entries.length - LISTED, at - LISTED + 4));
  const listed = h.entries.map((e, i) => ({ e, i })).slice(first, first + LISTED);
  return (
    <div className="trail">
      <div className="trail-go" data-guide="back">
        <button type="button" className="icon-btn" disabled={!back} onClick={() => onTravel(-1)} aria-label={back ? `Back to ${back}` : "Back"} title={back ? `Back to ${back} (${MAC ? "⌘[" : "Alt+←"})` : "Nothing to go back to yet"}>
          <Icon name="back" />
        </button>
        <button type="button" className="icon-btn" disabled={!forward} onClick={() => onTravel(1)} aria-label={forward ? `Forward to ${forward}` : "Forward"} title={forward ? `Forward to ${forward} (${MAC ? "⌘]" : "Alt+→"})` : "Nothing to go forward to"}>
          <Icon name="forward" />
        </button>
        {h.entries.length > 2 && (
          <Menu
            bare
            align="left"
            className="trail-list"
            label={<Icon name="down" size={12} />}
            ariaLabel="Where you have been"
            title="Where you have been"
            items={listed
              .slice()
              .reverse()
              .map(({ e, i }) => ({ kind: "action" as const, icon: ICON[e.place.kind], label: describe(e.place, repo), current: i === at, onSelect: () => onTravel(i - at) }))}
          />
        )}
      </div>
      <nav className="crumbs" aria-label="Where you are">
        {crumbs.map((c, i) => (
          <span key={i} className="step">
            {i > 0 && (
              <span className="sep" aria-hidden="true">
                /
              </span>
            )}
            {c.to ? (
              <button type="button" className={c.code ? "code" : undefined} onClick={() => onGo(c.to!)}>
                {c.label}
              </button>
            ) : (
              <h1 className={c.code ? "code" : undefined} aria-current="page">
                {c.label}
              </h1>
            )}
          </span>
        ))}
      </nav>
    </div>
  );
}
