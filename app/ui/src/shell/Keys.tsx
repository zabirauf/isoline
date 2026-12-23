// Every keyboard shortcut, in one dialog.
import { useEffect, useRef } from "react";
import { Icon } from "../components/Icon";

const MAC = navigator.platform.includes("Mac");
const mod = MAC ? "⌘" : "Ctrl ";
const KEYS: [string, [string, string][]][] = [
  [
    "Getting around",
    [
      [`${mod}[ or ${MAC ? "⌥" : "Alt "}←`, "Back"],
      [`${mod}] or ${MAC ? "⌥" : "Alt "}→`, "Forward"],
      ["Backspace", "Up one level"],
      [`/ or ${mod}K`, "Go to a file or function"],
      [`${mod}B`, "Show or hide the file tree"],
      [`${mod}O`, "Open a repo"],
    ],
  ],
  [
    "On the map",
    [
      ["Arrows", "Move between parts"],
      ["Enter", "Go in"],
      ["Space", "Details without going in"],
      ["Esc", "Close the details"],
    ],
  ],
  [
    "In a flow",
    [
      ["Up, Down", "Move between calls"],
      ["Right, Left", "Open or fold a call"],
      ["Enter", "Open the function's file"],
      [`${mod}Z`, "Undo a change to the drawing"],
    ],
  ],
  [
    "Reading changes",
    [
      ["[ and ]", "Previous and next chapter"],
      ["j and k", "Next and previous file"],
      ["m", "Mark the file as read"],
    ],
  ],
];

export function Keys({ open, onClose }: { open: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="sheet keys-sheet" aria-labelledby="keys-h" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <header>
        <h2 id="keys-h">Keyboard shortcuts</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="keys-in">
        {KEYS.map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {rows.map(([k, what]) => (
                <div key={k}>
                  <dt>
                    <kbd>{k}</kbd>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
