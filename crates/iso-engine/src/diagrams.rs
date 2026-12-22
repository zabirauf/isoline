//! Diagrams the user saved, one JSON file per repo next to its index.

use std::path::PathBuf;

use anyhow::{Context, Result};
use iso_core::ipc::Diagram;

use crate::Engine;

impl Engine {
    fn diagrams_file(&self) -> PathBuf {
        self.index.path().with_file_name("diagrams.json")
    }

    /// Saved diagrams, last changed first. A file that does not parse is an error, not an empty
    /// list: saving over it would lose the user's diagrams.
    pub fn diagrams(&self) -> Result<Vec<Diagram>> {
        let p = self.diagrams_file();
        if !p.exists() {
            return Ok(Vec::new());
        }
        let mut v: Vec<Diagram> = serde_json::from_slice(&std::fs::read(&p)?)
            .with_context(|| format!("read {}", p.display()))?;
        v.sort_by_key(|d| std::cmp::Reverse(d.updated_at));
        Ok(v)
    }

    /// Add a diagram, or replace the one with the same id.
    pub fn save_diagram(&self, mut d: Diagram) -> Result<Vec<Diagram>> {
        let _guard = self.diagrams_lock.lock();
        let mut v = self.diagrams()?;
        d.updated_at = (iso_index::now_ms() / 1000) as u64;
        v.retain(|x| x.id != d.id);
        v.insert(0, d);
        self.write_diagrams(&v)?;
        Ok(v)
    }

    pub fn delete_diagram(&self, id: &str) -> Result<Vec<Diagram>> {
        let _guard = self.diagrams_lock.lock();
        let mut v = self.diagrams()?;
        v.retain(|x| x.id != id);
        self.write_diagrams(&v)?;
        Ok(v)
    }

    fn write_diagrams(&self, v: &[Diagram]) -> Result<()> {
        let p = self.diagrams_file();
        let tmp = p.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(v)?)?;
        std::fs::rename(&tmp, &p).with_context(|| format!("write {}", p.display()))
    }
}
