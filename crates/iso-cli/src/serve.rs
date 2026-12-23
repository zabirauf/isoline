//! `iso-cli serve`: a development and test bridge. Serves the built UI and the IPC commands
//! over HTTP on 127.0.0.1 only, so a plain browser or Playwright can drive the real engine
//! (`http://127.0.0.1:<port>/?backend=http`). The desktop app never uses it.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use crossbeam_channel::{Sender, unbounded};
use iso_core::SymbolId;
use iso_engine::{Engine, Event};
use parking_lot::{Mutex, RwLock};
use serde_json::{Value, json};

#[derive(clap::Args, Clone, Debug)]
pub struct ServeArgs {
    #[arg(long, default_value_t = 7777)]
    pub port: u16,
    /// Built UI folder (app/ui/dist).
    #[arg(long, default_value = "app/ui/dist")]
    pub ui: PathBuf,
    /// Serve terminals (a shell for any local page that can reach the port): for tests only.
    #[arg(long)]
    pub terminal: bool,
    /// Answer AI commands from a built-in mock, for tests: `mock` writes made-up text, `fail`
    /// refuses every request. No model is called and nothing leaves the machine.
    #[arg(long, value_name = "mock|fail")]
    pub ai: Option<String>,
}

/// The mock AI: stored answers are kept in the data folder, as in the app.
struct MockAi {
    ai: Arc<iso_ai::AiEngine>,
    signed_in: std::sync::atomic::AtomicBool,
    next_job: std::sync::atomic::AtomicU64,
}

impl MockAi {
    fn open(data: &Path, fail: bool) -> Result<Self> {
        let provider = iso_ai::MockProvider::with_responder(move |req| {
            // Slow enough to be seen working.
            std::thread::sleep(std::time::Duration::from_millis(150));
            if fail {
                return Err(iso_ai::AiError::Provider(
                    "the mock refuses every request".into(),
                ));
            }
            Ok(iso_ai::mock::mock_answer(&req.system, &req.prompt))
        });
        Ok(MockAi {
            ai: Arc::new(iso_ai::AiEngine::open(
                &data.join("ai_cache.sqlite"),
                Arc::new(provider),
            )?),
            signed_in: true.into(),
            next_job: 0.into(),
        })
    }

    fn status(&self, st: &State) -> Value {
        let signed_in = self.signed_in.load(std::sync::atomic::Ordering::Relaxed);
        let on = st.engine.read().as_ref().is_some_and(|e| e.ai_enabled());
        json!({
            "sidecar": if signed_in { "ready" } else { "off" }, "signedIn": signed_in,
            "user": signed_in.then_some("mock-user"), "models": [], "enabledForRepo": on,
            "mock": true, "deviceCode": null, "message": null
        })
    }

    /// The commands the app has in `app/src-tauri/src/ai.rs`, without a sidecar.
    fn dispatch(&self, st: &State, cmd: &str, args: &Value) -> Option<Result<Value>> {
        use std::sync::atomic::Ordering::Relaxed;
        let scope = || -> Result<iso_core::ipc::AiScope> {
            Ok(serde_json::from_value(
                arg(args, "scope").context("missing scope")?.clone(),
            )?)
        };
        let path = arg(args, "path").and_then(|v| v.as_str());
        Some(match cmd {
            "ai_status" | "ai_sign_in_cancel" => Ok(self.status(st)),
            "ai_sign_in" | "ai_sign_out" => {
                self.signed_in.store(cmd == "ai_sign_in", Relaxed);
                Ok(self.status(st))
            }
            "ai_enable" => (|| {
                let on = arg(args, "enabled").and_then(|v| v.as_bool());
                engine(st)?.set_ai_enabled(on.unwrap_or(false))?;
                Ok(self.status(st))
            })(),
            "ai_estimate" => (|| {
                Ok(serde_json::to_value(engine(st)?.ai_estimate(
                    &self.ai,
                    scope()?,
                    path,
                )?)?)
            })(),
            "ai_run" => (|| {
                let (eng, scope) = (engine(st)?, scope()?);
                let budget = arg(args, "budgetUsd")
                    .and_then(|v| v.as_f64())
                    .context("missing budgetUsd")?;
                let estimate = eng.ai_estimate(&self.ai, scope, path)?;
                let job_id = self.next_job.fetch_add(1, Relaxed) + 1;
                let (ai, clients) = (Arc::clone(&self.ai), Arc::clone(&st.clients));
                let path = path.map(str::to_string);
                std::thread::spawn(move || {
                    let send = |event: &str, v: Value| broadcast(&clients, event, v);
                    let res = eng.ai_run(&ai, scope, path.as_deref(), budget, &mut |p| {
                        send("ai_progress", json!(p.to_ipc(job_id)));
                    });
                    if let Ok(rep) = &res {
                        for p in &rep.leaf.updated_paths {
                            send("summary_ready", json!({ "path": p }));
                        }
                    }
                    send("ai_job_done", json!(iso_engine::job_done(job_id, &res)));
                });
                Ok(json!({ "jobId": job_id, "estimate": estimate }))
            })(),
            _ => return None,
        })
    }
}

struct State {
    ai: Option<MockAi>,
    data: Option<PathBuf>,
    engine: RwLock<Option<Arc<Engine>>>,
    clients: Arc<Mutex<Vec<Sender<String>>>>,
    terminal: bool,
    terms: iso_term::Terminals,
}

/// Sends one event to every connected event stream.
fn broadcast(clients: &Mutex<Vec<Sender<String>>>, event: &str, payload: Value) {
    let msg = json!({ "event": event, "payload": payload }).to_string();
    clients.lock().retain(|c| c.send(msg.clone()).is_ok());
}

pub fn run(data: Option<&Path>, args: ServeArgs) -> Result<()> {
    let addr = format!("127.0.0.1:{}", args.port);
    let server = tiny_http::Server::http(&addr).map_err(|e| anyhow!("bind {addr}: {e}"))?;
    eprintln!(
        "serving http://{addr}/?backend=http (UI from {})",
        args.ui.display()
    );
    let ai = match args.ai.as_deref() {
        None => None,
        Some(mode @ ("mock" | "fail")) => {
            let dir = data.map_or_else(iso_engine::data_dir, Path::to_path_buf);
            Some(MockAi::open(&dir, mode == "fail")?)
        }
        Some(other) => return Err(anyhow!("--ai takes mock or fail, not {other}")),
    };
    let st = Arc::new(State {
        ai,
        data: data.map(Path::to_path_buf),
        engine: RwLock::new(None),
        clients: Arc::new(Mutex::new(Vec::new())),
        terminal: args.terminal,
        terms: iso_term::Terminals::default(),
    });
    for req in server.incoming_requests() {
        let st = Arc::clone(&st);
        let ui = args.ui.clone();
        std::thread::spawn(move || {
            if let Err(e) = handle(&st, &ui, req) {
                eprintln!("request failed: {e:#}");
            }
        });
    }
    Ok(())
}

fn json_response(status: u16, v: &Value) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    tiny_http::Response::from_data(serde_json::to_vec(v).unwrap_or_default())
        .with_status_code(status)
        .with_header(
            "content-type: application/json"
                .parse::<tiny_http::Header>()
                .unwrap(),
        )
}

fn handle(st: &Arc<State>, ui: &Path, mut req: tiny_http::Request) -> Result<()> {
    let url = req.url().split('?').next().unwrap_or("/").to_string();
    if let Some(cmd) = url.strip_prefix("/invoke/") {
        let mut body = String::new();
        req.as_reader().read_to_string(&mut body)?;
        let args: Value = if body.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&body)?
        };
        let t = std::time::Instant::now();
        let out = dispatch(st, cmd, &args);
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        let resp = match out {
            Ok(v) => json_response(200, &v),
            Err(e) => json_response(400, &json!({ "error": format!("{e:#}") })),
        };
        // The engine's time for the command, apart from browser queueing and transfer.
        let timing = format!("Server-Timing: engine;dur={ms:.1}")
            .parse::<tiny_http::Header>()
            .expect("header");
        req.respond(resp.with_header(timing))?;
        return Ok(());
    }
    if url == "/events" {
        // Server-sent events, written straight to the socket and flushed per event: a
        // tiny_http response body goes through an 8 KB chunk buffer, which held back the last
        // events of an index run (the "done" ones) until more traffic pushed them out.
        let (tx, rx) = unbounded::<String>();
        st.clients.lock().push(tx);
        let mut w = req.into_writer();
        w.write_all(
            b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-cache\r\nconnection: keep-alive\r\n\r\n",
        )?;
        w.flush()?;
        while let Ok(msg) = rx.recv() {
            if w.write_all(format!("data: {msg}\n\n").as_bytes()).is_err() || w.flush().is_err() {
                break;
            }
        }
        return Ok(());
    }
    // Static UI.
    let rel = if url == "/" {
        "index.html".to_string()
    } else {
        url.trim_start_matches('/').to_string()
    };
    if rel.contains("..") {
        req.respond(tiny_http::Response::from_string("bad path").with_status_code(400))?;
        return Ok(());
    }
    let path = ui.join(&rel);
    match std::fs::read(&path) {
        Ok(bytes) => {
            let ct = match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
                "html" => "text/html; charset=utf-8",
                "js" | "mjs" => "text/javascript",
                "css" => "text/css",
                "woff2" => "font/woff2",
                "woff" => "font/woff",
                "ttf" => "font/ttf",
                "svg" => "image/svg+xml",
                "png" => "image/png",
                "json" => "application/json",
                _ => "application/octet-stream",
            };
            req.respond(
                tiny_http::Response::from_data(bytes).with_header(
                    format!("content-type: {ct}")
                        .parse::<tiny_http::Header>()
                        .unwrap(),
                ),
            )?;
        }
        Err(_) => {
            req.respond(tiny_http::Response::from_string("not found").with_status_code(404))?
        }
    }
    Ok(())
}

fn arg<'a>(args: &'a Value, k: &str) -> Option<&'a Value> {
    args.get(k).filter(|v| !v.is_null())
}
fn s(args: &Value, k: &str) -> Result<String> {
    arg(args, k)
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .with_context(|| format!("missing {k}"))
}
fn u(args: &Value, k: &str) -> Option<u32> {
    arg(args, k).and_then(|v| v.as_u64()).map(|x| x as u32)
}

fn engine(st: &State) -> Result<Arc<Engine>> {
    st.engine
        .read()
        .clone()
        .ok_or_else(|| anyhow!("No repo is open."))
}

fn dispatch(st: &Arc<State>, cmd: &str, args: &Value) -> Result<Value> {
    if let Some(out) = st.ai.as_ref().and_then(|m| m.dispatch(st, cmd, args)) {
        return out;
    }
    Ok(match cmd {
        "open_repo" => {
            let path = s(args, "path")?;
            if let Some(old) = st.engine.write().take() {
                old.stop_watch();
                old.set_sink(None);
            }
            let eng = crate::open(Path::new(&path), st.data.as_deref())?;
            let clients = Arc::clone(&st.clients);
            eng.set_sink(Some(Arc::new(move |e: Event| {
                let msg = json!({ "event": e.name(), "payload": e.payload() }).to_string();
                clients.lock().retain(|c| c.send(msg.clone()).is_ok());
            })));
            if let Some(m) = &st.ai {
                let ai = Arc::clone(&m.ai);
                eng.set_ai_hook(Some(Arc::new(iso_engine::AiLayer { ai })));
            }
            *st.engine.write() = Some(Arc::clone(&eng));
            let bg = Arc::clone(&eng);
            std::thread::spawn(move || {
                if let Err(e) = bg.index() {
                    eprintln!("index failed: {e:#}");
                }
                let _ = bg.start_watch();
            });
            serde_json::to_value(eng.summary()?)?
        }
        "repo_summary" => serde_json::to_value(engine(st)?.summary()?)?,
        "get_tree" => serde_json::to_value(engine(st)?.tree()?)?,
        "get_file_view" => serde_json::to_value(engine(st)?.file_view(&s(args, "path")?)?)?,
        "get_flow" => {
            serde_json::to_value(engine(st)?.flow(&s(args, "path")?, &s(args, "unit")?)?)?
        }
        "get_source" => serde_json::to_value(engine(st)?.source(
            &s(args, "path")?,
            u(args, "start"),
            u(args, "end"),
        )?)?,
        "get_impact" => {
            let id = SymbolId::from_hex(&s(args, "symbol")?).context("bad symbol id")?;
            let t = arg(args, "transitive")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            serde_json::to_value(engine(st)?.impact(id, t)?)?
        }
        "get_module_map" => serde_json::to_value(engine(st)?.module_map()?)?,
        "get_scope" => {
            let show: Vec<String> = arg(args, "show")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            serde_json::to_value(engine(st)?.scope_showing(&s(args, "path")?, &show)?)?
        }
        "get_scope_link" => serde_json::to_value(engine(st)?.scope_link(
            &s(args, "path")?,
            &s(args, "from")?,
            &s(args, "to")?,
        )?)?,
        "get_entry_points" => serde_json::to_value(
            engine(st)?.entry_points(&s(args, "path")?, u(args, "limit").unwrap_or(12) as usize)?,
        )?,
        "get_story" => serde_json::to_value(engine(st)?.story(
            &s(args, "path")?,
            &s(args, "unit")?,
            u(args, "depth").unwrap_or(2),
        )?)?,
        "find_paths" => serde_json::to_value(engine(st)?.find_paths(
            &s(args, "from")?,
            &s(args, "to")?,
            u(args, "limit").unwrap_or(5) as usize,
        )?)?,
        "change_story" => {
            let c = serde_json::from_value(arg(args, "comparison").context("comparison")?.clone())?;
            serde_json::to_value(engine(st)?.change_story(&c)?)?
        }
        "diagrams" => serde_json::to_value(engine(st)?.diagrams()?)?,
        "diagram_save" => {
            let d = serde_json::from_value(arg(args, "diagram").context("diagram")?.clone())?;
            serde_json::to_value(engine(st)?.save_diagram(d)?)?
        }
        "diagram_delete" => serde_json::to_value(engine(st)?.delete_diagram(&s(args, "id")?)?)?,
        "get_tree_packed" => serde_json::to_value(engine(st)?.tree_packed()?)?,
        "get_architecture" => serde_json::to_value(engine(st)?.architecture()?)?,
        "search" => serde_json::to_value(
            engine(st)?.search(&s(args, "query")?, u(args, "limit").unwrap_or(30) as usize)?,
        )?,
        "get_jobs" => serde_json::to_value(engine(st)?.jobs_state())?,
        "rename_module" => {
            let name = arg(args, "name")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let color = arg(args, "color")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            serde_json::to_value(engine(st)?.rename_module(
                &s(args, "id")?,
                name.as_deref(),
                color.as_deref(),
            )?)?
        }
        "git_status" => serde_json::to_value(engine(st)?.git_status()?)?,
        "git_refs" => serde_json::to_value(engine(st)?.git_refs()?)?,
        "git_switch" => {
            let create = arg(args, "create")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            serde_json::to_value(engine(st)?.git_switch(&s(args, "name")?, create)?)?
        }
        "git_fetch" => serde_json::to_value(engine(st)?.git_fetch()?)?,
        "git_prs" => {
            serde_json::to_value(engine(st)?.git_prs(&s(args, "query")?, &s(args, "prState")?))?
        }
        "compare" => {
            let three_dot = arg(args, "threeDot")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let base = arg(args, "base").and_then(|v| v.as_str()).unwrap_or("");
            let head = arg(args, "head").and_then(|v| v.as_str()).unwrap_or("");
            serde_json::to_value(engine(st)?.compare(base, head, three_dot, u(args, "pr"))?)?
        }
        "compare_file" => {
            let old = arg(args, "oldPath").and_then(|v| v.as_str());
            serde_json::to_value(engine(st)?.compare_file(
                &s(args, "base")?,
                &s(args, "head")?,
                &s(args, "path")?,
                old,
            )?)?
        }
        "launch_args" => json!({ "repo": null, "open": null }),
        "recent_repos" => serde_json::to_value(iso_engine::recent_repos(
            &st.data.clone().unwrap_or_else(iso_engine::data_dir),
        ))?,
        "ai_status" | "ai_sign_in" | "ai_sign_in_cancel" | "ai_sign_out" | "ai_enable" => json!({
            "sidecar": "off", "signedIn": false, "user": null, "models": [],
            "enabledForRepo": false, "mock": false, "deviceCode": null,
            "message": "AI summaries are not available over the HTTP bridge."
        }),
        "ai_texts" => {
            let paths: Vec<String> = arg(args, "paths")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            serde_json::to_value(engine(st)?.ai_texts(&paths)?)?
        }
        "ai_coverage" => serde_json::to_value(engine(st)?.ai_coverage()?)?,
        "ai_requests" => json!([]),
        "ai_request" | "ai_requests_clear" => Value::Null,
        "ai_config" | "ai_set_config" => {
            return Err(anyhow!(
                "AI settings are not available over the HTTP bridge."
            ));
        }
        c if c.starts_with("term_") && !st.terminal => {
            return Err(anyhow!(
                "Terminals are off: start `iso-cli serve` with --terminal."
            ));
        }
        "term_native" => json!(iso_term::NATIVE),
        "term_open" => {
            let n = |k: &str| arg(args, k).and_then(|v| v.as_u64());
            let opts = iso_term::OpenOptions {
                cwd: arg(args, "cwd").and_then(|v| v.as_str()).map(PathBuf::from),
                cols: n("cols").unwrap_or(80) as u16,
                rows: n("rows").unwrap_or(24) as u16,
                cell_w: n("cellW").unwrap_or(8) as u32,
                cell_h: n("cellH").unwrap_or(16) as u32,
                theme: arg(args, "theme").cloned().filter(|v| !v.is_null()),
            };
            // Frames and output go out on the event stream, tagged with the terminal.
            let (c1, c2) = (Arc::clone(&st.clients), Arc::clone(&st.clients));
            let id = Arc::new(std::sync::atomic::AtomicU32::new(0));
            let id2 = Arc::clone(&id);
            let info = st.terms.open(
                opts,
                move |o| {
                    let id = id2.load(std::sync::atomic::Ordering::Acquire);
                    match o {
                        iso_term::Out::Frame(j) => broadcast(&c1, "term_frame", json!({ "id": id, "frame": serde_json::from_str::<Value>(&j).unwrap_or(Value::Null) })),
                        iso_term::Out::Bytes(b) => broadcast(&c1, "term_bytes", json!({ "id": id, "data": String::from_utf8_lossy(&b) })),
                    }
                    true
                },
                move |id, code| broadcast(&c2, "term_exit", json!({ "id": id, "code": code })),
            )?;
            id.store(info.id, std::sync::atomic::Ordering::Release);
            serde_json::to_value(info)?
        }
        "term_input" => {
            st.terms.input(
                u(args, "id").context("id")?,
                arg(args, "input").cloned().unwrap_or(Value::Null),
            )?;
            Value::Null
        }
        "term_copy" => json!(st.terms.copy(u(args, "id").context("id")?)?),
        "term_write" => {
            st.terms
                .write(u(args, "id").context("id")?, &s(args, "data")?)?;
            Value::Null
        }
        "term_resize" => {
            let n = |k: &str| u(args, k).unwrap_or(0) as u16;
            st.terms
                .resize(u(args, "id").context("id")?, n("cols"), n("rows"))?;
            Value::Null
        }
        "term_close" => {
            st.terms.close(u(args, "id").context("id")?);
            Value::Null
        }
        other => return Err(anyhow!("unknown command {other}")),
    })
}
