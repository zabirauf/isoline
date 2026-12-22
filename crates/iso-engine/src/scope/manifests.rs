//! Dependencies between the packages of a repo, from their manifests. Rust code can use a crate
//! by path alone (`iso_parse::parse(…)`), which no import shows; the manifest line does.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// One line of a manifest that names another package of the repo.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Dependency {
    /// Position of the manifest among the files.
    pub manifest: u32,
    pub line: u32,
    pub name: String,
    /// Folder of the package it names.
    pub folder: String,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Packages {
    /// Folders with a manifest, sorted.
    pub folders: Vec<String>,
    /// Files that a `package.json` runs: its `bin`, and the scripts `start` and `serve`.
    pub programs: Vec<String>,
    pub dependencies: Vec<Dependency>,
}

/// The package a manifest declares, and the packages it depends on at run time with their lines.
fn read(name: &str, text: &str) -> (Option<String>, Vec<(u32, String)>) {
    if name == "package.json" {
        return read_npm(text).unwrap_or_default();
    }
    let mut own = None;
    let mut deps = Vec::new();
    let mut section = String::new();
    for (i, l) in text.lines().enumerate() {
        let l = l.trim();
        if let Some(s) = l.strip_prefix('[') {
            section = s.trim_end_matches(']').to_string();
            // `[dependencies.name]`
            if let Some(n) = section.strip_prefix("dependencies.") {
                deps.push((i as u32 + 1, n.trim_matches('"').to_string()));
            }
            continue;
        }
        let Some((key, value)) = l.split_once('=') else {
            continue;
        };
        let key = key.split('.').next().unwrap_or(key).trim();
        if section == "package" && key == "name" {
            own = Some(value.trim().trim_matches('"').to_string());
        } else if (section == "dependencies" || section.ends_with(".dependencies"))
            && section != "workspace.dependencies"
            && !key.starts_with('#')
        {
            deps.push((i as u32 + 1, key.trim_matches('"').to_string()));
        }
    }
    (own, deps)
}

/// The package's own name, and the names it depends on with their lines.
type Manifest = (Option<String>, Vec<(u32, String)>);

fn read_npm(text: &str) -> Option<Manifest> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let own = v.get("name").and_then(|n| n.as_str()).map(String::from);
    let mut deps = Vec::new();
    if let Some(d) = v.get("dependencies").and_then(|d| d.as_object()) {
        let mut lines = text.lines().enumerate();
        lines.find(|l| l.1.trim_start().starts_with("\"dependencies\""));
        let lines: Vec<(usize, &str)> = lines.collect();
        for name in d.keys() {
            let key = format!("\"{name}\"");
            let at = lines.iter().find(|l| l.1.trim_start().starts_with(&key));
            deps.push((at.map_or(1, |l| l.0 as u32 + 1), name.clone()));
        }
    }
    Some((own, deps))
}

/// Read the manifests at these paths (with their positions).
pub(crate) fn load(root: &Path, manifests: &[(u32, &str)]) -> Packages {
    let mut folders: HashMap<String, String> = HashMap::new();
    let mut all = Vec::new();
    let mut out = Packages::default();
    for &(i, path) in manifests {
        let Ok(text) = std::fs::read_to_string(root.join(path)) else {
            continue;
        };
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        let (own, deps) = read(name, &text);
        out.folders.push(folder.to_string());
        if name == "package.json" {
            out.programs.extend(programs(folder, &text));
        }
        if let Some(own) = own {
            folders.entry(own).or_insert_with(|| folder.to_string());
        }
        all.extend(deps.into_iter().map(|(line, name)| (i, line, name)));
    }
    out.folders.sort_unstable();
    out.folders.dedup();
    out.dependencies = all
        .into_iter()
        .filter_map(|(manifest, line, name)| {
            Some(Dependency {
                manifest,
                line,
                folder: folders.get(&name)?.clone(),
                name,
            })
        })
        .collect();
    out
}

/// Repo paths of the files that a `package.json` runs. A built file stands for its source:
/// `dist/cli.js` for `src/cli`, without an extension because the source may have another.
fn programs(folder: &str, text: &str) -> Vec<String> {
    let v: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let mut files: Vec<&str> = Vec::new();
    match v.get("bin") {
        Some(serde_json::Value::String(s)) => files.push(s),
        Some(serde_json::Value::Object(o)) => files.extend(o.values().filter_map(|v| v.as_str())),
        _ => {}
    }
    for script in ["start", "serve"] {
        let words = v["scripts"][script].as_str().unwrap_or("").split(' ');
        files.extend(words.filter(|w| {
            w.rsplit_once('.')
                .is_some_and(|(_, e)| matches!(e, "js" | "mjs" | "cjs" | "ts" | "mts"))
        }));
    }
    let mut out = Vec::new();
    for f in files {
        let f = f.trim_start_matches("./");
        let stem = f.rsplit_once('.').map_or(f, |x| x.0);
        for built in ["dist/", "build/", "lib/", "out/"] {
            if let Some(rest) = stem.strip_prefix(built) {
                out.push(join(folder, &format!("src/{rest}")));
            }
        }
        out.push(join(folder, stem));
    }
    out
}

pub(crate) fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_string()
    } else {
        format!("{folder}/{name}")
    }
}

pub(crate) fn is_manifest(path: &str) -> bool {
    matches!(path.rsplit('/').next(), Some("Cargo.toml" | "package.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cargo() {
        let t = "[package]\nname = \"a\"\n\n[dependencies]\nb.workspace = true\nc = { path = \"../c\" }\n\n[dev-dependencies]\nd = \"1\"\n\n[target.'cfg(unix)'.dependencies]\ne = \"1\"\n";
        let (own, deps) = read("Cargo.toml", t);
        assert_eq!(own.as_deref(), Some("a"));
        assert_eq!(deps, [(5, "b".into()), (6, "c".into()), (12, "e".into())]);
        // The list of versions a workspace shares is not a dependency.
        assert!(
            read("Cargo.toml", "[workspace.dependencies]\nb = \"1\"\n")
                .1
                .is_empty()
        );
    }

    #[test]
    fn files_a_package_runs() {
        let t = r#"{ "bin": { "a": "./dist/cli.js" }, "scripts": { "start": "node --flag server.mjs", "test": "node t.js" } }"#;
        assert_eq!(
            programs("pkg", t),
            ["pkg/src/cli", "pkg/dist/cli", "pkg/server"]
        );
        assert_eq!(programs("", r#"{ "bin": "a.mjs" }"#), ["a"]);
    }

    #[test]
    fn npm() {
        let t = "{\n  \"name\": \"@x/a\",\n  \"devDependencies\": { \"d\": \"1\" },\n  \"dependencies\": {\n    \"@x/b\": \"workspace:*\"\n  }\n}\n";
        let (own, deps) = read("package.json", t);
        assert_eq!(own.as_deref(), Some("@x/a"));
        assert_eq!(deps, [(5, "@x/b".into())]);
        assert_eq!(read("package.json", "{ not json"), (None, Vec::new()));
    }
}
