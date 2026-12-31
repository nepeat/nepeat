//! One long page from several photos. Each photo becomes a flat strip with its rows of text. Two strips are joined only
//! where both show the same rows, and are cut between two of them, so no row can be lost or stand there twice.

use crate::{
    Page, Source, picture,
    scan::strip::{MAX_HEIGHT, WIDTH},
};
use anyhow::{Context, Result};
use image::{RgbImage, codecs::jpeg::JpegEncoder, imageops};
use serde::{Deserialize, Serialize};
use std::ops::Range;

const COMMENT: &[u8] = b"\xff\xfe\x00\x0dpapers-long";

pub(crate) fn marked(file: &[u8]) -> bool {
    file.strip_prefix(b"\xff\xd8")
        .is_some_and(|rest| rest.starts_with(COMMENT))
}

#[derive(Deserialize, Serialize)]
struct Row {
    /// Letters and digits only, and those that are easily taken for each other as one.
    text: String,
    top: f32,
    bottom: f32,
}

impl Row {
    fn middle(&self) -> f32 {
        (self.top + self.bottom) / 2.
    }

    /// Such as a row of stars, which is read in another way each time.
    fn is_rule(&self) -> bool {
        let mut signs: Vec<_> = self.text.chars().collect();
        signs.sort_unstable();
        signs.dedup();
        signs.len() < 3 && !signs.iter().any(char::is_ascii)
    }

    fn digits(&self) -> Vec<char> {
        self.text.chars().filter(char::is_ascii_digit).collect()
    }
}

fn plain(text: &str) -> impl Iterator<Item = char> {
    text.chars()
        .filter(|c| c.is_alphanumeric() || *c == '|')
        .flat_map(char::to_uppercase)
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' | '|' => '1',
            'S' => '5',
            'B' => '8',
            'Z' => '2',
            c => c,
        })
}

pub(crate) struct Strip {
    image: RgbImage,
    rows: Vec<Row>,
}

impl Strip {
    pub(crate) fn new(ocr: &picture::Ocr, image: RgbImage) -> Result<Self> {
        let page = read(ocr, image.clone())?;
        let mut rows: Vec<Row> = vec![];
        for cells in page.lines.chunk_by(|a, b| a.row == b.row) {
            let mut cells: Vec<_> = cells.iter().collect();
            cells.sort_by(|a, b| a.quad[0][0].total_cmp(&b.quad[0][0]));
            let heights = || cells.iter().flat_map(|l| l.quad).map(|p| p[1] * page.height);
            let row = Row {
                text: cells.iter().flat_map(|l| plain(&l.text)).collect(),
                top: heights().fold(f32::MAX, f32::min),
                bottom: heights().fold(0., f32::max),
            };
            if row.text.chars().count() > 1 {
                rows.push(row);
            }
        }
        rows.sort_by(|a, b| a.middle().total_cmp(&b.middle()));
        Ok(Self { image, rows })
    }

    pub(crate) fn write(&self) -> Result<Vec<u8>> {
        let rows = serde_json::to_vec(&self.rows)?;
        let mut out = (rows.len() as u32).to_le_bytes().to_vec();
        out.extend(rows);
        JpegEncoder::new_with_quality(&mut out, 97).encode_image(&self.image)?;
        Ok(out)
    }

    pub(crate) fn parse(file: &[u8]) -> Result<Self> {
        let (length, rest) = file.split_first_chunk().context("Missing rows")?;
        let (rows, image) = rest
            .split_at_checked(u32::from_le_bytes(*length) as usize)
            .context("Truncated rows")?;
        Ok(Self {
            image: image::load_from_memory_with_format(image, image::ImageFormat::Jpeg)?.into_rgb8(),
            rows: serde_json::from_slice(rows)?,
        })
    }

    /// How much of the narrow line at this height is dark.
    fn ink(&self, y: u32) -> usize {
        let margin = WIDTH / 24;
        (y.saturating_sub(2)..(y + 3).min(self.image.height()))
            .map(|y| {
                (margin..WIDTH - margin)
                    .filter(|&x| self.image.get_pixel(x, y)[1] < 150)
                    .count()
            })
            .max()
            .unwrap_or(0)
    }

    /// The quietest place between the middles of this row and the next.
    fn gap(&self, row: usize) -> (usize, f32, u32) {
        let (from, to) = (self.rows[row].middle(), self.rows[row + 1].middle());
        let part = |y: u32| (y as f32 - from) / (to - from).max(1.);
        (from as u32..=to as u32)
            .map(|y| (self.ink(y), (part(y) - 0.5).abs(), y))
            .min_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)))
            .map(|(ink, _, y)| (ink, part(y), y))
            .unwrap()
    }

    /// Whether a row can be the rest of one that the photo cuts off.
    fn is_cut(&self, row: usize) -> bool {
        self.rows[row].top < 20. || self.rows[row].bottom > self.image.height() as f32 - 20.
    }
}

fn distance<T: PartialEq>(a: &[T], b: &[T]) -> usize {
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut corner = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (above.min(row[j]) + 1).min(corner + usize::from(x != y));
            corner = above;
        }
    }
    row[b.len()]
}

const GAP: f32 = 0.7;

/// The best way to lay one list of rows over the other, from an end of one to an end of the other.
struct Path {
    score: f32,
    start: (usize, usize),
    end: (usize, usize),
    same: Vec<(usize, usize)>,
}

fn path(score: &[Vec<f32>], without: &[(usize, usize)]) -> Path {
    let (n, m) = (score.len(), score[0].len());
    let worth = |i: usize, j: usize| {
        if without.contains(&(i, j)) { -1. } else { score[i][j] }
    };
    let mut best = vec![vec![0f32; m + 1]; n + 1];
    for i in 1..=n {
        for j in 1..=m {
            best[i][j] = (best[i - 1][j - 1] + worth(i - 1, j - 1))
                .max(best[i - 1][j] - GAP)
                .max(best[i][j - 1] - GAP);
        }
    }
    let ends = (0..=m).map(|j| (n, j)).chain((0..n).map(|i| (i, m)));
    let end = ends.max_by(|a, b| best[a.0][a.1].total_cmp(&best[b.0][b.1])).unwrap();
    let (mut i, mut j) = end;
    let mut same = vec![];
    while i > 0 && j > 0 {
        if best[i][j] == best[i - 1][j - 1] + worth(i - 1, j - 1) {
            (i, j) = (i - 1, j - 1);
            if worth(i, j) >= 0. {
                same.push((i, j));
            }
        } else if best[i][j] == best[i - 1][j] - GAP {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    same.reverse();
    Path {
        score: best[end.0][end.1],
        start: (i, j),
        end,
        same,
    }
}

enum Place {
    Above,
    Below,
    /// Everything on the first is on the second too.
    Within,
    Around,
}

/// How the first strip lies to the second, and the rows that both have. Nothing unless it is certain: every row that
/// both should show is there on both, with the same numbers, and there is no second way to lay them.
fn overlap(a: &Strip, b: &Strip) -> Option<(Place, Vec<(usize, usize)>)> {
    let letters = |strip: &Strip| -> Vec<Vec<char>> { strip.rows.iter().map(|r| r.text.chars().collect()).collect() };
    let (first, second) = (letters(a), letters(b));
    if first.is_empty() || second.is_empty() {
        return None;
    }
    let score: Vec<Vec<f32>> = first
        .iter()
        .map(|x| {
            second
                .iter()
                .map(|y| {
                    let unlike = distance(x, y) as f32 / x.len().max(y.len()) as f32;
                    if unlike > 0.25 { -1. } else { 1. - 4. * unlike }
                })
                .collect()
        })
        .collect();
    let found = path(&score, &[]);
    let mut texts: Vec<_> = found.same.iter().map(|&(i, _)| &first[i]).collect();
    texts.sort_unstable();
    texts.dedup();
    if texts.len() < 4 || path(&score, &found.same).score * 3. > found.score {
        return None;
    }
    let missed = |strip: &Strip, rows: Range<usize>, seen: &dyn Fn(usize) -> bool| {
        rows.filter(|&i| !seen(i) && !strip.is_cut(i) && !strip.rows[i].is_rule())
            .count()
    };
    let missed = missed(a, found.start.0..found.end.0, &|i| found.same.iter().any(|s| s.0 == i))
        + missed(b, found.start.1..found.end.1, &|j| found.same.iter().any(|s| s.1 == j));
    let other = found.same.iter().filter(|&&(i, j)| {
        let (x, y) = (a.rows[i].digits(), b.rows[j].digits());
        !a.is_cut(i) && !b.is_cut(j) && distance(&x, &y) > (x.len().max(y.len()) / 8).max(1)
    });
    if (missed + other.count()) * 16 > found.same.len() {
        return None;
    }
    let place = match (found.start, found.end) {
        ((0, _), (n, _)) if n == a.rows.len() => Place::Within,
        ((_, 0), (_, m)) if m == b.rows.len() => Place::Around,
        ((_, 0), _) => Place::Above,
        _ => Place::Below,
    };
    Some((place, found.same))
}

/// Where to leave the upper strip and go on in the lower one: between two rows that follow each other on both.
fn cut(a: &Strip, b: &Strip, same: &[(usize, usize)]) -> Option<(u32, u32)> {
    let middle = same.len() as f32 / 2.;
    same.windows(2)
        .enumerate()
        .filter(|(_, w)| w[1] == (w[0].0 + 1, w[0].1 + 1))
        .filter_map(|(n, w)| {
            let ((ink, part, y), (ink_below, part_below, z)) = (a.gap(w[0].0), b.gap(w[0].1));
            let quiet = ink.max(ink_below) < WIDTH as usize / 100 && (part - part_below).abs() < 0.3;
            quiet.then_some(((n as f32 + 1. - middle).abs(), (y, z)))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, at)| at)
}

pub(crate) fn join(strips: &[Strip]) -> Option<RgbImage> {
    let n = strips.len();
    let mut below = vec![vec![None; n]; n];
    let mut left: Vec<_> = (0..n).collect();
    for i in 0..n {
        for j in i + 1..n {
            let Some((place, same)) = overlap(&strips[i], &strips[j]) else {
                continue;
            };
            match place {
                Place::Above => below[i][j] = Some(same),
                Place::Below => below[j][i] = Some(same.into_iter().map(|(i, j)| (j, i)).collect()),
                Place::Within => left.retain(|&k| k != i),
                Place::Around => left.retain(|&k| k != j),
            }
        }
    }
    let mut pieces = vec![];
    let mut start = 0;
    let mut height = 0;
    while !left.is_empty() {
        let mut heads = left
            .iter()
            .copied()
            .filter(|&i| left.iter().all(|&j| below[j][i].is_none()));
        let i = heads.next()?;
        if heads.next().is_some() {
            return None;
        }
        left.retain(|&j| j != i);
        let (end, next) = if left.is_empty() {
            (strips[i].image.height(), 0)
        } else {
            let &j = left.iter().find(|&&j| left.iter().all(|&k| below[k][j].is_none()))?;
            cut(&strips[i], &strips[j], below[i][j].as_ref()?)?
        };
        if end <= start {
            return None;
        }
        pieces.push((&strips[i].image, start, end));
        height += end - start;
        start = next;
    }
    if pieces.len() < 2 || height > MAX_HEIGHT {
        return None;
    }
    let mut page = RgbImage::new(WIDTH, height);
    let mut y = 0;
    for (image, start, end) in pieces {
        imageops::replace(
            &mut page,
            &imageops::crop_imm(image, 0, start, WIDTH, end - start).to_image(),
            0,
            y,
        );
        y += i64::from(end - start);
    }
    Some(page)
}

pub(crate) fn write(page: &RgbImage) -> Result<Vec<u8>> {
    let mut jpeg = vec![];
    JpegEncoder::new_with_quality(&mut jpeg, 93).encode_image(page)?;
    jpeg.splice(2..2, COMMENT.iter().copied());
    Ok(jpeg)
}

pub fn sections(image: &RgbImage, count: u32) -> Vec<std::ops::Range<u32>> {
    let mut bands = vec![];
    let mut start = 0;
    let margin = image.width() / 24;
    let count = count.clamp(1, (image.height() / 16).max(1));
    let radius = image.height() / count / 14;
    for i in 1..count {
        let target = (u64::from(image.height()) * u64::from(i) / u64::from(count)) as u32;
        let end = (target - radius..=target + radius)
            .min_by_key(|&y| {
                let ink = (y - 3..y + 3)
                    .flat_map(|j| {
                        (margin..image.width() - margin)
                            .step_by(3)
                            .map(move |x| image.get_pixel(x, j)[1])
                    })
                    .map(|g| 205u32.saturating_sub(g as u32))
                    .sum::<u32>();
                ink + y.abs_diff(target)
            })
            .unwrap();
        bands.push(start..end);
        start = end;
    }
    bands.push(start..image.height());
    bands
}

pub(crate) fn read(ocr: &picture::Ocr, image: RgbImage) -> Result<Page> {
    let mut page = Page {
        scan: None,
        number: 1,
        width: image.width() as f32,
        height: image.height() as f32,
        source: Source::Picture,
        lines: vec![],
    };
    let mut row = 0;
    for band in sections(&image, image.height().div_ceil(1750)) {
        let tile = imageops::crop_imm(&image, 0, band.start, image.width(), band.len() as u32).to_image();
        let part = ocr.read(1, tile, None)?;
        let base = row;
        for mut line in part.lines {
            for corner in &mut line.quad {
                corner[1] = (band.start as f32 + corner[1] * part.height) / page.height;
            }
            line.row += base;
            row = row.max(line.row + 1);
            page.lines.push(line);
        }
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEIGHT: u32 = 60;

    /// A strip with these rows. Each has a bar in a shade of its own, by which it is found on the page.
    fn strip(rows: &[(u8, String)]) -> Strip {
        let mut image = RgbImage::from_pixel(WIDTH, HEIGHT * rows.len() as u32 + 20, image::Rgb([250; 3]));
        let rows = (0..).zip(rows).map(|(i, (shade, text))| {
            let top = 40 + i * HEIGHT;
            let bar = RgbImage::from_pixel(1000, 30, image::Rgb([*shade; 3]));
            imageops::replace(&mut image, &bar, 100, top.into());
            Row {
                text: plain(text).collect(),
                top: top as f32,
                bottom: (top + 30) as f32,
            }
        });
        let rows = rows.collect();
        Strip { image, rows }
    }

    fn receipt(price: impl Fn(usize) -> usize) -> Vec<(u8, String)> {
        let names = ["Fennel", "Rice flour", "Oat milk", "Cashews", "Honey", "Plums", "Tofu"];
        (0..60)
            .map(|i| {
                let text = format!("{} {} {}", 3103 + 47 * i, names[i % 7], price(i));
                (2 * i as u8, text)
            })
            .collect()
    }

    fn shades(page: &RgbImage) -> Vec<u8> {
        let column: Vec<u8> = (0..page.height()).map(|y| page.get_pixel(600, y)[0]).collect();
        let bars = column.chunk_by(|a, b| a == b).filter(|bar| bar[0] < 150);
        bars.map(|bar| {
            assert_eq!(bar.len(), 30);
            bar[0]
        })
        .collect()
    }

    fn all(rows: &[(u8, String)]) -> Option<Vec<u8>> {
        Some(rows.iter().map(|row| row.0).collect())
    }

    #[test]
    fn ten_strips_in_any_order_give_each_row_once_and_a_missing_one_gives_no_page() {
        let rows = receipt(|i| 100 + i * 127 % 785);
        let strips = || {
            (0..10)
                .map(|i| strip(&rows[i * 5..i * 5 + 15]))
                .rev()
                .collect::<Vec<_>>()
        };
        let mut some = strips();
        some.swap(2, 7);
        assert_eq!(join(&some).as_ref().map(shades), all(&rows));
        some.retain(|s| !s.rows[0].text.starts_with("3573") && !s.rows[0].text.starts_with("3808"));
        assert!(join(&some).is_none());
    }

    #[test]
    fn a_photo_that_shows_nothing_new_is_left_out() {
        let rows = receipt(|i| 100 + i * 127 % 785);
        let strips = [&rows[..30], &rows[..30], &rows[8..25], &rows[20..]].map(strip);
        assert_eq!(join(&strips).as_ref().map(shades), all(&rows));
        assert!(join(&strips[..2]).is_none());
    }

    #[test]
    fn equal_rows_other_prices_and_few_common_rows_give_no_page() {
        let rows = receipt(|i| 100 + i * 127 % 785);
        let other = receipt(|i| 100 + i * 131 % 785);
        assert!(join(&[strip(&rows[..30]), strip(&other[18..])]).is_none());
        assert!(join(&[strip(&rows[..30]), strip(&rows[27..])]).is_none());
        let mut same = rows.clone();
        for row in &mut same[15..35] {
            row.1 = "Coffee 3.50".into();
        }
        assert!(join(&[strip(&same[..30]), strip(&same[20..])]).is_none());
    }

    #[test]
    fn one_row_that_only_one_photo_shows_gives_no_page_but_one_cut_off_does() {
        let rows = receipt(|i| 100 + i * 127 % 785);
        let mut gap = rows[18..].to_vec();
        gap.remove(5);
        assert!(join(&[strip(&rows[..30]), strip(&gap)]).is_none());
        let mut cut = rows[..30].to_vec();
        cut[29].1 = "5TNFMNOJ".into();
        assert_eq!(
            join(&[strip(&cut), strip(&rows[18..])]).as_ref().map(shades),
            all(&rows)
        );
    }
}
