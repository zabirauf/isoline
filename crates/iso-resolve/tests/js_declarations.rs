//! A JavaScript file with its types in a declaration file beside it (`x.mjs` and `x.d.mts`,
//! `y.js` and `y.d.ts`): an import of values resolves to the JavaScript, where the functions
//! are, and `import type` to the declarations. A TypeScript source still wins over both.

use iso_core::{ImportFact, ImportKind};
use iso_resolve::{RepoFiles, Resolution, Resolver, js::JsResolver};

fn import(specifier: &str, type_only: bool) -> ImportFact {
    ImportFact {
        specifier: specifier.to_string(),
        kind: ImportKind::Static,
        names: Vec::new(),
        type_only,
        line: 1,
    }
}

#[test]
fn javascript_before_its_declaration_file() {
    let tmp = tempfile::tempdir().unwrap();
    let files = [
        "recovery.mjs",
        "recovery.d.mts",
        "src/plain.js",
        "src/plain.d.ts",
        "src/typed.ts",
        "src/typed.js",
        "src/typed.d.ts",
        "src/only.d.ts",
        "src/entry.ts",
    ];
    for f in files {
        let p = tmp.path().join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "export {}\n").unwrap();
    }
    let repo = RepoFiles::new(tmp.path(), files.iter().map(|f| f.to_string()));
    let r = JsResolver::new(&repo);
    let to = |spec: &str, type_only: bool| match r.resolve("src/entry.ts", &import(spec, type_only))
    {
        Resolution::File(f) => f,
        other => format!("{other:?}"),
    };
    assert_eq!(to("../recovery.mjs", false), "recovery.mjs");
    assert_eq!(to("../recovery.mjs", true), "recovery.d.mts");
    assert_eq!(to("./plain.js", false), "src/plain.js");
    assert_eq!(to("./plain", false), "src/plain.js");
    assert_eq!(to("./plain.js", true), "src/plain.d.ts");
    // The source it was compiled from comes first either way.
    assert_eq!(to("./typed.js", false), "src/typed.ts");
    assert_eq!(to("./typed", true), "src/typed.ts");
    // Declarations with no JavaScript beside them are still found.
    assert_eq!(to("./only.js", false), "src/only.d.ts");
    assert_eq!(to("./only", false), "src/only.d.ts");
}
