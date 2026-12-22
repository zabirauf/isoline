//! What makes a part of a folder matter to a reader, beside its size: the flows that pass it,
//! the other parts it works with, and whether a program starts in it.

use std::collections::HashSet;
use std::ops::Range;

use super::classify::Class;
use super::data::Data;
use super::entries::Entries;
use super::parts::{Child, Signals};

/// Fills in the signals of every child of a folder. One walk over the folder's files.
pub(crate) fn measure(
    d: &Data,
    e: &Entries,
    folder: &Range<usize>,
    kids: &mut [Child],
    level: Class,
) {
    const NONE: u32 = u32::MAX;
    let mut of = vec![NONE; folder.len()];
    for (i, c) in kids.iter().enumerate() {
        for f in c.files.clone() {
            if d.classes[f] <= level {
                of[f - folder.start] = i as u32;
            }
        }
    }
    let part = |f: u32| match folder.contains(&(f as usize)) {
        true => of[f as usize - folder.start],
        false => NONE,
    };
    let mut pairs: HashSet<(u32, u32)> = HashSet::new();
    // The flow seen last in each part: a flow counts once however many files of a part it passes.
    let mut last = vec![NONE; e.flows as usize];
    let mut sig = vec![Signals::default(); kids.len()];
    let mut mass = vec![0f32; kids.len()];
    for (i, c) in kids.iter().enumerate() {
        let i = i as u32;
        for f in c.files.clone().filter(|&f| d.classes[f] <= level) {
            for &to in d.links.out.row(f) {
                let b = part(to);
                if b != NONE && b != i {
                    pairs.insert((i, b));
                }
            }
            let at = e.through.start[f] as usize;
            for (k, &flow) in e.through.row(f).iter().enumerate() {
                if last[flow as usize] != i {
                    last[flow as usize] = i;
                    sig[i as usize].flows += 1;
                }
                mass[i as usize] += e.share[at + k];
            }
        }
        let starts = &e.programs;
        let at = starts.partition_point(|&p| (p as usize) < c.files.start);
        sig[i as usize].starts = starts[at..]
            .first()
            .is_some_and(|&p| c.files.contains(&(p as usize)));
    }
    for (a, b) in pairs {
        sig[a as usize].uses += 1;
        sig[b as usize].users += 1;
    }
    for ((c, mut s), m) in kids.iter_mut().zip(sig).zip(mass) {
        s.mass = (m * 1000.0) as u32;
        c.sig = s;
    }
}
