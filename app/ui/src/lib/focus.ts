// Focus sets: what a selection depends on (accent) and what depends on it (user).
import type { FnCard } from "../ipc/bindings/FnCard";

export type Target = { kind: "fn"; id: string } | { kind: "sym"; id: string };

export interface FocusOptions {
  transitive: boolean;
  showTypes: boolean;
}

export interface FocusSets {
  deps: Set<string>;
  users: Set<string>;
  syms: Set<string>;
}

type CardLike = Pick<FnCard, "name" | "calls" | "calledBy" | "uses" | "typeUses">;

export function focusSets(cards: CardLike[], t: Target, opt: FocusOptions): FocusSets {
  const byId = new Map(cards.map((c) => [c.name, c]));
  const deps = new Set<string>();
  const users = new Set<string>();
  const syms = new Set<string>();
  const symsOf = (f: CardLike) => (opt.showTypes ? f.uses.concat(f.typeUses) : f.uses);
  const up = (n: string) =>
    byId.get(n)?.calledBy.forEach((c) => {
      if (!users.has(c)) {
        users.add(c);
        if (opt.transitive) up(c);
      }
    });
  if (t.kind === "fn") {
    const down = (n: string) => {
      const f = byId.get(n);
      if (!f) return;
      symsOf(f).forEach((s) => syms.add(s));
      f.calls.forEach((c) => {
        if (!deps.has(c)) {
          deps.add(c);
          if (opt.transitive) down(c);
        }
      });
    };
    down(t.id);
    up(t.id);
  } else {
    cards.forEach((f) => {
      if (f.uses.includes(t.id) || f.typeUses.includes(t.id)) users.add(f.name);
    });
    if (opt.transitive) [...users].forEach(up);
  }
  return { deps, users, syms };
}

export type CardState = "sel" | "dep" | "user" | "dim" | null;

/** How one card shows in the reading list for the committed selection. */
export function cardState(name: string, sel: Target | null, S: FocusSets | null): CardState {
  if (!sel || !S) return null;
  if (sel.kind === "fn" && sel.id === name) return "sel";
  if (S.deps.has(name)) return "dep";
  if (S.users.has(name)) return "user";
  return "dim";
}
