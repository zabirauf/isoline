//! The parts of one folder: its subfolders and files, and groups of them when there are many.
//!
//! A part has an id that says how to find it again without any stored state: the path of a
//! folder or file, or a folder path with patterns after it, applied one after the other:
//!
//! - `src/chat-*`: the files of `src` whose name starts with the word `chat`;
//! - `src/*`: what is left of `src` beside the boxes shown for it;
//! - `src/*/agent..cron*`: those of them whose names sort from `agent` to `cron`.
//!
//! Which parts get a box is a matter of importance, not only of size: see [`cut`].

use std::collections::BTreeMap;
use std::ops::Range;

use iso_core::ipc::ScopeKind;

use super::classify::Class;
use super::data::Data;

/// Boxes to aim for.
pub(crate) const TARGET: usize = 12;
/// Boxes a view never exceeds.
pub(crate) const LIMIT: usize = 16;
/// Files with a common first word that are worth a box of their own.
const MIN_FAMILY: usize = 4;
/// Files where a program starts that get a box whatever their size.
const MAX_START_FILES: usize = 2;

/// What a part is to the rest of its folder, beside its size (`rank`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Signals {
    /// Flows from a program start, command or handler that pass it.
    pub flows: u32,
    /// How much of those flows happens in it: the sum of its share of each, in thousandths.
    pub mass: u32,
    /// Other parts of the folder that use it, and that it uses.
    pub users: u32,
    pub uses: u32,
    /// A program starts in it.
    pub starts: bool,
}

/// A direct child of a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Child {
    pub name: String,
    pub path: String,
    pub dir: bool,
    pub files: Range<usize>,
    pub weight: u64,
    pub sig: Signals,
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
    pub fn name(&self) -> &str {
        match self {
            Part::One(c) => &c.name,
            Part::Group { name, .. } => name,
        }
    }
    pub fn kind(&self) -> ScopeKind {
        match self {
            Part::One(c) if c.dir => ScopeKind::Folder,
            Part::One(_) => ScopeKind::File,
            Part::Group { .. } => ScopeKind::Group,
        }
    }
    pub fn weight(&self) -> u64 {
        self.members().iter().map(|m| m.weight).sum()
    }
    /// For a group: a flow that passes several of its members is counted once at least, so the
    /// largest count of a member is what is known.
    pub fn signals(&self) -> Signals {
        let m = self.members();
        Signals {
            flows: m.iter().map(|c| c.sig.flows).max().unwrap_or(0),
            mass: m.iter().map(|c| c.sig.mass).sum(),
            users: m.iter().map(|c| c.sig.users).max().unwrap_or(0),
            uses: m.iter().map(|c| c.sig.uses).max().unwrap_or(0),
            starts: m.iter().any(|c| c.sig.starts),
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
    /// The children have their signals (`rank::measure`).
    pub measured: bool,
    /// Children that the reader asked to see as boxes.
    pub show: Vec<String>,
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
        sig: Signals::default(),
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
        measured: false,
        show: Vec::new(),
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
                sig: Signals::default(),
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
                sig: Signals::default(),
            }],
            folder,
            groups: Vec::new(),
            is_file: true,
            words: 0,
            rest: false,
            level,
            measured: false,
            show: Vec::new(),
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
        measured: false,
        show: Vec::new(),
    };
    // Only where a choice is made: a folder whose parts all fit shows them all.
    if at.children.len() > TARGET {
        measure(d, &mut at);
    }
    for pattern in &segments[cut..] {
        at = enter(at, pattern)?;
    }
    Some(at)
}

/// Gives the children their signals, once the flows are known.
pub(crate) fn measure(d: &Data, at: &mut Place) {
    if let Some(e) = d.entries.get().filter(|_| !at.measured && !at.is_file) {
        super::rank::measure(d, e, &d.folder(&at.folder), &mut at.children, at.level);
        at.measured = true;
    }
}

/// Apply one pattern of a group id.
fn enter(mut at: Place, pattern: &str) -> Option<Place> {
    let id = format!("{}{pattern}", base(&at));
    let body = pattern.trim_end_matches('*');
    if pattern == "*" || pattern == "*.*" {
        let Some((id, name, members)) = rest_group(&at, &cut(&at).rest) else {
            // Nothing is left over any more (the folder got smaller): show the folder.
            return Some(at);
        };
        // What is left over is looked up by name.
        at.rest = true;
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

/// Files that carry the program by their name, for when the index knows no program start.
fn is_entry_file(name: &str) -> bool {
    matches!(
        name.split('.').next().unwrap_or(name),
        "main" | "entry" | "__main__" | "Program" | "Main"
    )
}

/// A place cut into boxes, and what got none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Cut {
    pub boxes: Vec<Part>,
    /// Most important first.
    pub rest: Vec<Part>,
}

/// How much a part matters among `n` parts: its size and how many files import it (`weight`),
/// raised by its place among the others (the share of them that it both uses and is used by)
/// and by how much of what runs from the entry points happens in it.
fn score(c: &Child, n: usize, most: u32) -> u64 {
    let s = &c.sig;
    let between =
        ((s.users as f64 * s.uses as f64).sqrt() / n.saturating_sub(1).max(1) as f64).min(1.0);
    let flows = if most > 0 {
        s.mass as f64 / most as f64
    } else {
        0.0
    };
    (c.weight as f64 * (1.0 + between + flows)) as u64
}

/// Cut a place into at most [`LIMIT`] boxes, [`TARGET`] when it can, and the rest. Everything
/// gets a box when it fits. Otherwise the boxes go to the parts that matter most ([`score`]),
/// with families of files that share their first word counted as one part. A file where a
/// program starts gets a box whatever its size, and so does a part that the reader asked for.
pub(crate) fn cut(at: &Place) -> Cut {
    let all = &at.children;
    let ones = |c: &[Child]| Cut {
        boxes: c.iter().cloned().map(Part::One).collect(),
        rest: Vec::new(),
    };
    if all.len() <= TARGET || (at.rest && all.len() <= LIMIT) {
        return ones(all);
    }
    let base = base(at);
    if at.rest {
        return Cut {
            boxes: by_name(all, &base),
            rest: Vec::new(),
        };
    }
    let (dirs, files): (Vec<Child>, Vec<Child>) = all.iter().cloned().partition(|c| c.dir);
    if all.len() <= LIMIT && files.len() < MIN_FAMILY {
        return ones(all);
    }
    let asked = |c: &Child| at.show.contains(&c.path);
    // With no program start known, the name of a file is the next best thing.
    let named = !all.iter().any(|c| !c.dir && c.sig.starts);
    let starts = |c: &Child| !c.dir && (c.sig.starts || (named && is_entry_file(&c.name)));
    let most = all.iter().map(|c| c.sig.mass).max().unwrap_or(0);
    let score = |c: &Child| score(c, all.len(), most);

    // (must have a box, score, part)
    let mut units: Vec<(bool, u64, Part)> = Vec::new();
    let mut single: Vec<Child> = dirs;
    if files.len() > TARGET {
        // Families of files, if there are more files than a view can show. A file that must
        // have a box stands alone.
        let (alone, files): (Vec<Child>, Vec<Child>) =
            files.into_iter().partition(|c| starts(c) || asked(c));
        single.extend(alone);
        for (_, members) in families(files, at.words) {
            if members.len() < MIN_FAMILY {
                single.extend(members);
                continue;
            }
            let pattern = family_pattern(&members, at.words + 1);
            units.push((
                false,
                members.iter().map(score).sum(),
                Part::Group {
                    // Not below the group shown now: the words say it all.
                    id: format!("{}{pattern}", folder_base(&at.folder)),
                    name: pattern,
                    members,
                },
            ));
        }
    } else {
        single.extend(files);
    }
    let mut start_files: Vec<&Child> = single.iter().filter(|c| starts(c)).collect();
    start_files.sort_by(|a, b| score(b).cmp(&score(a)).then_with(|| a.name.cmp(&b.name)));
    start_files.truncate(MAX_START_FILES);
    let must: Vec<String> = start_files.iter().map(|c| c.path.clone()).collect();
    units.extend(single.into_iter().map(|c| {
        let must = asked(&c) || must.contains(&c.path);
        (must, score(&c), Part::One(c))
    }));
    units.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.id().cmp(b.2.id())));

    // One part left over is not worth a list.
    let keep = if units.len() <= TARGET + 1 {
        units.len()
    } else {
        TARGET
    };
    let mut boxes: Vec<(bool, u64, Part)> = Vec::new();
    let mut rest = Vec::new();
    for (i, u) in units.into_iter().enumerate() {
        if i < keep || u.0 {
            boxes.push(u);
        } else {
            rest.push(u.2);
        }
    }
    // What was asked for stays; the least of the others makes room.
    while boxes.len() > LIMIT {
        let Some(i) = boxes.iter().rposition(|u| !u.0) else {
            break;
        };
        // Scores fall along `boxes`, and `rest` starts with the best of what was left.
        rest.insert(0, boxes.remove(i).2);
    }
    rest.extend(
        boxes
            .split_off(boxes.len().min(LIMIT))
            .into_iter()
            .map(|u| u.2),
    );
    Cut {
        boxes: boxes.into_iter().map(|u| u.2).collect(),
        rest,
    }
}

/// What a place holds: its boxes, and one more part for all that got none.
#[cfg(test)]
pub(crate) fn partition(at: &Place) -> Vec<Part> {
    let cut = cut(at);
    let mut out = cut.boxes;
    if let Some((id, name, members)) = rest_group(at, &cut.rest) {
        out.push(Part::Group { id, name, members });
    }
    out
}

/// The id and name of what got no box, and the children in it by name.
pub(crate) fn rest_group(at: &Place, rest: &[Part]) -> Option<(String, String, Vec<Child>)> {
    if rest.is_empty() {
        return None;
    }
    let mut members: Vec<Child> = rest.iter().flat_map(|p| p.members().to_vec()).collect();
    members.sort_by(|a, b| a.name.cmp(&b.name));
    let dirs = members.iter().filter(|m| m.dir).count();
    let noun = match (dirs, members.len() - dirs) {
        (_, 0) => "folders",
        (0, _) => "files",
        _ => "folders and files",
    };
    let name = format!("{} more {noun}", members.len());
    Some((format!("{}*", base(at)), name, members))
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
            sig: Signals::default(),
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
            measured: false,
            show: Vec::new(),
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
    }

    /// The boxes are within the limit, and with the rest they hold every child once.
    fn sound(at: &Place) -> Cut {
        let c = cut(at);
        assert!(c.boxes.len() <= LIMIT, "{} boxes", c.boxes.len());
        let all: Vec<Part> = c.boxes.iter().chain(&c.rest).cloned().collect();
        covers(at, &all);
        covers(at, &partition(at));
        c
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
        let c = sound(&at);
        assert_eq!(c.boxes.len(), 12);
        assert!(c.rest.is_empty());
        assert!(c.boxes.iter().all(|p| matches!(p, Part::One(_))));
    }

    #[test]
    fn what_gets_no_box_is_listed_by_importance() {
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
        let c = sound(&at);
        // The folders, the heaviest files, and the file that carries the program though it is
        // the smallest of all.
        assert_eq!(c.boxes.len(), TARGET + 1);
        assert!(
            ids(&c.boxes).contains(&"src/main.ts"),
            "{:?}",
            ids(&c.boxes)
        );
        assert!(ids(&c.boxes).contains(&"src/november.ts"));
        assert_eq!(
            ids(&c.rest),
            [
                "src/hotel.ts",
                "src/golf.ts",
                "src/foxtrot.ts",
                "src/echo.ts",
                "src/delta.ts",
                "src/bravo.ts",
                "src/alpha.ts"
            ]
        );
        let (id, name, members) = rest_group(&at, &c.rest).unwrap();
        assert_eq!((id.as_str(), name.as_str()), ("src/*", "7 more files"));
        assert!(members.is_sorted_by(|a, b| a.name <= b.name));
    }

    #[test]
    fn a_file_where_a_program_starts_gets_a_box() {
        let mut c: Vec<Child> = (0..20)
            .map(|i| child(&format!("dir{i:02}"), true, 5000 + i))
            .collect();
        // `entry.ts` has three brothers: by name alone they would be one family.
        for n in [
            "entry.ts",
            "entry.respawn.ts",
            "entry.cache.ts",
            "entry.fast.ts",
        ] {
            c.push(child(n, false, 100));
        }
        c.extend((0..12).map(|i| child(&format!("x{i}.ts"), false, 50)));
        // The index knows where the program starts: the name of `main.ts` no longer decides.
        c.push(child("main.ts", false, 1));
        for f in c.iter_mut().filter(|f| f.name == "entry.ts") {
            f.sig.starts = true;
        }
        let at = place(c);
        let c = sound(&at);
        let boxes = ids(&c.boxes);
        assert_eq!(boxes.len(), TARGET + 1);
        assert!(boxes.contains(&"src/entry.ts"), "{boxes:?}");
        assert!(!boxes.contains(&"src/main.ts") && !boxes.contains(&"src/entry.*"));
        assert!(ids(&c.rest).contains(&"src/entry.respawn.ts"));
    }

    #[test]
    fn a_part_in_the_middle_of_the_folder_outranks_a_larger_one_at_its_edge() {
        let mut c: Vec<Child> = (0..20)
            .map(|i| child(&format!("dir{i:02}"), true, 1000 - i))
            .collect();
        // Smaller than every box, but half of the folder uses it and it uses half of it, and
        // most of what runs from the entry points happens in it.
        let mut hub = child("hub", true, 600);
        hub.sig = Signals {
            flows: 9,
            mass: 4000,
            users: 10,
            uses: 10,
            starts: false,
        };
        c.push(hub);
        let at = place(c);
        let c = sound(&at);
        assert!(ids(&c.boxes).contains(&"src/hub"), "{:?}", ids(&c.boxes));
        assert_eq!(c.boxes.len(), TARGET);
        assert!(ids(&c.rest).contains(&"src/dir11"));
        // Size still counts: a tenth of the size is not made up for.
        let mut at = at;
        for h in at.children.iter_mut().filter(|c| c.name == "hub") {
            h.weight = 60;
        }
        assert!(!ids(&sound(&at).boxes).contains(&"src/hub"));
    }

    #[test]
    fn a_part_asked_for_is_drawn() {
        let mut at = place(
            (0..30)
                .map(|i| child(&format!("dir{i:02}"), true, 1000 - i))
                .collect(),
        );
        assert!(!ids(&sound(&at).boxes).contains(&"src/dir29"));
        at.show = vec!["src/dir29".into(), "src/dir20".into()];
        let c = sound(&at);
        assert_eq!(c.boxes.len(), TARGET + 2);
        assert!(ids(&c.boxes).contains(&"src/dir29") && ids(&c.boxes).contains(&"src/dir20"));
        // More than fit: the ones asked for stay, the least of the others go.
        at.show = (10..24).map(|i| format!("src/dir{i}")).collect();
        let c = sound(&at);
        assert_eq!(c.boxes.len(), LIMIT);
        assert!(at.show.iter().all(|p| ids(&c.boxes).contains(&p.as_str())));
        assert_eq!(c.rest[0].id(), "src/dir02");
    }

    #[test]
    fn many_sibling_folders_keep_the_heaviest_apart() {
        let at = place(
            (0..187)
                .map(|i| child(&format!("plugin{i:03}"), true, 1000 - i))
                .collect(),
        );
        let c = sound(&at);
        assert_eq!(c.boxes.len(), TARGET);
        assert_eq!(c.boxes[0].id(), "src/plugin000");
        assert_eq!(c.rest[0].id(), "src/plugin012");
        let p = partition(&at);
        assert_eq!(p[TARGET].id(), "src/*");
        // Inside the rest: runs by name, and inside a run every folder.
        let inside = enter(at, "*").unwrap();
        assert_eq!(inside.children.len(), 175);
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
        let c = sound(&at);
        let ids = ids(&c.boxes);
        assert!(ids.contains(&"src/chat-*") && ids.contains(&"src/server-*"));
        assert!(c.rest.is_empty());
        let server = enter(at, "server-*").unwrap();
        assert_eq!(server.children.len(), 21);
        let inside = sound(&server);
        assert!(inside.boxes.iter().any(|p| p.id() == "src/server.ts"));
    }

    #[test]
    fn folders_and_files_left_over_are_one_list() {
        let mut c: Vec<Child> = (0..40)
            .map(|i| child(&format!("dir{i:02}"), true, 100 + i))
            .collect();
        c.extend(["ab", "cd", "ef", "gh", "ij", "kl"].map(|n| child(&format!("{n}.ts"), false, 1)));
        let at = place(c);
        let c = sound(&at);
        assert_eq!(c.boxes.len(), TARGET);
        let (id, name, members) = rest_group(&at, &c.rest).unwrap();
        assert_eq!(id, "src/*");
        assert_eq!(name, "34 more folders and files");
        assert_eq!(members.iter().filter(|m| !m.dir).count(), 6);
        // The old id of the files alone still opens the list.
        let all = enter(at.clone(), "*").unwrap();
        assert_eq!(enter(at, "*.*").unwrap().children, all.children);
        assert_eq!(all.children.len(), 34);
    }
}
