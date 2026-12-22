//! Reading order for a small weighted graph: users first, foundations last.
//!
//! Large codebases are full of cycles, so layers by longest path put most parts in one row.
//! Here cycles are broken by weight first: the order keeps as much weight as it can pointing
//! down (a feedback arc set), and only then is the order cut into rows.

/// A link from a user to what it uses, with its weight.
pub type Arc = (usize, usize, u64);

/// The result of [`arrange`]. Both vectors are indexed by node.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Arrangement {
    /// Position in the reading order.
    pub pos: Vec<usize>,
    /// Row, 0 at the top. Never decreases along the order.
    pub row: Vec<u32>,
}

impl Arrangement {
    /// A link from `a` to `b` goes against the order.
    pub fn is_upward(&self, a: usize, b: usize) -> bool {
        self.pos[a] > self.pos[b]
    }

    /// Share (0 to 1) of the weight that goes against the order.
    pub fn upward_share(&self, arcs: &[Arc]) -> f32 {
        let (mut up, mut all) = (0u64, 0u64);
        for &(a, b, w) in arcs.iter().filter(|(a, b, _)| a != b) {
            all += w;
            if self.is_upward(a, b) {
                up += w;
            }
        }
        if all == 0 {
            0.0
        } else {
            up as f32 / all as f32
        }
    }
}

/// Order `n` nodes and assign rows. Nodes without links go to the top row, or to the bottom
/// when `low` says they are used from elsewhere. Ties go to the lower index, so callers pass
/// nodes in an order that does not change (by path).
pub fn arrange(n: usize, arcs: &[Arc], low: &[bool]) -> Arrangement {
    let mut w = vec![0i64; n * n];
    let mut linked = vec![false; n];
    for &(a, b, x) in arcs {
        if a != b {
            w[a * n + b] += x as i64;
            linked[a] = true;
            linked[b] = true;
        }
    }
    let order = improve(n, &w, greedy(n, &w));
    let order = by_depth(n, &w, &order, &linked, low);
    let rows = cut(n, &w, &order);
    let mut out = Arrangement {
        pos: vec![0; n],
        row: vec![0; n],
    };
    for (i, &v) in order.iter().enumerate() {
        out.pos[v] = i;
        out.row[v] = rows[i];
    }
    out
}

/// Eades, Lin and Smyth: take sinks from the back and sources from the front; when neither is
/// left, take the node that sends the most and receives the least.
fn greedy(n: usize, w: &[i64]) -> Vec<usize> {
    let mut left: Vec<usize> = (0..n).collect();
    let (mut front, mut back) = (Vec::new(), Vec::new());
    while !left.is_empty() {
        let sent = |v: usize| -> i64 { left.iter().map(|&u| w[v * n + u]).sum() };
        let got = |v: usize| -> i64 { left.iter().map(|&u| w[u * n + v]).sum() };
        let (at, to_back) = if let Some(i) = left.iter().rposition(|&v| sent(v) == 0 && got(v) > 0)
        {
            (i, true)
        } else if let Some(i) = left.iter().position(|&v| got(v) == 0) {
            (i, false)
        } else {
            let mut best = 0;
            for i in 1..left.len() {
                let d = |v: usize| sent(v) - got(v);
                if d(left[i]) > d(left[best]) {
                    best = i;
                }
            }
            (best, false)
        };
        let v = left.remove(at);
        if to_back {
            back.push(v);
        } else {
            front.push(v);
        }
    }
    back.reverse();
    front.extend(back);
    front
}

/// Move single nodes, and then runs of nodes, to where less weight points up, while that helps.
fn improve(n: usize, w: &[i64], mut order: Vec<usize>) -> Vec<usize> {
    // Weight that points up between two neighbours if `a` stands before `b`, against after.
    let gain = |a: usize, b: usize| w[a * n + b] - w[b * n + a];
    for _ in 0..n * 4 {
        // (gain, start, length, target)
        let mut best = (0i64, 0usize, 0usize, 0usize);
        for len in 1..=(n / 2).max(1) {
            for s in 0..=n.saturating_sub(len) {
                let run = &order[s..(s + len).min(n)];
                // Down: every node passed now stands before the run.
                let mut g = 0;
                for (t, &v) in order.iter().enumerate().skip(s + len) {
                    g += run.iter().map(|&r| gain(v, r)).sum::<i64>();
                    if g > best.0 {
                        best = (g, s, len, t + 1 - len);
                    }
                }
                let mut g = 0;
                for t in (0..s).rev() {
                    g += run.iter().map(|&r| gain(r, order[t])).sum::<i64>();
                    if g > best.0 {
                        best = (g, s, len, t);
                    }
                }
            }
        }
        if best.0 == 0 {
            break;
        }
        let run: Vec<usize> = order.drain(best.1..best.1 + best.2).collect();
        order.splice(best.3..best.3, run);
    }
    order
}

/// Sort by distance from the top over the links that point down. The weight pointing up stays
/// the same or falls, and parts that nothing here uses come first.
fn by_depth(n: usize, w: &[i64], order: &[usize], linked: &[bool], low: &[bool]) -> Vec<usize> {
    let mut depth = vec![0usize; n];
    for (i, &a) in order.iter().enumerate() {
        for &b in &order[i + 1..] {
            if w[a * n + b] > 0 {
                depth[b] = depth[b].max(depth[a] + 1);
            }
        }
    }
    let deepest = depth.iter().copied().max().unwrap_or(0);
    for v in 0..n {
        if !linked[v] && low.get(v).copied().unwrap_or(false) {
            depth[v] = deepest;
        }
    }
    // Parts of one depth have no link that points down between them, so any order of them is as
    // good: the index makes it the same every time.
    let mut out = order.to_vec();
    out.sort_by_key(|&v| (depth[v], !linked[v] && depth[v] > 0, v));
    out
}

/// Cut the order into rows so that little weight stays inside a row, without a row per part.
fn cut(n: usize, w: &[i64], order: &[usize]) -> Vec<u32> {
    if n == 0 {
        return Vec::new();
    }
    // Compare links by their share of what the user uses or the used is used, so that the only
    // user of a small part stands above it.
    let sent: Vec<i64> = (0..n).map(|v| w[v * n..][..n].iter().sum()).collect();
    let got: Vec<i64> = (0..n).map(|v| (0..n).map(|u| w[u * n + v]).sum()).collect();
    let one = |a: usize, b: usize| -> f64 {
        match w[a * n + b] {
            0 => 0.0,
            x => x as f64 / sent[a].min(got[b]) as f64,
        }
    };
    let share = |a: usize, b: usize| one(a, b) + one(b, a);
    let widest = n.div_ceil(3).clamp(4, 6);
    // What one more row costs, as a share of one part's links.
    const ROW: f64 = 0.35;
    let mut best = vec![(f64::INFINITY, 0usize); n + 1];
    best[0] = (0.0, 0);
    for end in 1..=n {
        let mut inside = 0.0;
        for start in (end.saturating_sub(widest)..end).rev() {
            for k in start + 1..end {
                inside += share(order[start], order[k]);
            }
            let cost = best[start].0 + inside + ROW;
            if cost < best[end].0 - 1e-9 {
                best[end] = (cost, start);
            }
        }
    }
    let mut starts = Vec::new();
    let mut end = n;
    while end > 0 {
        end = best[end].1;
        starts.push(end);
    }
    starts.reverse();
    let mut rows = vec![0u32; n];
    for (r, &s) in starts.iter().enumerate() {
        for x in &mut rows[s..] {
            *x = r as u32;
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(n: usize, arcs: &[Arc]) -> Arrangement {
        arrange(n, arcs, &vec![false; n])
    }

    /// The least upward weight over every order (small `n`).
    fn optimum(n: usize, arcs: &[Arc]) -> u64 {
        let mut best = vec![u64::MAX; 1 << n];
        best[0] = 0;
        for set in 0usize..1 << n {
            if best[set] == u64::MAX {
                continue;
            }
            for v in (0..n).filter(|v| set & (1 << v) == 0) {
                // `v` comes after `set`: its links into `set` point up.
                let up: u64 = arcs
                    .iter()
                    .filter(|a| a.0 == v && set & (1 << a.1) != 0)
                    .map(|a| a.2)
                    .sum();
                let next = set | (1 << v);
                best[next] = best[next].min(best[set] + up);
            }
        }
        best[(1 << n) - 1]
    }

    fn upward(a: &Arrangement, arcs: &[Arc]) -> u64 {
        arcs.iter()
            .filter(|x| x.0 != x.1 && a.is_upward(x.0, x.1))
            .map(|x| x.2)
            .sum()
    }

    /// A small fixed generator, so failures repeat.
    fn random(seed: &mut u64) -> u64 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *seed
    }

    #[test]
    fn a_chain_reads_from_user_to_foundation() {
        let a = plain(3, &[(2, 0, 4), (0, 1, 4)]);
        assert_eq!(a.pos, vec![1, 2, 0]);
        assert_eq!(a.row, vec![1, 2, 0]);
        assert_eq!(a.upward_share(&[(2, 0, 4), (0, 1, 4)]), 0.0);
    }

    #[test]
    fn a_cycle_is_broken_at_its_lightest_link() {
        // ui -> engine -> core, with a stray import from core back to ui.
        let arcs = [(0, 1, 50), (1, 2, 80), (2, 0, 2)];
        let a = plain(3, &arcs);
        assert_eq!(a.row, vec![0, 1, 2]);
        assert!(a.is_upward(2, 0));
        assert!((a.upward_share(&arcs) - 2.0 / 132.0).abs() < 1e-6);
    }

    #[test]
    fn one_large_cycle_still_gets_rows() {
        // Every part uses every later part a lot and every earlier part a little.
        let n = 12;
        let mut arcs = Vec::new();
        for a in 0..n {
            for b in 0..n {
                if a != b {
                    arcs.push((a, b, if a < b { 20 } else { 3 }));
                }
            }
        }
        let a = plain(n, &arcs);
        assert_eq!(a.pos, (0..n).collect::<Vec<_>>());
        let rows = a.row.iter().max().unwrap() + 1;
        assert!((3..=12).contains(&rows), "{:?}", a.row);
    }

    #[test]
    fn rows_never_point_a_downward_link_up() {
        let mut seed = 7;
        for _ in 0..60 {
            let n = 3 + (random(&mut seed) % 14) as usize;
            let arcs: Vec<Arc> = (0..n * 2)
                .map(|_| {
                    (
                        random(&mut seed) as usize % n,
                        random(&mut seed) as usize % n,
                        1 + random(&mut seed) % 50,
                    )
                })
                .collect();
            let a = plain(n, &arcs);
            for &(x, y, _) in &arcs {
                if a.row[x] > a.row[y] {
                    assert!(a.is_upward(x, y));
                }
            }
            let mut seen = a.pos.clone();
            seen.sort_unstable();
            assert_eq!(seen, (0..n).collect::<Vec<_>>());
        }
    }

    #[test]
    fn upward_weight_is_near_the_least_possible() {
        let mut seed = 11;
        let (mut got, mut least) = (0, 0);
        for _ in 0..40 {
            let n = 9;
            let mut arcs = Vec::new();
            for a in 0..n {
                for b in 0..n {
                    if a != b && random(&mut seed).is_multiple_of(2) {
                        arcs.push((a, b, 1 + random(&mut seed) % 40));
                    }
                }
            }
            got += upward(&plain(n, &arcs), &arcs);
            least += optimum(n, &arcs);
        }
        assert!(got * 100 <= least * 102, "{got} against {least}");
    }

    #[test]
    fn a_small_new_link_moves_nothing() {
        let mut arcs = vec![(0, 1, 40), (0, 2, 30), (1, 3, 60), (2, 3, 50), (3, 4, 90)];
        let before = plain(5, &arcs);
        arcs.push((4, 1, 1));
        arcs[0].2 += 2;
        assert_eq!(plain(5, &arcs), before);
    }

    #[test]
    fn parts_without_links_go_to_an_end() {
        let arcs = [(0, 1, 5), (1, 2, 5)];
        let a = arrange(5, &arcs, &[false, false, false, false, true]);
        assert_eq!(a.row[3], 0);
        assert_eq!(a.row[4], *a.row.iter().max().unwrap());
    }

    #[test]
    fn many_unlinked_parts_wrap() {
        let a = plain(12, &[]);
        assert_eq!(a.pos, (0..12).collect::<Vec<_>>());
        for r in 0..=*a.row.iter().max().unwrap() {
            assert!(a.row.iter().filter(|&&x| x == r).count() <= 6);
        }
    }

    #[test]
    fn empty_and_single() {
        assert!(plain(0, &[]).row.is_empty());
        assert_eq!(plain(1, &[(0, 0, 3)]).row, vec![0]);
    }
}
