// A search field for one place in the repo: a function, a file or a folder.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api } from "../ipc/api";
import { Icon } from "../components/Icon";
import { parsePlace, placeLabel, placesFor, type Place } from "../lib/storyPaths";

/** Picks a function, file or folder by search. What is typed can also be a path as it is. */
export function PlaceInput({ label, value, only, placeholder = "A function, file or folder", onPick }: { label: string; value: string; /** Offer functions only. */ only?: "symbol"; placeholder?: string; onPick(id: string): void }) {
  const [text, setText] = useState<string | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  /** What `places` answers. While it is not what is typed, the search is still under way. */
  const [answered, setAnswered] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  /** Enter was pressed before the search answered: its first place is taken when it does. */
  const wanted = useRef(false);
  const seq = useRef(0);
  const id = useId();
  const typing = text !== null && text.trim() !== "";
  useEffect(() => {
    const q = text?.trim() ?? "";
    const mine = ++seq.current;
    wanted.current = false;
    if (!q) {
      setPlaces([]);
      setAnswered(null);
      return;
    }
    const t = setTimeout(() => {
      api.search(parsePlace(q).name ?? q, 30).then(
        (h) => {
          if (seq.current !== mine) return;
          const found = placesFor(h, q).filter((p) => !only || p.kind === only);
          if (wanted.current) return pickRef.current(found[0]?.id ?? q);
          setPlaces(found);
          setAnswered(q);
          setActive(0);
        },
        () => seq.current === mine && (wanted.current ? pickRef.current(q) : (setPlaces([]), setAnswered(q))),
      );
    }, 90);
    return () => clearTimeout(t);
  }, [text]);
  const pick = useCallback(
    (x: string) => {
      setText(null);
      onPick(x);
    },
    [onPick],
  );
  const pickRef = useRef(pick);
  pickRef.current = pick;
  /** Takes the place under the cursor, or waits for the search that is under way. */
  const enter = (input: HTMLInputElement) => {
    const q = text!.trim();
    if (answered === q) pick(places[active]?.id ?? q);
    else wanted.current = true;
    input.blur();
  };
  const { path, name } = parsePlace(value);
  return (
    <div className="pp-input">
      <label className="caption" htmlFor={id}>
        {label}
      </label>
      <div className="searchbox">
        <input
          id={id}
          className="iso-search top-search"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-expanded={typing}
          aria-controls={`${id}-list`}
          aria-activedescendant={typing && places[active] ? `${id}-${active}` : undefined}
          placeholder={placeholder}
          value={text ?? placeLabel(value)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setTimeout(() => !wanted.current && setText(null), 150)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(places.length - 1, a + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
            else if (e.key === "Enter" && typing) (e.preventDefault(), enter(e.currentTarget));
            else if (e.key === "Escape") (e.stopPropagation(), setText(null), e.currentTarget.blur());
          }}
        />
        {typing && (
          <ul className="search-pop" id={`${id}-list`} role="listbox" aria-label={`${label}: matches`}>
            {!places.length && <li className="muted empty">{answered === text!.trim() ? `Nothing matches “${text!.trim()}”.` : "Searching…"}</li>}
            {places.map((p, i) => (
              <li key={p.id} id={`${id}-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => pick(p.id)}>
                <Icon name={p.kind === "symbol" ? "code" : p.kind === "file" ? "file" : "map"} />
                <code className="hn">{p.name}</code>
                <span className="hp">{p.path}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {value && name && (
        <span className="caption pp-where" title={value}>
          {path}
        </span>
      )}
    </div>
  );
}
