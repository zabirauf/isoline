// The one place that says what AI is doing here. The button names the state; the panel answers,
// in this order: what is going on, how much of the repo is described and where that text shows,
// and what can be written next, with its cost. Nothing is sent before AI is on for the repo.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AiCoverage } from "../ipc/bindings/AiCoverage";
import type { AiEstimate } from "../ipc/bindings/AiEstimate";
import type { AiScope } from "../ipc/bindings/AiScope";
import type { AiStatus } from "../ipc/bindings/AiStatus";
import { SCOPE_TEXT, asksFirst, autoMaxUsd, budgetFor, type AiJob } from "../lib/aiRuns";
import { aiState, coverageLines } from "../lib/aiState";
import { getPrefs, setPrefs, subscribePrefs } from "../lib/prefs";
import { api } from "../ipc/api";
import { SignInDialog } from "./SignInDialog";
import { Icon } from "./Icon";
import { useDismiss } from "./PickList";
import { basename, fmtInt, fmtUsd, plural } from "../lib/format";

/** Asks for the panel; with a scope, for its cost too. */
export interface AiAsk {
  n: number;
  scope?: AiScope;
}

export interface AiPanelProps {
  status: AiStatus | null;
  setStatus(s: AiStatus): void;
  coverage: AiCoverage | null;
  /** The file on screen, if any. */
  filePath: string | null;
  /** The run under way, or the one that needs a look. */
  job: AiJob | null;
  onRun(scope: AiScope, path: string | null, budgetUsd: number): Promise<void>;
  onClearJob(): void;
  ask: AiAsk;
}

export function AiPanel({ status: s, setStatus, coverage, filePath, job, onRun, onClearJob, ask }: AiPanelProps) {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [est, setEst] = useState<{ scope: AiScope; path: string | null; e: AiEstimate } | null>(null);
  const [busy, setBusy] = useState<AiScope | "status" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), box);

  // There is no event for the end of a sign-in: ask while one is pending.
  useEffect(() => {
    if (!s || s.signedIn || !s.deviceCode) return;
    const t = setInterval(() => void api.aiStatus().then(setStatus), 1000);
    return () => clearInterval(t);
  }, [s, setStatus]);
  useEffect(() => setEst(null), [filePath]);

  const state = aiState(s, job, coverage);
  const on = !!s?.signedIn && s.enabledForRepo;
  const working = state.mode === "working";
  const attempt = async (what: AiScope | "status", f: () => Promise<unknown>) => {
    setBusy(what);
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  /** The cost first. A run starts at once only when the reader chose that in Settings. */
  const price = (scope: AiScope, path: string | null) =>
    attempt(scope, async () => {
      const e = await api.aiEstimate(scope, path ?? undefined);
      if (e.requests > 0 && !asksFirst(e.costUsd, prefs)) await onRun(scope, path, budgetFor(e));
      else setEst({ scope, path, e });
    });

  useEffect(() => {
    if (!ask.n) return;
    setOpen(true);
    if (ask.scope && on && !working) void price(ask.scope, ask.scope === "file" || ask.scope === "module" ? filePath : null);
  }, [ask.n]);

  const writable: { scope: AiScope; path: string | null; title: string; get: string }[] = [
    { scope: "architecture", path: null, title: coverage?.architecture ? "Write the repo overview again" : "Repo overview", get: `What the system does, its layers, and a line about each of ${coverage ? plural(coverage.modules, "folder group") : "the folder groups"}` },
    ...(filePath
      ? [
          { scope: "file" as const, path: filePath, title: basename(filePath), get: "What the file does and a line about each function" },
          { scope: "module" as const, path: filePath, title: `Files around ${basename(filePath)}`, get: "The same for every file of its folder group" },
        ]
      : []),
    { scope: "repo", path: null, title: "The whole repo", get: "Every file and function, and the overview" },
  ];

  return (
    <div className="ai" ref={box}>
      <button type="button" className={`ai-btn m-${state.mode}`} aria-expanded={open} aria-haspopup="dialog" title={state.detail} onClick={() => setOpen(!open)}>
        {working || state.mode === "signingIn" ? <span className="spinner" aria-hidden="true" /> : <Icon name="spark" size={14} />}
        <span aria-live="polite">{state.label}</span>
      </button>
      {open && s && (
        <div className="popover ai-pop" role="dialog" aria-label="AI descriptions">
          <header>
            <h2>AI descriptions</h2>
            {s.signedIn && (
              <button type="button" className="switch" role="switch" aria-checked={s.enabledForRepo} disabled={!!busy} onClick={() => void attempt("status", () => api.aiEnable(!s.enabledForRepo).then(setStatus))}>
                <i aria-hidden="true" />
                {s.enabledForRepo ? "On for this repo" : "Off for this repo"}
              </button>
            )}
          </header>

          {state.mode === "failed" || state.mode === "partly" ? (
            <div className="ai-bad" role="alert">
              <p>{state.detail}</p>
              <div className="row-btns">
                {job && (
                  <button type="button" className="iso-btn" disabled={!!busy || !on} onClick={() => void price(job.scope, job.path)}>
                    Try again
                  </button>
                )}
                <button type="button" className="iso-btn quiet" onClick={onClearJob}>
                  Dismiss
                </button>
              </div>
            </div>
          ) : working && job ? (
            <div className="ai-now" role="status">
              <p>{state.detail}</p>
              <span className={`pbar${job.total ? "" : " indet"}`}>
                <span style={job.total ? { width: `${(job.done / job.total) * 100}%` } : undefined} />
              </span>
            </div>
          ) : job?.finished ? (
            <p className="ai-good" role="status">
              <Icon name="check" size={14} /> Wrote {plural(job.stored, "description")} about {job.path ? basename(job.path) : SCOPE_TEXT[job.scope]} for {fmtUsd(job.costUsd)}.
            </p>
          ) : on ? null : (
            <p>
              {state.mode === "signedOut" ? "A model can describe files, functions and folders in plain words. It uses your own GitHub Copilot account, and only after you turn it on for a repo. " : ""}
              {state.detail}
            </p>
          )}
          {!s.signedIn && (
            <button
              type="button"
              className="iso-btn primary"
              onClick={() => {
                setOpen(false);
                setDialog(true);
              }}
            >
              {s.deviceCode ? "Show the sign-in code" : "Sign in with GitHub"}
            </button>
          )}

          {coverage && (
            <section aria-label="What is described">
              <h3>{coverage.filesCovered || coverage.modulesCovered || coverage.architecture ? "Described so far, and where it shows" : "Nothing is described yet. This is where it would show"}</h3>
              <ul className="ai-cov">
                {coverageLines(coverage).map((l) => (
                  <li key={l.what}>
                    <b>{l.what}</b>
                    <span className="n">{l.of === 1 ? (l.done ? "written" : "not written") : `${fmtInt(l.done)} of ${fmtInt(l.of)}`}</span>
                    <span className="pbar" aria-hidden="true">
                      <span style={{ width: `${l.done ? Math.max(2, (l.done / Math.max(1, l.of)) * 100) : 0}%` }} />
                    </span>
                    <span className="caption">{l.where}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {on && (
            <section aria-label="Write more">
              <h3>Write more</h3>
              <ul className="ai-write">
                {writable.map((w) => {
                  const e = est?.scope === w.scope ? est.e : null;
                  return (
                    <li key={w.scope}>
                      <div>
                        <b>{w.title}</b>
                        <span className="caption">{w.get}</span>
                        {e && (
                          <span className="caption" role="status">
                            {e.requests === 0
                              ? "All of it is written already."
                              : `${prefs.confirmCost ? "" : `Over your limit of ${fmtUsd(prefs.askAboveUsd)}. `}About ${fmtUsd(e.costUsd)}: ${plural(e.symbols - e.cached, "description")} in ${plural(e.requests, "request")} to ${e.model}. It stops at ${fmtUsd(budgetFor(e))}.`}
                          </span>
                        )}
                      </div>
                      {e && e.requests > 0 ? (
                        <button
                          type="button"
                          className="iso-btn primary"
                          disabled={!!busy || working}
                          onClick={() => {
                            const go = est!;
                            setEst(null);
                            void attempt(go.scope, () => onRun(go.scope, go.path, budgetFor(go.e)));
                          }}
                        >
                          Write it
                        </button>
                      ) : (
                        !e && (
                          <button type="button" className="iso-btn" disabled={!!busy || working} onClick={() => void price(w.scope, w.path)}>
                            {busy === w.scope ? "Checking…" : prefs.confirmCost ? "See the cost" : "Write it"}
                          </button>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
              <label className="ai-check">
                <input type="checkbox" checked={prefs.aiAuto} onChange={(e) => setPrefs({ aiAuto: e.target.checked })} />
                Describe a file when I open it, if it costs {fmtUsd(autoMaxUsd(prefs))} or less
              </label>
            </section>
          )}
          {err && (
            <p className="err" role="alert">
              {err}
            </p>
          )}
          {(s.signedIn || s.mock) && (
            <footer>
              <span className="caption">
                {s.signedIn && <>Signed in as {s.user}. </>}
                {s.mock && "Test mode: no model is called and nothing leaves this computer."}
              </span>
              {s.signedIn && (
                <button type="button" className="link-quiet" disabled={!!busy} onClick={() => void attempt("status", () => api.aiSignOut().then(setStatus))}>
                  Sign out
                </button>
              )}
            </footer>
          )}
        </div>
      )}
      <SignInDialog
        open={dialog}
        status={s}
        setStatus={setStatus}
        onClose={(then) => {
          setDialog(false);
          if (then === "panel") setOpen(true);
        }}
      />
    </div>
  );
}
