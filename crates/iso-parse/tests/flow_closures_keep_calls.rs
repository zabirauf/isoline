//! A call inside a closure is in the flow wherever the closure stands: as an argument at the
//! end of a method chain, in a struct literal, in a macro, returned, or inside another closure.
//! Every call the extractor records for a function has to be in that function's flow.

use std::collections::HashSet;
use std::path::Path;

use iso_core::{FlowItem, Language};

const SRC: &str = r#"
struct Job { run: Box<dyn Fn()> }

fn start(bg: Engine, e2: Engine, items: Vec<Item>) -> Result<Job, String> {
    std::thread::Builder::new()
        .name("index".into())
        .spawn(move || {
            if let Err(e) = bg.index() {
                eprintln!("failed: {e}");
            }
            bg.start_watch().ok();
        })
        .map_err(err)?;
    let job = Job {
        run: Box::new(move || e2.summary()),
    };
    let total = items
        .iter()
        .filter(|i| i.is_ready())
        .map(|i| i.weight().max(floor()))
        .fold(0, |a, b| add(a, b));
    let lazy = once(|| vec![load_one(), load_two()]);
    report!(total, |x| format_it(x));
    let later = || move || deep_inside();
    blocking(move || bg2().finish()).await;
    Ok(job)
}
"#;

fn calls(items: &[FlowItem], out: &mut HashSet<String>) {
    for i in items {
        match i {
            FlowItem::Call {
                label,
                target,
                inner,
                ..
            } => {
                // A long chain's label is cut; the target keeps the name that is called.
                let text = target.id.as_deref().unwrap_or(label);
                let name = text.rsplit(['.', ':']).next().unwrap_or(text);
                out.insert(name.trim_end_matches('!').to_string());
                calls(inner, out);
            }
            FlowItem::Block { children, .. } => calls(children, out),
            FlowItem::Exit { .. } => {}
        }
    }
}

#[test]
fn every_recorded_call_is_in_the_flow() {
    let path = Path::new("src/lib.rs");
    let facts = iso_parse::extract_file(path, Language::Rust, SRC);
    let units = iso_parse::flow_units(path, Language::Rust, SRC);
    let unit = units.iter().find(|u| u.id == "start").expect("unit");
    let mut told = HashSet::new();
    calls(&unit.tree, &mut told);
    let recorded: Vec<&str> = facts
        .calls
        .iter()
        .filter(|c| c.caller.as_deref() == Some("start"))
        .map(|c| c.name.as_str())
        .collect();
    for name in [
        "index",
        "start_watch",
        "summary",
        "is_ready",
        "weight",
        "floor",
        "add",
        "load_one",
        "load_two",
        "format_it",
        "deep_inside",
        "bg2",
        "finish",
    ] {
        assert!(recorded.contains(&name), "the extractor records {name}");
    }
    let missing: Vec<&&str> = recorded.iter().filter(|n| !told.contains(**n)).collect();
    assert!(missing.is_empty(), "calls not in the flow: {missing:?}");
}
