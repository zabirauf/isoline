// Saving a drawing under a name, and the list of the ones saved in this repo.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Diagram } from "../ipc/bindings/Diagram";
import { Icon } from "../components/Icon";
import { useDismiss } from "../components/PickList";
import { fmtAgo } from "../lib/format";

const KIND = { sequence: "Sequence", dataflow: "Data flow", architecture: "Architecture" } as const;

export function SaveButton({ saved, dirty, disabled, title, onSave }: { saved: Diagram | null; dirty: boolean; disabled: boolean; title: string; onSave(title: string, asNew: boolean): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(title);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  useEffect(() => {
    if (!open) return;
    setText(title);
    requestAnimationFrame(() => input.current?.select());
    // The name is only suggested when the box opens.
  }, [open]);
  const go = (asNew: boolean) => {
    if (!text.trim()) return;
    void onSave(text.trim(), asNew);
    setOpen(false);
  };
  return (
    <div className="menu" ref={box}>
      <button type="button" className="iso-btn" disabled={disabled} aria-expanded={open} aria-haspopup="dialog" title={saved ? `Saved as “${saved.title}”` : "Save this drawing with your changes"} onClick={() => setOpen(!open)}>
        {saved ? (dirty ? "Save changes" : "Saved") : "Save"}
      </button>
      {open && (
        <form
          className="popover st-save"
          role="dialog"
          aria-label="Save the diagram"
          onSubmit={(e) => {
            e.preventDefault();
            go(false);
          }}
        >
          <label className="st-field">
            <span className="caption">Name</span>
            <input ref={input} className="st-input" value={text} maxLength={120} onChange={(e) => setText(e.target.value)} />
          </label>
          <p className="caption">Keeps where it starts and what you changed. It is drawn again from the code each time.</p>
          <div className="row-btns">
            <button type="submit" className="iso-btn" disabled={!text.trim()}>
              Save
            </button>
            {saved && (
              <button type="button" className="iso-btn" disabled={!text.trim()} onClick={() => go(true)}>
                Save as a new one
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

/** The drawings saved in this repo, to open or delete. */
export function SavedList({ list, onOpen, onDelete }: { list: Diagram[]; onOpen(d: Diagram): void; onDelete(id: string): void }) {
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <ul className="saved">
      {list.map((d) => (
        <li key={d.id}>
          {asking === d.id ? (
            <div className="st-ask">
              <span>Delete “{d.title}”?</span>
              <button type="button" className="iso-btn" autoFocus onClick={() => (onDelete(d.id), setAsking(null))}>
                Delete
              </button>
              <button type="button" className="iso-btn quiet" onClick={() => setAsking(null)}>
                Keep
              </button>
            </div>
          ) : (
            <>
              <button type="button" className="st-pick" onClick={() => onOpen(d)}>
                <b>{d.title}</b>
                <span className="caption">
                  {KIND[d.kind]} of <code>{d.unit}</code>, {fmtAgo(d.updatedAt)}
                </span>
              </button>
              <button type="button" className="icon-btn" aria-label={`Delete ${d.title}`} title="Delete" onClick={() => setAsking(d.id)}>
                <Icon name="close" />
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
