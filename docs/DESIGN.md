# Isoline: how it helps you understand code

This replaces the three-views-per-file idea as the centre of the app. The engine stays: fast,
deterministic, local, indexed once. What changes is what it shows and in what order.

## What was wrong (measured 2026-12-22)

| Finding | Evidence |
| --- | --- |
| The module map cannot work on a large repo | openclaw: 637 modules, 8,465 links, 379 modules in one cycle. Longest-path layers put a cycle in one column. Leaving out tests and type-only imports still leaves a 298-module cycle |
| Tests hide the design | About half of openclaw's lines, and half of its module links, come from tests |
| File pages missed code | Methods whose type is declared in another file had no card: 77 of this repo's 576 Rust methods, all 12 in `indexer.rs`. Fixed |
| Most calls lead nowhere | 6% to 25% of call sites link to repo code (repeat calls are undercounted). Built-ins are most of the rest; methods on typed values are the part to recover |
| Compare shows how much changed | Modules ranked by changed lines; no order, no starting point |

And what the same index can do well:

- One folder at a time, 99% of openclaw's folder views need 13 boxes or fewer (largest: 187,
  a folder of plugins). About 10% of import weight goes against the best order.
- Three calls deep from a likely entry point: a median of 4 modules and 28 messages (90th
  percentile: 11 and 102).

## What the research says

Strength of evidence matters here: most experiments used small systems and few people, and no
study tests any visualization near 60k files.

- The hardest and most frequent questions are about reach: what does this change affect, how does
  A get to B (LaToza & Myers 2010). A tool that searches call paths and hides the rest raised
  success from 14% to 78% (REACHER 2011, n=12).
- Whole-system graphs fail, in studies and in every practitioner thread read. Path finding gets
  hard near 50 nodes in a dense graph.
- The plain folder tree beats clustering algorithms for some systems (Lutellier 2017).
- Trace diagrams get readable by folding loops **and** grouping participants; either alone does
  little (SDExplorer 2018).
- Reviewers find far more in small changes: 76% against 36% for one defect type (Baum 2019, n=50).
  10% of 1,355 developers think alphabetical file order is best.
- Haystack tried reviewing on a call-graph canvas; testers were confused, and it moved to an
  ordered narrative.
- A wrong edge costs trust in the whole picture. Models are for names and prose, not edges.

## Principles

1. **A question first, not a map.** Every view answers one: what is in here, where does this start,
   what happens when this runs, how does A reach B, what does this change do.
2. **One level at a time.** About 12 boxes; opening a box shows its parts. Never the whole graph.
   Which 12 is a choice about what matters, not only about size, and the same goes for which
   calls a story shows first.
3. **One relation per view, named with a verb.** Links say *uses* or *calls*, and clicking one
   shows the lines that prove it.
4. **Say what is hidden.** Tests, built-ins and unknown calls are counted where they were left out.
5. **The parser owns every box and arrow.** Uncertain ones look uncertain. A model may name and
   describe; the app is complete without it.
6. **Position means something and stays put.** Users on top, foundations at the bottom. Opening
   something does not move what is already there.
7. **Code is one click away**, beside the diagram.
8. **Work happens once, at index time or on first use,** then comes from the cache.

9. **Every place can be left and found again.** A trail says where you are, and Back gives a place
   back as you left it. Without this, going deeper costs more than it gives.
10. **Plain words on the outside.** The app says *Flows*, *Changes*, *Connect two places* and *folder
    group*; the code and the IPC keep *story*, *compare*, *path* and *module*.

## How a reader gets around

There are three questions in the bar, and each is a place: **Map** (what is in here), **Flows** (what
happens when it runs) and **Changes** (what is different). A trail under the bar shows the steps from
the repo down to where the reader is, for a function and a flow too, so a flow is not a dead end: its
file and folders are one click up. What each page shows first and what a click adds is in
`docs/ux/progressive-disclosure.md`.

## The views

**Map** (`get_scope`): the first page. One folder as rows of boxes, users first. A folder with
more parts than fit gives its boxes to the parts that matter most: size, how much the other
parts lean on it or it on them, and how much of what runs from the entry points passes through
it. A file where a program starts always gets a box. The rest is a row of names under the map,
most important first, and any of them can be drawn. Each box has its size and what it is for,
with the file that sentence came from; a folder with no sentence of its own says what it holds
or what others use most from it, never a child's description. Links are quiet until a box is
selected. A link that is not a call or an import, such as the commands a UI sends to its
backend, is drawn dotted and named. Beside the map, *Start here*: entry points, each opening
its story; where a folder has none, the functions most used from outside it.

**Flow** (`get_story`; the code calls it a story): what happens when a function runs, followed across files. One model, three
drawings: **sequence** (who calls whom, in order), **data flow** (what is passed and returned, and
which stores and services it reaches) and **architecture** (the folders it crosses). The reader
folds, groups, hides, renames and annotates, saves the result, and copies it as Mermaid or SVG.
Saved diagrams keep the choices, not the picture, so they follow the code. These are *possible*
calls read from the source, not a recording of a run, and the view says so.

A story opens on the calls that matter. Each call gets a score from what the index knows: how
much the callee reaches, how far away it lives, whether it is awaited or its result returned,
whether it is the last hand-off, and, against it, being a small helper with many callers. A
function shows its five to nine strongest calls in source order; the rest fold in place into a
counted row that opens on a click, and *All* shows everything. Solid means the call was
followed through an import or a declared type. Dashed means it goes through an interface or a
trait. Dotted means the target is unknown.

**Connect two places** (`find_paths`): how A reaches B, most telling first, only the functions on the way.
Shortest first was wrong between folders: the shortest way is always a shared helper. Small
helpers with many callers are passed through last, each path gets its own end, and a path out
of a folder starts where the folder is entered. When there is no path the page says how far
the search got from each side and lists the reached functions whose calls it could not follow,
with their lines, so the reader knows where to look.

**File**: the map around the file on the left (who uses each thing in it, by folder, code before
tests, each use opening its line; how its functions call each other; what it uses), or its code; on
the right what the file is for (its own comment first, then a model's words, marked) and its
functions, one line each. A function opens in place: what it does, the way into its flow, who uses
it, its signature, what it calls. Everything the page says about calls comes from the story engine,
so the two cannot disagree.

**Changes** (`change_story`): a comparison or pull request as chapters. Files that belong together
are together; what others depend on comes first; tests sit with what they test. Each chapter has a
small diagram, then its diffs, and a count of what has been read. The file list stays.

**What a model wrote** (`ai_texts`, `ai_coverage`) shows in all of these where the authors wrote
nothing or less, always marked, and always from the cache: a page looks up the files it draws and
never starts a request. One status in the bar says whether AI is off, writing, failed and why, or how
much of the repo is covered.

## Budgets

Measured on openclaw (64k files) on a laptop: `get_scope` under 50 ms after the first call,
`get_story` at depth 3 under 100 ms (about 40 ms), `find_paths` under 300 ms (up to about
150 ms, including the trail when nothing is found), `change_story` under 100 ms after
the comparison. No view draws more than about 60 boxes; larger answers are grouped or folded.
