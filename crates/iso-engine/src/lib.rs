//! The engine: every operation behind an IPC command or a CLI command.
//!
//! `iso-cli` and `app/src-tauri` are thin wrappers over [`Engine`], so the headless tool and
//! the app can never disagree.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result};
use iso_cache::Derived;
use iso_core::ipc::{IndexProgress, RepoSummary};
use iso_index::Index;
use iso_jobs::JobQueue;
use parking_lot::{Mutex, RwLock};

mod ai;
mod calls;
mod chapters;
mod compare;
mod diagrams;
mod edges;
mod git;
mod indexer;
mod modules;
mod noise;
mod paths;
mod precise;
mod scope;
pub mod sig;
mod story;
mod view;
mod watch;

pub use ai::{AiLayer, job_done};
pub use indexer::IndexReport;
pub use precise::PreciseReport;
pub use view::{AiHook, CachedAi};

/// Events the engine emits. The Tauri shell forwards them to the UI; the CLI prints them.
#[derive(Clone, Debug)]
pub enum Event {
    IndexProgress(IndexProgress),
    IndexDone(RepoSummary),
    /// Files whose facts changed after a watcher batch.
    FilesChanged(Vec<String>),
    JobProgress(iso_core::ipc::JobsState),
    /// The set of files changed (first listed after a walk, added, deleted): refetch the tree.
    TreeChanged,
    /// Branch, HEAD or working-tree state changed through Isoline.
    GitChanged(iso_core::ipc::GitStatus),
}

impl Event {
    /// Event name on the wire, as the UI listens for it.
    pub fn name(&self) -> &'static str {
        match self {
            Event::IndexProgress(_) => "index_progress",
            Event::IndexDone(_) => "index_done",
            Event::FilesChanged(_) => "files_changed",
            Event::JobProgress(_) => "job_progress",
            Event::TreeChanged => "tree_changed",
            Event::GitChanged(_) => "git_changed",
        }
    }

    pub fn payload(&self) -> serde_json::Value {
        let v = match self {
            Event::IndexProgress(p) => serde_json::to_value(p),
            Event::IndexDone(s) => serde_json::to_value(s),
            Event::FilesChanged(p) => serde_json::to_value(p),
            Event::JobProgress(j) => serde_json::to_value(j),
            Event::TreeChanged => Ok(serde_json::Value::Null),
            Event::GitChanged(g) => serde_json::to_value(g),
        };
        v.unwrap_or(serde_json::Value::Null)
    }
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

/// Where Isoline keeps its databases. `ISOLINE_DATA_DIR` overrides the platform default.
pub fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("ISOLINE_DATA_DIR") {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/dev.isoline.app")
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or(home)
            .join("Isoline")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"))
            .join("isoline")
    }
}

/// Database path for one repo root.
pub fn index_path(data: &Path, root: &Path) -> PathBuf {
    let key = format!(
        "{:016x}",
        iso_core::hash64(root.to_string_lossy().as_bytes())
    );
    data.join("repos").join(key).join("index.sqlite")
}

pub(crate) struct State {
    pub resolvers: Option<(u64, Arc<iso_resolve::Resolvers>)>,
    pub watcher: Option<iso_walk::watch::Watcher>,
    /// The Merkle tree, kept in memory after its first load and updated in place.
    pub tree: Option<iso_walk::MerkleTree>,
}

pub struct Engine {
    pub root: PathBuf,
    pub name: String,
    pub index: Index,
    /// `module_map` and `tree` for an index generation.
    pub(crate) module_map_cache: parking_lot::Mutex<Option<(u64, iso_core::ipc::ModuleMap)>>,
    pub(crate) tree_cache: parking_lot::Mutex<Option<(u64, iso_core::ipc::TreeNode)>>,
    /// What the scope map reads, kept until the index changes.
    pub(crate) scope_cache: scope::Cache,
    pub derived: Derived,
    pub queue: JobQueue,
    pub(crate) sink: RwLock<Option<Sink>>,
    pub(crate) state: Mutex<State>,
    pub(crate) indexing: AtomicBool,
    /// Serializes index runs (full and incremental) so writes never interleave.
    pub(crate) index_lock: Mutex<()>,
    /// Resolves Rust paths before the first index run of this process.
    pub(crate) rust_resolver: Mutex<Option<Arc<iso_resolve::rust::RustResolver>>>,
    pub(crate) ai_enabled: AtomicBool,
    pub(crate) ai_hook: RwLock<Option<Arc<dyn AiHook>>>,
    /// The git work tree the repo is in, looked up on first use.
    pub(crate) git: std::sync::OnceLock<Option<iso_git::Repo>>,
    /// Watcher batches seen; with git's own files, decides when a cached status is stale.
    pub(crate) fs_epoch: std::sync::atomic::AtomicU64,
    pub(crate) git_status_cache: Mutex<Option<(git::StatusKey, iso_core::ipc::GitStatus)>>,
    /// Serializes changes to the saved diagrams.
    pub(crate) diagrams_lock: Mutex<()>,
}

impl Engine {
    /// Open (or create) the index for a repo. Does not index; call [`Engine::index`].
    pub fn open(root: &Path) -> Result<Arc<Engine>> {
        Self::open_with_data(root, &data_dir())
    }

    pub fn open_with_data(root: &Path, data: &Path) -> Result<Arc<Engine>> {
        // dunce: no Windows verbatim prefix (\\?\C:\...), which resolvers and the UI would
        // otherwise carry around and fail to compare with ordinary paths.
        let root = dunce::canonicalize(root)
            .with_context(|| format!("no such folder: {}", root.display()))?;
        anyhow::ensure!(root.is_dir(), "not a folder: {}", root.display());
        let index = Index::open(&index_path(data, &root))?;
        index.write(|tx| {
            iso_index::meta_set(tx, "root", &root.to_string_lossy())?;
            // An upgraded extractor changes facts for unchanged files: reprocess everything once,
            // edges included (they depend on facts of other files, so all are written again).
            let v = iso_core::cache::EXTRACTOR_VERSION.to_string();
            if iso_index::meta_get(tx, "extractor_version")?.as_deref() != Some(v.as_str()) {
                tx.execute("UPDATE files SET status = 'pending', facts_hash = NULL", [])?;
                iso_index::meta_set(tx, "extractor_version", &v)?;
            }
            Ok(())
        })?;
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.to_string_lossy().into_owned());
        let ai = index
            .read(|c| iso_index::meta_get(c, "ai_enabled"))?
            .as_deref()
            == Some("1");
        remember_recent(data, &root);
        Ok(Arc::new(Engine {
            root,
            name,
            index,
            module_map_cache: Default::default(),
            tree_cache: Default::default(),
            scope_cache: Default::default(),
            derived: Derived::new(2048),
            queue: JobQueue::new(),
            sink: RwLock::new(None),
            state: Mutex::new(State {
                resolvers: None,
                watcher: None,
                tree: None,
            }),
            indexing: AtomicBool::new(false),
            index_lock: Mutex::new(()),
            rust_resolver: Mutex::new(None),
            ai_enabled: AtomicBool::new(ai),
            ai_hook: RwLock::new(None),
            git: std::sync::OnceLock::new(),
            fs_epoch: Default::default(),
            git_status_cache: Mutex::new(None),
            diagrams_lock: Mutex::new(()),
        }))
    }

    pub fn set_sink(&self, sink: Option<Sink>) {
        *self.sink.write() = sink;
    }

    pub(crate) fn emit(&self, e: Event) {
        if let Some(s) = self.sink.read().as_ref() {
            s(e);
        }
    }

    pub fn is_indexing(&self) -> bool {
        self.indexing.load(Ordering::Relaxed)
    }

    pub fn set_ai_enabled(&self, on: bool) -> Result<()> {
        self.ai_enabled.store(on, Ordering::Relaxed);
        self.index
            .write(|tx| iso_index::meta_set(tx, "ai_enabled", if on { "1" } else { "0" }))
    }

    /// Background queue state and cache hit rate, for `get_jobs`.
    pub fn jobs_state(&self) -> iso_core::ipc::JobsState {
        let (queued, running) = self.queue.sizes();
        let (hits, misses) = self.derived.stats.snapshot();
        iso_core::ipc::JobsState {
            queued: queued as u32,
            running: running as u32,
            done: self.queue.counters.done.load(Ordering::Relaxed) as u32,
            failed: self.queue.counters.failed.load(Ordering::Relaxed) as u32,
            cache_hits: hits,
            cache_misses: misses,
            hit_rate: self.derived.stats.hit_rate(),
            pending_files: self
                .queue
                .queued_targets(iso_core::jobs::JobKind::Parse, 200),
        }
    }

    pub fn set_ai_hook(&self, hook: Option<Arc<dyn AiHook>>) {
        *self.ai_hook.write() = hook;
    }

    pub fn ai_enabled(&self) -> bool {
        self.ai_enabled.load(Ordering::Relaxed)
    }
}

/// Recently opened repos, most recent first.
pub fn recent_repos(data: &Path) -> Vec<String> {
    std::fs::read_to_string(data.join("recent.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn remember_recent(data: &Path, root: &Path) {
    let r = root.to_string_lossy().into_owned();
    let mut list = recent_repos(data);
    list.retain(|x| x != &r);
    list.insert(0, r);
    list.truncate(12);
    let _ = std::fs::create_dir_all(data);
    let _ = std::fs::write(
        data.join("recent.json"),
        serde_json::to_string(&list).unwrap_or_default(),
    );
}
