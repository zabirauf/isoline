# How Isoline shows one thing at a time

What is on screen first, what a click adds, and how the reader gets back. Rewritten on 2026-12-23
with the interface: the earlier version described Glance, Read and Dig levels, a dependency map
and a call-flow pane that no longer exist. Why the views are what they are is in `docs/DESIGN.md`.
The rules for colors and components are in `docs/handoff/design-system/project/README.md`.

---

## 1. The frame

| Part | What it answers |
|---|---|
| Bar | Which repo and branch, and three questions: **Map** (what is in here), **Flows** (what happens when it runs), **Changes** (what is different). Search, the AI status, help and the rest are on the right. |
| Trail | Where the reader is, as steps from the repo down, each one a way up. Back and Forward stand in front, with a list of the places visited. |
| Page and panel | The drawing or the code on the left, what is known about the selected thing on the right. |

- **Back gives a place back as it was left:** level, selection, scroll, zoom, opened calls, opened
  functions, filter. Each entry of the history (`lib/history.ts`) keeps what its page said about
  itself (`lib/kept.ts`). Two visits of one place are two entries.
- Back is the button, ⌘[ , ⌥← and the mouse's back button. Forward is ⌘], ⌥→ and the forward button.
  Backspace goes up one level.
- The file tree is a drawer (⌘B), closed at first: the map is the way in.

## 2. What each page shows first, and what a click adds

| Page | First | One click further |
|---|---|---|
| Map | One folder as boxes with a name, a size and one sentence. Contour lines on a box say how much is inside. | A click on a box goes in. The `i` on it (or Space) opens its details without going in. A click on a line shows the lines of code behind it. |
| Flows | The places where the repo starts running, and a field for any function. | One flow. Also here: Connect two places, saved drawings, and the major paths a model named. |
| A flow | The calls that matter, two levels deep. | `+N` opens a call in place. Depth, data flow and architecture are one switch. The inspector shows the selected call and its code. |
| File | The map around the file (used by, inside, uses) and the list of its functions, one line each. | A function opens in place: what it does, *See what happens when it runs*, who uses it, signature, calls. *Code* swaps the map for the text. |
| Changes | *Read in order*: chapters, the core of the change first. | *All files* and *Impact*. How the two sides are compared is in the menu beside them. |
| About this repo | The overview a model wrote, or the offer to write it. | Folder groups, how they depend on each other, languages. |

One click does the thing it says. There are no double clicks to learn.

## 3. First run and empty places

- **The guide** (`shell/Guide.tsx`) runs once, on the reader's own repo: five cards, one at a time,
  each beside the real thing. Doing the thing goes on to the next card. Nothing is covered by a
  dimmed layer, and it ends with ×, Esc or *Done*. It is under **?** and in Settings as *Show me around*.
- **An empty place says what goes there and offers the next step** with real names from this repo:
  Connect offers pairs that do reach each other, a function without calls offers others in its
  file, equal branches offer the last commits.
- Waiting is said only when it takes longer than a third of a second.

## 4. AI, said plainly

- One status in the bar: off, signing in, writing 3 of 40, failed, partly failed, or *N of M files*.
- Its panel says why, what is covered and **where each kind of text shows**, and what can be written
  next. *See the cost* comes before *Write it*.
- Text a model wrote starts with the mark **AI**; its hover text names the model. The authors' own words
  come first where there are any.
- Map, flows, connect and chapters show stored text (`ai_texts`). They look up only the files on
  screen and never start a request.
- A failure stays visible, with its reason and *Try again*, until it is dismissed or a run succeeds.

## 5. Signatures and links

### Token per origin

Use existing tokens only. Each origin has a non-color cue at rest. The cursor and the peek are a second cue, not the only one.

| Origin (`targets[].origin`) | Color | Non-color cue at rest | Cursor | Click |
||||||
| Type in this file (`local`) | `accent` | weight 600, no fill. This matches `tk-def` and the CodeBlock rule "defined in this file = accent". | pointer | Go to definition in this file |
| Imported from the repo (`imported`) | `ext` | `ext-soft` fill, `radius-4`, padding 0 3px. Same shape as `iso-chip-ext`. | pointer | Open the defining file at the type |
| External package (`external`) | `ext` | 1px `line` outline, no fill, `radius-4` | pointer | Pin the peek. There is no file to open. |
| Builtin or primitive (`builtin`) | `muted` | plain, regular weight. Same token as built-ins in FlowStep (`iso-k-param`). | default | None. Peek on hover. |
| Unknown (no target) | `ink` | plain, regular weight | default | None. The peek says "Not resolved". |

Rationale: `ext` already means "from outside the file", so repo and package types share it and fill versus outline separates them, with no new hue ("Color is meaning"). Builtins say nothing about this codebase, so they get the quietest token. Builtin and unknown differ only in color, but neither is interactive and a builtin's name identifies it.

- **Links** have no underline at rest; on hover they get one, and the pointer. Holding ⌘ (Ctrl)
  underlines every go-to-definition target in the pane under the pointer.
- **One rule for clicks:** a name opens the thing here; a type or a path goes to its definition;
  ⌘-click always goes to the definition. In Monaco the click counts on mouse-up, if the pointer moved
  4 px or less, so text can be selected.
- Every target is a focusable button. On the map the arrow keys move between boxes, Enter goes in,
  Space opens the details. All shortcuts are listed under **?**.

---

## 6. Definition peek (new component `iso-peek`)

| Aspect | Decision |
|---|---|
| Trigger | 400ms of pointer rest on a target, or keyboard focus resting for 400ms. Once a peek has been open, it is "warm" for 800ms: hovering another target swaps the content with no delay. |
| Grace | 150ms to move the pointer from the token into the peek. The peek closes 200ms after the pointer leaves both. |
| Position | Below the token. It flips above when space runs out and never covers the token. It uses the existing `.popover` surface (`surface`, `line` border, `radius-9`). |
| Size | Width 320–520px. Max height 360px. The code area shows up to 14 lines and scrolls inside the peek. |
| Pin | Clicking inside the peek, scrolling its code, or Shift+Enter pins it. A pinned peek shows "Close (Esc)". Only one peek is pinned at a time. |
| Dismiss | Unpinned: pointer leaves, Esc, or the pane under it scrolls. Pinned: Esc, "Close (Esc)", or a click outside. |
| Nesting | Types inside the peek's signature or code are links. Clicking one replaces the peek content in place and adds a breadcrumb (`AgentHarness › RunAttempt`), the same model as the call-flow breadcrumb. Hovering inside a peek never opens a second peek. ⌘-click or "Go to it" does a real go-to-definition. |
| Monaco | Turn off Monaco's own hover (`hover: {enabled:false}`). Drive the same `iso-peek` from `onMouseMove` + `linkAt`, so code and cards show one peek. This replaces the markdown `registerHoverProvider` content. |

Content, top to bottom:

```
┌─────────────────────────────────────────────────────────┐
│ INTERFACE  AgentHarnessAttemptParamsV2                  │  mono-tag kind · name in its origin token
│ src/agents/harness/types.ts · L41–58                    │  caption, muted; path is a link
│ Parameters for one attempt: session, prompt and policy. │  doc, clamped to 3 lines + "More"
│ ┌──────────────────────────────────────────────────────┐│
│ │41 export interface AgentHarnessAttemptParamsV2 {     ││  iso-code, real line numbers,
│ │42   session: SessionRef;                             ││  types inside are links
│ │…                                                     ││
│ └──────────────────────────────────────────────────────┘│
│ Show all · 18 lines                          Go to it     │
└─────────────────────────────────────────────────────────┘
```

- **Header** renders at once from `targets[]`. **Source** loads lazily via `get_source(path,start,end)`, cached by range, with "Loading lines 41–58…" meanwhile.
- **Origin line:** local "this file · L23–41"; imported: repo path and range; external "`zod` · package · node_modules/zod/lib/types.d.ts · L88"; builtin "built-in · TypeScript".
- **External with a path:** declaration source labeled "Declaration (package)", no "Go to it" (outside the index). **Builtin or no path:** kind, name, doc, signature, then muted "No source in this repo."
- **Unknown:** "Not resolved. Isoline found no definition for `Foo` in this file's imports."
- **Local function:** the card's description and line range instead of code; "Go to it" focuses the card.
