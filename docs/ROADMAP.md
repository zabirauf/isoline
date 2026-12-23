# Roadmap: from structure browser to understanding tool

Written 2026-12-22, after two independent looks at the app as merged in `1b8c7ce`:

- **A fresh-eyes review.** Someone who had not seen the design used the app on openclaw
  (64,228 files) and on this repo, tried to answer real questions with the app alone, checked
  42 drawn calls against the source, and timed the main actions.
- **A research pass** over the tools and studies of 2024 to 2026: code search, generated
  wikis and code maps, review tools, code graphs for coding agents, and what turned similar
  tools into platforms or ended them.

`docs/DESIGN.md` says why the app works the way it does. This file says what is still wrong
and what to build next, in order.

## Where the app stood

The review's score: **5 out of 10 as an understanding tool, 9 out of 10 as a fast structure
browser.** The app gets you to the right area quickly, and then you still read code.

| Question | Repo | Score |
| --- | --- | --- |
| What is it, what are its main parts | openclaw | 6 |
| What happens when it starts | openclaw | 6 |
| How a chat message reaches the model | openclaw | 2 |
| Where configuration is loaded and who uses it | openclaw | 6 |
| What breaks if I change this function | openclaw | 4 |
| What are the parts | isoline | 8 |
| What happens when a repo is opened | isoline | 5 |
| How a story is built | isoline | 8 |
| Review a 125-file change | isoline | 5 |

What held up:

- **Speed.** Nothing took longer than 0.85 s on openclaw; most actions took under 0.1 s.
- **Resolved calls are right.** 34 of 42 sampled calls were shown correctly (TypeScript 16
  of 18, Rust 13 of 19, Python 5 of 5). None of the 8 misses pointed at the wrong function:
  they were calls the engine could not follow or left out.
- **The Map**, one folder at a time with its users on top, and evidence one click away.
- **Saying what is hidden**: counts of unknown, folded and left-out calls.

What did not:

1. Flows through an alias, a re-export, a registry or a process boundary could not be
   followed, so the question people most want answered had no answer.
2. Rust stories dropped method calls on local variables and calls inside closures.
3. The file page used a weaker resolver than the Story view and contradicted it.
4. Nothing ranked what matters: a story was every call in source order, the Map chose its
   boxes by size, and paths came shortest first, which between folders means a shared helper.
5. Change chapters were files in dependency order under titles made of symbol names.
6. Search matched names only and ranked test fixtures above real code.

## What the research adds

Each line names its source. The full report with a link for every claim was written
alongside this file; the links below are the ones the conclusions lean on.

- **Reordering a pull request is where review tools went, with a model doing it.** Devin
  Review, CodeRabbit Explain and others regroup and reorder a change. CodeRabbit's
  documentation says its grouping can differ from one run to the next. Isoline's chapters are
  computed, so they are the same every time and take well under a second.
  ([Devin Review](https://cognition.com/blog/devin-review),
  [CodeRabbit](https://docs.coderabbit.ai/pr-reviews/change-stack))
- **Model-drawn architecture is weak, and model prose drifts.** A study of 4,137 generated
  architecture views found they work at the wrong level of detail
  ([arXiv 2603.21178](https://arxiv.org/abs/2603.21178)). Generated summaries matched what the
  code does far less often on harder code ([arXiv 2602.17838](https://arxiv.org/abs/2602.17838)).
  This supports the rule that the parser owns every box and arrow.
- **Generated overview files do not help coding agents.** They lowered task success slightly
  and raised cost ([arXiv 2602.11988](https://arxiv.org/abs/2602.11988)).
- **A code graph makes agents cheaper, not reliably better.** Fewer tool calls, mixed results
  on success; the gains show up on hidden dependencies and impact questions
  ([arXiv 2602.20048](https://arxiv.org/abs/2602.20048),
  [arXiv 2603.27277](https://arxiv.org/abs/2603.27277)). Anything built for agents here should
  be measured with and without.
- **Review bots have not fixed the review bottleneck.** What helped reviewers was being
  pointed at where to look ([arXiv 2611.18939](https://arxiv.org/abs/2611.18939),
  [arXiv 2611.22793](https://arxiv.org/abs/2611.22793)).
- **Precise whole-repo graphs go unread.** The founders of one diagram tool reported that
  almost nobody read code in their exact static graphs
  ([Show HN](https://news.ycombinator.com/item?id=46112279)). Small, question-sized drawings
  are the ones that get used.
- **Tours curated by a person beat generated ones** on comprehension
  ([arXiv 2603.25391](https://arxiv.org/abs/2603.25391)).

Only the existence and titles of these sources were re-checked after the research pass; the
figures are as the report quotes them.

## The list, in order

Size: small is days, medium is one to three weeks, large is more.

### Done in the change that added this file

| # | What | Why |
| --- | --- | --- |
| 1 | Follow calls through local aliases, re-exports, Rust locals and closures, and from the UI to its backend commands | Without it the main flows cannot be traced |
| 2 | File page rebuilt on the Story view's calls, with the file's neighbourhood in place of the old drawings | It contradicted the Story view and said little |
| 3 | Rank what matters: stories open on the calls that matter, the Map gives boxes to the parts that carry the flows | A transcript is not an explanation |
| 4 | Paths ordered by how telling they are; when there is no path, show where the trail stops | Shortest first surfaces helpers |

`docs/STATUS.md` has what each of these does and what is still missing in them.

### Next: review

| # | What | Why | Size |
| --- | --- | --- | --- |
| 5 | Group chapters into a few parts by the entry point each serves; keep `tests/x.rs` with the source it tests; cap a chapter near 600 changed lines; changed docs first; an entry-points-first order | A 125-file change came out as 53 flat chapters, 41 of them one file | Medium |
| 6 | Mark each hunk as moved, renamed, formatting only, signature or behaviour, and fold the mechanical ones with a count | Shipped by every current review tool; fold only on exact structural equality, since a wrong "mechanical" label hides a real change | Medium |
| 7 | Per chapter, plain reasons to look closely (outside callers, changed signature still called elsewhere, no test, part of a cycle) | Pointing reviewers at where to look is what the studies support; show facts, not a score | Small to medium |
| 8 | The pull request description and commit messages beside the chapters, and a list of what the change touches that none of them mention | Unplanned changes are a main cause of failed reviews of large or generated changes | Small to medium |
| 9 | Fix the false "new package" claim (glob imports are not counted) and drop `std` and `react` from package changes | A wrong claim in the overview costs trust | Small |

### Next: ways in

| # | What | Why | Size |
| --- | --- | --- | --- |
| 10 | Search over words in names, paths and doc comments, and text search over source | Search is the only way in when you do not know a name | Medium |
| 11 | Start from a question: a phrase gives candidate starting points, then a story or a path between them. A model may rank real places; it never invents one | The most praised trait of the code-map tools | Medium |
| 12 | Everything that reaches a function, up to the entry points, grouped by folder, with the tests that cover it | The engine already answers this (1,609 callers in 83 ms); the screen shows direct callers only | Small to medium |
| 13 | More edges across indirection: handlers registered and looked up by key, events, routes, interface to implementations | Large systems are islands without them | Medium to large |

### Next: meaning

| # | What | Why | Size |
| --- | --- | --- | --- |
| 14 | A line of purpose for every folder, file and exported function, shown with where it came from (doc comment, README, model), cached by content hash, marked stale when the code changes | With AI off the app shows structure but not meaning | Medium |
| 15 | Each sentence a model writes tied to the lines or links it rests on; names that are not in the index flagged | Developers want to check, not be told | Small to medium |

The two reports disagree here. The review calls stated purpose the biggest missing piece. The
research shows generated overviews drift from the code. The way through is the one above:
summaries stay optional, each sentence points at its evidence, and nothing a model writes
ever becomes a box or an arrow.

### Later: new capability

| # | What | Why | Size |
| --- | --- | --- | --- |
| 16 | A git-history layer on the Map and in chapters: hotspots, files that usually change together, how recently and by how many people | Both reports ask for it; it would also improve chapter grouping | Medium |
| 17 | Tours: an ordered list of saved views and code locations with notes, stored in the repo, written by a person, warned about when an anchor no longer resolves | Curated tours measurably help newcomers | Medium |
| 18 | Stories for Go, Java and C#, with SCIP as the precise path | Go files have no story at all today | Medium each |
| 19 | Test evidence in chapters, and optional coverage import | Says which changed code a test reaches | Small to medium |
| 20 | Data views: stores, files, environment variables and config keys a flow reads and writes | "Data flow" today is a view of declared types | Large |
| 21 | Import a recorded trace to mark which possible calls did happen | Asked for often; no study yet shows it helps | Large |
| 22 | A workspace of several repos | The largest measured gains for agents are across repos | Large |

### Later: platform

| # | What | Why | Size |
| --- | --- | --- | --- |
| 23 | `iso-cli mcp`: a handful of task-level tools for coding agents (impact, paths, story, scope, chapters, search) that return source lines, with a test harness that runs tasks with and without it | Every comparable tool added one; the evidence is mixed, so measure and publish | Small to medium |
| 24 | A GitHub Action that posts one reading guide on a pull request and updates it in place; a `--check` mode that fails when a saved diagram or tour no longer resolves | Review tools won adoption by living in the pull request | Small to medium |
| 25 | The repo as the shared store (`.isoline/` for diagrams, tours and names), a self-contained HTML export, and a versioned JSON schema | How the open tools share, with no service to run | Medium |
| 26 | Open in the user's editor at a line, links from the editor back into a view | The code maps people keep are the ones next to their editor | Medium |
| 27 | Language packs (query files plus SCIP import) as the one extension point | A general plugin API was tried elsewhere and withdrawn | Small to medium |
| 28 | Signed builds; the views checked in each system's webview and with a screen reader | Known gaps | Small |

## What to avoid

- **A model that draws boxes or arrows.** See the studies above.
- **A bot that leaves line comments on pull requests.** Many funded products do this, and
  noise is why teams turn them off.
- **Generating wiki prose or an overview file for agents.** Measured to cost more and help
  less.
- **Chat as the main screen.**
- **A graph query language, or many low-level tools for agents.** Agents skip tools they are
  not told when to use.
- **A hosted collaboration service.** Several code visualization services have shut down.
- **A general plugin API.**
- **One risk score for a change.** Show the reasons.

## Open questions

- Whether a code graph improves the results of current coding agents, as opposed to their
  cost, is unsettled. Item 23 should settle it for this tool.
- No controlled study shows that grouped and ordered review finds more defects. The support
  is surveys, prototypes and what products converged on.
- How much summaries close the gap between structure and meaning was not measured: neither
  look turned AI on.
- Nothing here was tested in the desktop window on Windows or Linux.
