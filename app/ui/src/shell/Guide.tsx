// A short tour on the reader's own repo. One card at a time stands beside the real thing it is
// about; doing the thing goes on to the next step. Nothing is covered and nothing is blocked.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Place } from "../lib/history";
import { Icon } from "../components/Icon";

interface Step {
  /** What the card stands beside. */
  target: string;
  side: "below" | "inside";
  title: string;
  text: string;
  /** Doing this is what the step asks for. */
  done?(now: Place, before: Place): boolean;
}

export const STEPS: Step[] = [
  {
    target: ".smap-stage",
    side: "inside",
    title: "This is your repo",
    text: "Each box is a folder. Boxes higher up use the ones below. Click a box to go inside it.",
    // Any way off this map will do: the card is about the map, and the next one is about going back.
    done: (now) => now.kind !== "map" || now.path !== "",
  },
  {
    target: "[data-guide=back]",
    side: "below",
    title: "Go back at any time",
    text: "Back brings you to the last place, just as you left it. Try it now. The names beside it show where you are, and each one is a way up.",
    done: (now, before) => now !== before,
  },
  {
    target: "[data-guide=flows]",
    side: "below",
    title: "See what happens when something runs",
    text: "Flows draws the calls of one function step by step, as a sequence, as data, or as the parts it crosses. Open it to pick a starting point.",
    done: (now) => now.kind === "flows" || now.kind === "flow",
  },
  {
    target: "[data-guide=changes]",
    side: "below",
    title: "Read a branch or a pull request",
    text: "Changes puts what is different into chapters, so you read the core first and the details after.",
  },
  {
    target: "[data-guide=search]",
    side: "below",
    title: "Know a name? Search for it",
    text: "Press / to jump to any file or function. This guide stays under the ? on the right.",
  },
];

export function Guide({ place, onEnd }: { place: Place; onEnd(): void }) {
  const [i, setI] = useState(0);
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 320, h: 150 });
  const step = STEPS[i];
  const next = () => (i + 1 < STEPS.length ? setI(i + 1) : onEnd());

  // The place when the step began: a step can be done by leaving it.
  const before = useRef(place);
  useEffect(() => void (before.current = place), [i]);
  useEffect(() => {
    if (step.done?.(place, before.current) && place !== before.current) setI((n) => Math.min(STEPS.length - 1, n + 1));
  }, [place, step]);

  // The thing can move, appear late, or not be on this page.
  useEffect(() => {
    const look = () => {
      const r = document.querySelector(step.target)?.getBoundingClientRect();
      setAt((old) => {
        if (!r || !r.width) return null;
        return old && old.x === r.x && old.y === r.y && old.w === r.width && old.h === r.height ? old : { x: r.x, y: r.y, w: r.width, h: r.height };
      });
    };
    look();
    const t = setInterval(look, 150);
    window.addEventListener("resize", look);
    return () => {
      clearInterval(t);
      window.removeEventListener("resize", look);
    };
  }, [step, place]);
  useLayoutEffect(() => {
    const el = card.current;
    if (el) setSize({ w: el.offsetWidth, h: el.offsetHeight });
  }, [i, !!at]);

  const inside = step.side === "inside";
  const clamp = (v: number, max: number) => Math.max(12, Math.min(v, max - 12));
  const pos = !at || inside ? { left: 20, bottom: 48 } : { left: clamp(at.x + at.w / 2 - 40, window.innerWidth - size.w), top: at.y + at.h + 12 };
  return (
    <>
      {at && !inside && <div className="guide-ring" aria-hidden="true" style={{ left: Math.max(3, at.x - 4), top: Math.max(3, at.y - 4), width: at.w + 8, height: at.h + 8 - Math.max(0, 7 - at.y) }} />}
      <div className={`guide${at && !inside ? " pointed" : ""}`} ref={card} role="dialog" aria-label={`Guide, step ${i + 1} of ${STEPS.length}`} style={pos} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onEnd())}>
        <button type="button" className="icon-btn guide-x" aria-label="End the guide" title="End the guide" onClick={onEnd}>
          <Icon name="close" />
        </button>
        <h2 aria-live="polite">{step.title}</h2>
        <p>{step.text}</p>
        <div className="guide-foot">
          <span className="guide-dots" role="img" aria-label={`Step ${i + 1} of ${STEPS.length}`}>
            {STEPS.map((_, k) => (
              <i key={k} className={k === i ? "on" : k < i ? "was" : ""} />
            ))}
          </span>
          {i > 0 && (
            <button type="button" className="iso-btn quiet" onClick={() => setI(i - 1)}>
              Previous
            </button>
          )}
          <button type="button" className="iso-btn primary" onClick={next}>
            {i + 1 < STEPS.length ? "Next" : "Done"}
          </button>
        </div>
      </div>
    </>
  );
}
