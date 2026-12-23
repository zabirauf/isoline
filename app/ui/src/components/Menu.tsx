// A button that opens a list of actions, toggles and choices. Arrow keys move, Esc closes.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export type MenuItem =
  | { kind: "action"; label: ReactNode; note?: ReactNode; icon?: IconName; current?: boolean; onSelect(): void; hint?: string }
  | { kind: "toggle"; label: ReactNode; checked: boolean; onSelect(): void; hint?: string }
  | { kind: "radio"; label: ReactNode; checked: boolean; onSelect(): void }
  | { kind: "sep" }
  | { kind: "label"; label: ReactNode };

export function Menu({ label, items, className, align = "right", ariaLabel, title, bare }: { label: ReactNode; items: MenuItem[]; className?: string; align?: "left" | "right"; ariaLabel?: string; title?: string; /** An icon alone: no caret and no border. */ bare?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>(".menu-btn")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus());
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div className={`menu ${className ?? ""}`} ref={box}>
      <button type="button" className={bare ? "icon-btn menu-btn" : "iso-btn menu-btn"} aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} title={title} onClick={() => setOpen(!open)}>
        {label}
        {!bare && <Icon name="down" size={12} />}
      </button>
      {open && (
        <div
          className={`popover menu-pop menu-${align}`}
          role="menu"
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const els = [...(e.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
            const i = els.indexOf(document.activeElement as HTMLElement);
            els[(i + (e.key === "ArrowDown" ? 1 : els.length - 1)) % els.length]?.focus();
          }}
        >
          {items.map((it, i) => {
            if (it.kind === "sep") return <div key={i} className="menu-sep" role="separator" />;
            if (it.kind === "label")
              return (
                <div key={i} className="menu-label">
                  {it.label}
                </div>
              );
            const pick = it.kind !== "action";
            return (
              <button
                key={i}
                type="button"
                role={it.kind === "toggle" ? "menuitemcheckbox" : it.kind === "radio" ? "menuitemradio" : "menuitem"}
                aria-checked={pick ? it.checked : undefined}
                aria-current={!pick && it.current ? "true" : undefined}
                className="menu-item"
                onClick={() => {
                  it.onSelect();
                  if (it.kind !== "toggle") setOpen(false);
                }}
              >
                {pick ? <span className="mk">{it.checked && <Icon name="check" size={14} />}</span> : it.icon && <Icon name={it.icon} />}
                <span className="lab">
                  {it.label}
                  {!pick && it.note && <span className="note">{it.note}</span>}
                </span>
                {"hint" in it && it.hint && <span className="hint">{it.hint}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
