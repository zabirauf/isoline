//! The parts of one folder: its subfolders and files, and groups of them when there are many.
//!
//! A part has an id that says how to find it again without any stored state: the path of a
//! folder or file, or a folder path with patterns after it, applied one after the other:
//!
//! - `src/chat-*`: the files of `src` whose name starts with the word `chat`;
//! - `src/*`: what is left of `src` beside the boxes shown for it (`src/*.*` for the files, when
//!   folders are left over too);
//! - `src/*/agent..cron*`: those of them whose names sort from `agent` to `cron`.

use std::collections::BTreeMap;
use std::ops::Range;

use super::classify::Class;
use super::data::Data;

/// Boxes to aim for.
pub(crate) const TARGET: usize = 12;
/// Boxes a view never exceeds.
pub(crate) const LIMIT: usize = 16;
/// Files with a common first word that are worth a box of their own.
const MIN_FAMILY: usize = 4;
/// Single files kept beside folders and groups.
const MAX_SINGLE_FILES: usize = 3;

/// A direct child of a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Child {
    pub name: String,
    pub path: String,
    pub dir: bool,
    pub files: Range<usize>,
    pub weight: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Part {
    One(Child),
    Group {
        id: String,
        name: String,
        members: Vec<Child>,
    },
}

impl Part {
    pub fn id(&self) -> &str {
        match self {
            Part::One(c) => &c.path,
            Part::Group { id, .. } => id,
        }
    }
    pub fn members(&self) -> &[Child] {
        match self {
            Part::One(c) => std::slice::from_ref(c),
            Part::Group { members, .. } => members,
        }
    }
}

/// What an id stands for.
#[derive(Clone, Debug)]
pub(crate) struct Place {
    /// The folder, or the file.
    pub folder: String,
    /// The folder's children shown here: all of them, or those of a group.
    pub children: Vec<Child>,
    /// The groups on the way from the folder to here: (id, name).
    pub groups: Vec<(String, String)>,
    pub is_file: bool,
    /// Words of the names that every child shares.
    words: usize,
    /// Inside a group of leftovers: cut it by name, not by weight again.
    rest: bool,
    pub level: Class,
}

impl Place {
    /// The id that leads here: the last group, or the folder.
    pub fn id(&self) -> String {
        match self.groups.last() {
            Some((id, _)) => id.clone(),
            None => self.folder.clone(),
        }
    }
}

/// A folder as a part of its parent, with everything in it.
pub(crate) fn whole(d: &Data, folder: &str) -> Child {
    let files = d.folder(folder);
    Child {
        name: folder.to_string(),
        path: folder.to_string(),
        dir: true,
        weight: d.weight(&files, Class::Code),
        files,
    }
}

/// A folder without indexed files.
pub(crate) fn empty(folder: &str) -> Place {
    Place {
        folder: folder.to_string(),
        children: Vec::new(),
        groups: Vec::new(),
        is_file: false,
        words: 0,
        rest: false,
        level: Class::Code,
    }
}

/// The direct children of a folder with something to show at `level`.
pub(crate) fn children(d: &Data, folder: &str, level: Class) -> Vec<Child> {
    let all = d.folder(folder);
    let skip = if folder.is_empty() {
        0
    } else {
        folder.len() + 1
    };
    let mut out = Vec::new();
    let mut i = all.start;
    while i < all.end {
        let rest = &d.paths[i][skip..];
        let (name, dir, end) = match rest.find('/') {
            Some(at) => {
                let prefix = &d.paths[i][..skip + at + 1];
                let n = d.paths[i..all.end].partition_point(|p| p.starts_with(prefix));
                (&rest[..at], true, i + n)
            }
            None => (rest, false, i + 1),
        };
        let files = i..end;
        if d.visible(&files, level) > 0 {
            out.push(Child {
                name: name.to_string(),
                path: d.paths[i][..skip + name.len()].to_string(),
                dir,
                weight: d.weight(&files, level),
                files,
            });
        }
        i = end;
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Code if the folder has any, else tests, else everything.
pub(crate) fn level_of(d: &Data, r: &Range<usize>) -> Class {
    [Class::Code, Class::Test]
        .into_iter()
        .find(|&l| d.visible(r, l) > 0)
        .unwrap_or(Class::Other)
}

/// Go down while a folder's only part is another folder.
pub(crate) fn skip_chain(d: &Data, folder: &str, level: Class) -> String {
    let mut at = folder.to_string();
    loop {
        let mut kids = children(d, &at, level);
        if kids.len() != 1 || !kids[0].dir {
            return at;
        }
        at = kids.remove(0).path;
    }
}

/// Find what an id stands for. `None` when the index has no such path.
pub(crate) fn resolve(d: &Data, id: &str) -> Option<Place> {
    let id = id.trim_matches('/');
    let segments: Vec<&str> = id.split('/').collect();
    let cut = segments
        .iter()
        .position(|s| s.contains('*'))
        .unwrap_or(segments.len());
    let folder = segments[..cut].join("/");
    if cut == segments.len()
        && let Some(i) = d.file(&folder)
    {
        let files = i..i + 1;
        let level = level_of(d, &files);
        return Some(Place {
            children: vec![Child {
                name: segments[cut - 1].to_string(),
                path: folder.clone(),
                dir: false,
                weight: d.weight(&files, level),
                files,
            }],
            folder,
            groups: Vec::new(),
            is_file: true,
            words: 0,
            rest: false,
            level,
        });
    }
    let all = d.folder(&folder);
    if all.is_empty() && !folder.is_empty() {
        return None;
    }
    let level = level_of(d, &all);
    let folder = skip_chain(d, &folder, level);
    let mut at = Place {
        children: children(d, &folder, level),
        folder,
        groups: Vec::new(),
        is_file: false,
        words: 0,
        rest: false,
        level,
    };
    for pattern in &segments[cut..] {
        at = enter(at, pattern)?;
    }
    Some(at)
}

/// Apply one pattern of a group id.
fn enter(mut at: Place, pattern: &str) -> Option<Place> {
    let id = format!("{}{pattern}", base(&at));
    let body = pattern.trim_end_matches('*');
    if pattern == "*" || pattern == "*.*" {
        let mut left: Vec<Part> = partition(&at)
            .into_iter()
            .filter(|p| p.id().ends_with("/*") || p.id().ends_with("*.*") || p.id() == "*")
            .collect();
        // `*` also finds the files when they are the only leftovers.
        let i = left.iter().position(|p| p.id() == id).unwrap_or(0);
        if left.is_empty() {
            // Nothing is grouped any more (the folder got smaller): show the folder.
            return Some(at);
        }
        let Part::Group { id, name, members } = left.swap_remove(i) else {
            return None;
        };
        // Leftover files still have families worth a box; what is left after that is cut by name.
        at.rest = at.rest || members[0].dir || id.ends_with("*/*") || id.ends_with("*/*.*");
        at.children = members;
        at.groups.push((id, name));
    } else if let Some((from, to)) = body.split_once("..") {
        at.children
            .retain(|c| c.name.as_str() >= from && c.name.as_str() <= to);
        at.groups.push((id, range_name(from, to)));
        at.rest = true;
    } else {
        let want = words(&format!("{}.x", body.trim_end_matches(['-', '_', '.'])));
        at.children
            .retain(|c| !c.dir && words(&c.name).starts_with(&want));
        at.words = want.len();
        // A family is named by its files alone, also inside another: `src/chat-view-*`.
        let id = format!("{}{pattern}", folder_base(&at.folder));
        at.groups.push((id, pattern.to_string()));
        at.rest = false;
    }
    (!at.children.is_empty()).then_some(at)
}

/// What the ids of groups inside a place start with.
fn base(at: &Place) -> String {
    match at.groups.last() {
        Some((id, _)) => format!("{id}/"),
        None => folder_base(&at.folder),
    }
}

fn range_name(from: &str, to: &str) -> String {
    let stem = |s: &str| s.split('.').next().unwrap_or(s).to_string();
    format!("{} to {}", stem(from), stem(to))
}

/// The words of a file name without its extension, lower case: `chat-view.core.ts` and
/// `ChatView.swift` both start with `chat`, `view`.
fn words(name: &str) -> Vec<String> {
    split_words(name)
        .into_iter()
        .map(|r| name[r].to_ascii_lowercase())
        .collect()
}

fn split_words(name: &str) -> Vec<Range<usize>> {
    let end = name.rfind('.').filter(|&i| i > 0).unwrap_or(name.len());
    let b = name.as_bytes();
    let mut out = Vec::new();
    let mut start = 0;
    for i in 0..=end {
        let sep = i == end || matches!(b[i], b'-' | b'_' | b'.');
        let hump = i > start
            && i < end
            && b[i].is_ascii_uppercase()
            && (b[i - 1].is_ascii_lowercase() || b[i - 1].is_ascii_digit());
        if sep || hump {
            if i > start {
                out.push(start..i);
            }
            start = if sep { i + 1 } else { i };
        }
    }
    out
}

/// The pattern for files that share their first `n` words: `chat-*`, `Chat*`.
fn family_pattern(members: &[Child], n: usize) -> String {
    // The separator most members use after those words; the first one decides a tie.
    let mut seps: Vec<(char, usize)> = Vec::new();
    let mut head = "";
    for m in members {
        let w = split_words(&m.name);
        let Some(last) = w.get(n - 1) else { continue };
        if head.is_empty() {
            head = &m.name[..last.end];
        }
        if w.len() > n {
            let c = m.name[last.end..].chars().next().unwrap_or('-');
            match seps.iter_mut().find(|s| s.0 == c) {
                Some(s) => s.1 += 1,
                None => seps.push((c, 1)),
            }
        }
    }
    let most = seps.iter().map(|s| s.1).max().unwrap_or(0);
    let sep = seps.iter().find(|s| s.1 == most).map_or('-', |s| s.0);
    if "-_.".contains(sep) {
        format!("{head}{sep}*")
    } else {
        format!("{head}*")
    }
}

/// Files that carry the program: kept as boxes of their own when loose files are grouped.
fn is_entry_file(name: &str) -> bool {
    matches!(
        name.split('.').next().unwrap_or(name),
        "main" | "entry" | "__main__" | "Program" | "Main"
    )
}

/// Cut a place into at most [`LIMIT`] parts, [`TARGET`] when it can. All of them when they fit;
/// otherwise the parts that matter most, families of files with a common first word, and one
/// group for the files and one for the folders that are left.
pub(crate) fn partition(at: &Place) -> Vec<Part> {
    let all = &at.children;
    let ones = |c: &[Child]| c.iter().cloned().map(Part::One).collect::<Vec<_>>();
    if all.len() <= TARGET || (at.rest && all.len() <= LIMIT) {
        return ones(all);
    }
    let base = base(at);
    if at.rest {
        return by_name(all, &base);
    }
    let (dirs, files): (Vec<Child>, Vec<Child>) = all.iter().cloned().partition(|c| c.dir);
    if all.len() <= LIMIT && files.len() < MIN_FAMILY {
        return ones(all);
    }

    // Families of files, if there are more files than a view can show.
    let mut units: Vec<(u64, Part)> = Vec::new();
    let mut loose = Vec::new();
    if files.len() > TARGET {
        for (_, members) in families(files, at.words) {
            if members.len() < MIN_FAMILY {
                loose.extend(members);
                continue;
            }
            let pattern = family_pattern(&members, at.words + 1);
            units.push((
                members.iter().map(|m| m.weight).sum(),
                Part::Group {
                    // Not below the group shown now: the words say it all.
                    id: format!("{}{pattern}", folder_base(&at.folder)),
                    name: pattern,
                    members,
                },
            ));
        }
    } else {
        loose = files;
    }
    let beside = !dirs.is_empty() || !units.is_empty();
    units.extend(dirs.into_iter().map(|c| (c.weight, Part::One(c))));

    // Loose files that matter, but not so many that they push out folders.
    loose.sort_by(|a, b| {
        (is_entry_file(&b.name), b.weight)
            .cmp(&(is_entry_file(&a.name), a.weight))
            .then_with(|| a.name.cmp(&b.name))
    });
    let singles = if beside { MAX_SINGLE_FILES } else { TARGET - 1 };
    let mut left_files = loose.split_off(loose.len().min(singles));
    units.extend(loose.into_iter().map(|c| {
        let w = if is_entry_file(&c.name) {
            u64::MAX
        } else {
            c.weight
        };
        (w, Part::One(c))
    }));

    units.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id().cmp(b.1.id())));
    // Two places are kept for the leftovers.
    let keep = if units.len() + usize::from(!left_files.is_empty()) <= TARGET {
        units.len()
    } else {
        TARGET - 2
    };
    let mut left_dirs = Vec::new();
    for (_, p) in units.split_off(keep) {
        for m in p.members() {
            if m.dir {
                left_dirs.push(m.clone());
            } else {
                left_files.push(m.clone());
            }
        }
    }
    let mut out: Vec<Part> = units.into_iter().map(|u| u.1).collect();
    let both = left_dirs.len() > 1 && left_files.len() > 1;
    let kept = |dir: bool| out.iter().any(|p| p.members().iter().any(|m| m.dir == dir));
    let (more_dirs, more_files) = (kept(true), kept(false));
    for (mut left, pattern, noun, more) in [
        (left_dirs, "*", "folders", more_dirs),
        (
            left_files,
            if both { "*.*" } else { "*" },
            "files",
            more_files,
        ),
    ] {
        if left.len() < 2 {
            out.extend(left.into_iter().map(Part::One));
            continue;
        }
        left.sort_by(|a, b| a.name.cmp(&b.name));
        out.push(Part::Group {
            id: format!("{base}{pattern}"),
            name: format!("{} {}{noun}", left.len(), if more { "more " } else { "" }),
            members: left,
        });
    }
    out
}

fn folder_base(folder: &str) -> String {
    if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    }
}

/// Files by the word after the `skip` words they share.
fn families(files: Vec<Child>, skip: usize) -> BTreeMap<String, Vec<Child>> {
    let mut out: BTreeMap<String, Vec<Child>> = BTreeMap::new();
    for f in files {
        // A file named by the shared words alone is a family of one.
        let word = words(&f.name).get(skip).cloned().unwrap_or_default();
        out.entry(word).or_default().push(f);
    }
    out
}

/// Even runs of a sorted list, named by their ends.
fn by_name(all: &[Child], base: &str) -> Vec<Part> {
    let runs = all.len().div_ceil(TARGET).clamp(2, TARGET);
    let mut out = Vec::new();
    let mut start = 0;
    for r in 0..runs {
        let end = all.len() * (r + 1) / runs;
        let members = all[start..end].to_vec();
        let (from, to) = (&members[0].name, &members[members.len() - 1].name);
        out.push(Part::Group {
            id: format!("{base}{from}..{to}*"),
            name: range_name(from, to),
            members,
        });
        start = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn child(name: &str, dir: bool, weight: u64) -> Child {
        Child {
            name: name.into(),
            path: format!("src/{name}"),
            dir,
            files: 0..1,
            weight,
        }
    }

    fn place(children: Vec<Child>) -> Place {
        let mut children = children;
        children.sort_by(|a, b| a.name.cmp(&b.name));
        Place {
            folder: "src".into(),
            children,
            groups: Vec::new(),
            is_file: false,
            words: 0,
            rest: false,
            level: Class::Code,
        }
    }

    fn ids(parts: &[Part]) -> Vec<&str> {
        parts.iter().map(|p| p.id()).collect()
    }

    /// Every child is in exactly one part.
    fn covers(at: &Place, parts: &[Part]) {
        let mut seen: Vec<&str> = parts
            .iter()
            .flat_map(|p| p.members().iter().map(|m| m.path.as_str()))
            .collect();
        seen.sort_unstable();
        let mut all: Vec<&str> = at.children.iter().map(|c| c.path.as_str()).collect();
        all.sort_unstable();
        assert_eq!(seen, all);
        assert!(parts.len() <= LIMIT, "{} parts", parts.len());
    }

    #[test]
    fn words_of_names() {
        assert_eq!(words("chat-view.core.ts"), ["chat", "view", "core"]);
        assert_eq!(words("ChatView.swift"), ["chat", "view"]);
        assert_eq!(words("http_server.py"), ["http", "server"]);
        assert_eq!(words("main"), ["main"]);
    }

    #[test]
    fn a_small_folder_shows_everything() {
        let at = place((0..12).map(|i| child(&format!("p{i}"), true, i)).collect());
        let p = partition(&at);
        assert_eq!(p.len(), 12);
        assert!(p.iter().all(|p| matches!(p, Part::One(_))));
    }

    #[test]
    fn loose_files_become_one_group_beside_folders() {
        let mut c: Vec<Child> = (0..6)
            .map(|i| child(&format!("dir{i}"), true, 5000 + i))
            .collect();
        let names = [
            "alpha", "bravo", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet",
            "kilo", "lima", "mike", "november",
        ];
        c.extend(
            names
                .iter()
                .enumerate()
                .map(|(i, n)| child(&format!("{n}.ts"), false, 10 + i as u64)),
        );
        c.push(child("main.ts", false, 1));
        let at = place(c);
        let p = partition(&at);
        covers(&at, &p);
        assert!(ids(&p).contains(&"src/main.ts"), "{:?}", ids(&p));
        let g = p.iter().find(|p| p.id() == "src/*").unwrap();
        assert!(matches!(g, Part::Group { name, .. } if name == "11 more files"));
    }

    #[test]
    fn many_sibling_folders_keep_the_heaviest_apart() {
        let at = place(
            (0..187)
                .map(|i| child(&format!("plugin{i:03}"), true, 1000 - i))
                .collect(),
        );
        let p = partition(&at);
        covers(&at, &p);
        assert_eq!(p.len(), 11);
        assert_eq!(p[0].id(), "src/plugin000");
        assert_eq!(p[10].id(), "src/*");
        // Inside the group: runs by name, and inside a run every folder.
        let inside = enter(at, "*").unwrap();
        assert_eq!(inside.children.len(), 177);
        let runs = partition(&inside);
        covers(&inside, &runs);
        assert!(runs.len() <= TARGET);
        let id = runs[0].id().to_string();
        assert!(id.starts_with("src/*/plugin"), "{id}");
        let run = enter(inside, id.strip_prefix("src/*/").unwrap()).unwrap();
        assert_eq!(run.children, runs[0].members());
        assert!(partition(&run).iter().all(|p| matches!(p, Part::One(_))));
    }

    #[test]
    fn files_with_a_common_word_are_a_family() {
        let mut c: Vec<Child> = Vec::new();
        for i in 0..30 {
            c.push(child(&format!("chat-part{i}.ts"), false, 50));
        }
        for i in 0..20 {
            c.push(child(&format!("server-part{i}.ts"), false, 40));
        }
        c.push(child("server.ts", false, 900));
        c.push(child("auth.ts", false, 20));
        c.push(child("zed.ts", false, 10));
        let at = place(c);
        let p = partition(&at);
        covers(&at, &p);
        let ids = ids(&p);
        assert!(ids.contains(&"src/chat-*") && ids.contains(&"src/server-*"));
        let server = enter(at, "server-*").unwrap();
        assert_eq!(server.children.len(), 21);
        let inside = partition(&server);
        covers(&server, &inside);
        assert!(inside.iter().any(|p| p.id() == "src/server.ts"));
    }

    #[test]
    fn folders_and_files_left_over_are_two_groups() {
        let mut c: Vec<Child> = (0..40)
            .map(|i| child(&format!("dir{i:02}"), true, 100 + i))
            .collect();
        c.extend(["ab", "cd", "ef", "gh", "ij", "kl"].map(|n| child(&format!("{n}.ts"), false, 1)));
        let at = place(c);
        let p = partition(&at);
        covers(&at, &p);
        let ids = ids(&p);
        assert!(
            ids.contains(&"src/*") && ids.contains(&"src/*.*"),
            "{ids:?}"
        );
        let files = enter(at, "*.*").unwrap();
        assert!(files.children.iter().all(|c| !c.dir));
    }
}
