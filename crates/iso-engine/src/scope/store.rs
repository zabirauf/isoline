//! The scope map's tables in one file beside the index, so that opening a repo does not read a
//! large index from disk again. The file is a cache: any doubt about it, and it is not used.

use std::io::Write;
use std::path::PathBuf;

use anyhow::{Result, ensure};
use iso_core::ipc::EntryKind;
use iso_core::{Language, hash64};

use super::classify::Class;
use super::data::{Links, Rows, Stamp, Symbol, Tables};
use super::entries::{Candidate, Entries};
use crate::Engine;

/// Change this when the tables or the rules behind them change (`classify`, `manifests`,
/// `entries`).
const FORMAT: u32 = 2;

const KINDS: [EntryKind; 5] = [
    EntryKind::Main,
    EntryKind::Command,
    EntryKind::Handler,
    EntryKind::Export,
    EntryKind::Used,
];

fn file(eng: &Engine) -> PathBuf {
    eng.index.path().with_file_name("scope.bin")
}

/// The tables for this state of the index and the entry points found in them, if the file has
/// them.
pub(super) fn read(eng: &Engine, stamp: &Stamp) -> Option<(Tables, Entries)> {
    let bytes = std::fs::read(file(eng)).ok()?;
    let (sum, body) = bytes.split_at_checked(8)?;
    // The head first: a file of another state is not worth a checksum.
    let mut r = Reader(body);
    if r.text()? != head(stamp) || sum != hash64(body).to_le_bytes() {
        return None;
    }
    let t = tables(&mut r)?;
    let e = entries(&mut r, &t)?;
    r.0.is_empty().then_some((t, e))
}

pub(super) fn write(eng: &Engine, stamp: &Stamp, t: &Tables, e: &Entries) -> Result<()> {
    let mut out = vec![0; 8];
    put_text(&mut out, &head(stamp));
    let paths: Vec<&str> = t.paths.iter().map(|p| &**p).collect();
    ensure!(paths.iter().all(|p| !p.contains('\0')), "a path has a zero");
    put_text(&mut out, &paths.join("\0"));
    let all = Language::ALL;
    let code = |l: &Language| all.iter().position(|a| a == l).unwrap_or(0) as u32;
    put(&mut out, t.langs.iter().map(code));
    put(&mut out, t.classes.iter().map(|c| *c as u32));
    put(&mut out, t.lines.iter().copied());
    for l in [&t.imports, &t.links, &t.calls, &t.uses] {
        for r in [&l.out, &l.into] {
            put(&mut out, r.start.iter().copied());
            put(&mut out, r.to.iter().copied());
        }
    }
    put(&mut out, t.symbols.iter().map(|s| s.id as u32));
    put(&mut out, t.symbols.iter().map(|s| (s.id >> 32) as u32));
    put(&mut out, t.symbols.iter().map(|s| s.file));
    put(&mut out, t.symbols.iter().map(|s| s.line));
    put(
        &mut out,
        t.symbols.iter().map(|s| {
            [s.callable, s.exported, s.top, s.main, s.command, s.starts]
                .iter()
                .enumerate()
                .map(|(i, b)| (*b as u32) << i)
                .sum()
        }),
    );
    put_text(&mut out, &serde_json::to_string(&t.packages)?);
    ensure!(
        t.kinds.iter().all(|k| !k.contains('\0')),
        "a kind has a zero"
    );
    put_text(&mut out, &t.kinds.join("\0"));
    put(&mut out, t.across.iter().map(|a| a.0));
    put(&mut out, t.across.iter().map(|a| a.1));
    put(&mut out, t.across.iter().map(|a| a.2));

    let kind = |c: &Candidate| KINDS.iter().position(|k| *k == c.kind).unwrap_or(0) as u32;
    put(&mut out, e.list.iter().map(|c| c.symbol));
    put(&mut out, e.list.iter().map(kind));
    put(&mut out, e.list.iter().map(|c| c.reach));
    put(&mut out, e.list.iter().map(|c| c.size as u32));
    put(&mut out, e.list.iter().map(|c| (c.size >> 32) as u32));
    put(&mut out, e.list.iter().map(|c| c.nesting));
    put(
        &mut out,
        e.list
            .iter()
            .map(|c| c.starts as u32 | (c.tooling as u32) << 1),
    );
    put(&mut out, e.through.start.iter().copied());
    put(&mut out, e.through.to.iter().copied());
    put(&mut out, e.share.iter().map(|s| s.to_bits()));
    put(&mut out, [e.flows].into_iter());
    put(&mut out, e.programs.iter().copied());
    let sum = hash64(&out[8..]).to_le_bytes();
    out[..8].copy_from_slice(&sum);

    // Written aside and renamed, so a reader never sees half a file.
    let path = file(eng);
    let aside = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::File::create(&aside)?.write_all(&out)?;
    std::fs::rename(&aside, &path)?;
    Ok(())
}

fn head(stamp: &Stamp) -> String {
    format!("{FORMAT} {stamp:?}")
}

fn put(out: &mut Vec<u8>, values: impl ExactSizeIterator<Item = u32>) {
    out.extend((values.len() as u32).to_le_bytes());
    out.reserve(values.len() * 4);
    for v in values {
        out.extend(v.to_le_bytes());
    }
}

fn put_text(out: &mut Vec<u8>, text: &str) {
    out.extend((text.len() as u32).to_le_bytes());
    out.extend(text.as_bytes());
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
    fn len(&mut self) -> Option<usize> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?) as usize)
    }
    fn text(&mut self) -> Option<&'a str> {
        let n = self.len()?;
        std::str::from_utf8(self.take(n)?).ok()
    }
    fn values(&mut self) -> Option<Vec<u32>> {
        let n = self.len()?;
        let bytes = self.take(n.checked_mul(4)?)?;
        let (words, _) = bytes.as_chunks::<4>();
        Some(words.iter().map(|w| u32::from_le_bytes(*w)).collect())
    }
    fn links(&mut self) -> Option<Links> {
        let mut rows = || {
            Some(Rows {
                start: self.values()?,
                to: self.values()?,
            })
        };
        Some(Links {
            out: rows()?,
            into: rows()?,
        })
    }
}

fn tables(r: &mut Reader) -> Option<Tables> {
    let text = r.text()?;
    let paths: Vec<Box<str>> = if text.is_empty() {
        Vec::new()
    } else {
        text.split('\0').map(Box::from).collect()
    };
    let langs = r.values()?;
    let classes = r.values()?;
    let mut t = Tables {
        paths,
        langs: langs
            .into_iter()
            .map(|l| Language::ALL.get(l as usize).copied())
            .collect::<Option<_>>()?,
        classes: classes
            .into_iter()
            .map(|c| match c {
                0 => Class::Code,
                1 => Class::Test,
                _ => Class::Other,
            })
            .collect(),
        lines: r.values()?,
        imports: r.links()?,
        links: r.links()?,
        calls: r.links()?,
        uses: r.links()?,
        ..Default::default()
    };
    let (low, high) = (r.values()?, r.values()?);
    let (files, lines, flags) = (r.values()?, r.values()?, r.values()?);
    t.symbols = (0..low.len())
        .map(|i| {
            let flag = |b: u32| flags[i] & (1 << b) != 0;
            Symbol {
                id: ((high[i] as i64) << 32) | low[i] as i64,
                file: files[i],
                line: lines[i],
                callable: flag(0),
                exported: flag(1),
                top: flag(2),
                main: flag(3),
                command: flag(4),
                starts: flag(5),
            }
        })
        .collect();
    t.packages = serde_json::from_str(r.text()?).ok()?;
    let kinds = r.text()?;
    if !kinds.is_empty() {
        t.kinds = kinds.split('\0').map(String::from).collect();
    }
    let (from, to, kind) = (r.values()?, r.values()?, r.values()?);
    if to.len() != from.len() || kind.len() != from.len() {
        return None;
    }
    let files = t.paths.len() as u32;
    for i in 0..from.len() {
        if from[i] >= files || to[i] >= files || kind[i] as usize >= t.kinds.len() {
            return None;
        }
        t.across.push((from[i], to[i], kind[i]));
    }
    Some(t)
}

fn entries(r: &mut Reader, t: &Tables) -> Option<Entries> {
    let (symbol, kind, reach) = (r.values()?, r.values()?, r.values()?);
    let (low, high, nesting, flags) = (r.values()?, r.values()?, r.values()?, r.values()?);
    let n = symbol.len();
    if [&kind, &reach, &low, &high, &nesting, &flags]
        .iter()
        .any(|v| v.len() != n)
    {
        return None;
    }
    let list = (0..n)
        .map(|i| {
            Some(Candidate {
                symbol: Some(symbol[i]).filter(|&s| (s as usize) < t.symbols.len())?,
                kind: *KINDS.get(kind[i] as usize)?,
                reach: reach[i],
                starts: flags[i] & 1 != 0,
                size: ((high[i] as u64) << 32) | low[i] as u64,
                nesting: nesting[i],
                tooling: flags[i] & 2 != 0,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let through = Rows {
        start: r.values()?,
        to: r.values()?,
    };
    let share: Vec<f32> = r.values()?.into_iter().map(f32::from_bits).collect();
    let flows = *r.values()?.first()?;
    let programs = r.values()?;
    // The rows are walked without a look at their bounds.
    let whole = through.start.len() == t.paths.len() + 1
        && through.start.is_sorted()
        && through
            .start
            .last()
            .is_some_and(|&l| l as usize == through.to.len())
        && share.len() == through.to.len()
        && through.to.iter().all(|&f| f < flows)
        && programs.iter().all(|&p| (p as usize) < t.paths.len());
    whole.then_some(Entries {
        list,
        through,
        share,
        flows,
        programs,
    })
}
