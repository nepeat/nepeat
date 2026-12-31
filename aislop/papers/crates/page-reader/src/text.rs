//! Uses the text layer of a PDF page.

use crate::{Line, Page, Quad, Source, picture};
use anyhow::{Context, Result};
use pdfium_render::prelude::*;

/// More than this are no page that somebody can read. What can be seen of it is read from its picture.
const MOST_LETTERS: i32 = 100_000;
/// Fewer letters than this are a stamp or a page number, not the text of the page.
const FEWEST_LETTERS: usize = 16;
/// A fax machine or a scanner prints one line above the picture of the page.
const FEWEST_LETTERS_OVER_A_PICTURE: usize = 300;
/// Hidden text comes from somebody else's reader. In a short file ours reads the picture again, in a long one it is good enough.
const LONG_FILE: u32 = 10;

#[derive(PartialEq)]
pub(crate) enum Layer {
    Text,
    Picture,
    Tiles,
}

pub(crate) fn layer(page: &PdfPage<'_>, pages: u32) -> Result<Layer> {
    let text = page.text().context("opening the text layer")?;
    if text.len() > MOST_LETTERS {
        return Ok(Layer::Picture);
    }
    let (mut letters, mut broken) = (0, 0);
    for c in text.all().chars().filter(|c| !c.is_whitespace()) {
        letters += 1;
        broken += usize::from(c.is_control() || matches!(c, '\u{fffd}' | '\u{fffe}' | '\u{e000}'..='\u{f8ff}'));
    }
    if letters < FEWEST_LETTERS || broken * 20 > letters || (pages <= LONG_FILE && is_hidden(&text)) {
        return Ok(Layer::Picture);
    }
    if letters < FEWEST_LETTERS_OVER_A_PICTURE {
        return pictures(page);
    }
    Ok(Layer::Text)
}

fn pictures(page: &PdfPage<'_>) -> Result<Layer> {
    let visible = page.boundaries().bounding()?.bounds;
    let mut threshold = visible.width().value * visible.height().value * 0.7;
    let mut tiles = vec![];
    for image in page
        .objects()
        .iter()
        .filter(|o| o.object_type() == PdfPageObjectType::Image && o.is_active().unwrap_or(true))
    {
        let Ok(bounds) = image.bounds() else { continue };
        let mut left = bounds.left().value.max(visible.left().value);
        let mut right = bounds.right().value.min(visible.right().value);
        let mut bottom = bounds.bottom().value.max(visible.bottom().value);
        let mut top = bounds.top().value.min(visible.top().value);
        if let Some(clip) = image.get_clip_path() {
            for path in clip.iter() {
                let mut points = path.iter().map(|point| point.point());
                let Some((x, y)) = points.next() else { continue };
                let (mut l, mut r, mut b, mut t) = (x.value, x.value, y.value, y.value);
                for (x, y) in points {
                    l = l.min(x.value);
                    r = r.max(x.value);
                    b = b.min(y.value);
                    t = t.max(y.value);
                }
                left = left.max(l);
                right = right.min(r);
                bottom = bottom.max(b);
                top = top.min(t);
            }
        }
        if left < right && bottom < top {
            if (right - left) * (top - bottom) > threshold {
                return Ok(Layer::Picture);
            }
            tiles.push((left, right, bottom, top));
        }
    }
    if tiles.len() < 2 {
        return Ok(Layer::Text);
    }
    let mut left = visible.right().value;
    let mut right = visible.left().value;
    let mut bottom = visible.top().value;
    let mut top = visible.bottom().value;
    let mut total = 0.0;
    for &(x0, x1, y0, y1) in &tiles {
        left = left.min(x0);
        right = right.max(x1);
        bottom = bottom.min(y0);
        top = top.max(y1);
        total += (x1 - x0) * (y1 - y0);
    }
    threshold = threshold.max((right - left) * (top - bottom) * 0.95);
    if total <= threshold {
        return Ok(Layer::Text);
    }
    tiles.sort_unstable_by(|a, b| a.2.total_cmp(&b.2));
    let mut edges: Vec<_> = tiles.iter().flat_map(|&(left, right, _, _)| [left, right]).collect();
    edges.sort_unstable_by(f32::total_cmp);
    edges.dedup();
    let mut area = 0.0;
    for strip in edges.windows(2) {
        let mut covered_to = visible.bottom().value;
        for &(left, right, bottom, top) in &tiles {
            if left <= strip[0] && right >= strip[1] && top > covered_to {
                area += (strip[1] - strip[0]) * (top - bottom.max(covered_to));
                covered_to = top;
            }
        }
        if area > threshold {
            return Ok(Layer::Tiles);
        }
    }
    Ok(Layer::Text)
}

fn is_hidden(text: &PdfPageText<'_>) -> bool {
    let modes: Vec<_> = text
        .chars()
        .iter()
        .filter(|c| c.unicode_char().is_some_and(|c| !c.is_whitespace()))
        .take(40)
        .filter_map(|c| c.render_mode().ok())
        .collect();
    modes.iter().filter(|&&m| m == PdfPageTextRenderMode::Invisible).count() * 2 > modes.len()
}

struct Letter {
    c: char,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

pub(crate) fn read(number: u32, page: &PdfPage<'_>) -> Result<Page> {
    let (width, height) = (page.width().value, page.height().value);
    // PDFium turns the page upright when it maps a point to a picture, which is what we want to know.
    let scale = 20_000.0 / width.max(height);
    let (w, h) = ((width * scale) as i32, (height * scale) as i32);
    let config = PdfRenderConfig::new().set_target_size(w, h);
    let place = |x: PdfPoints, y: PdfPoints| {
        page.points_to_pixels(x, y, &config)
            .map(|(x, y)| [x as f32 / w as f32, y as f32 / h as f32])
    };
    let text = page.text().context("opening the text layer")?;
    let mut lines: Vec<Vec<Letter>> = vec![vec![]];
    let mut half = None;
    for letter in text.chars().iter() {
        let Some(c) = whole(&mut half, letter.unicode_value()) else {
            continue;
        };
        if c == '\n' || c == '\r' {
            lines.push(vec![]);
            continue;
        }
        if c.is_control() {
            continue;
        }
        let line = lines.last_mut().context("a line")?;
        // PDFium adds spaces between words that have none in the file. They have no place of their own.
        let made_up = letter.is_generated().unwrap_or(false);
        let Ok(bounds) = letter.loose_bounds() else { continue };
        if made_up || (c == ' ' && bounds.width().value <= 0.0) {
            if let Some(at) = line.last().map(|l| (l.right, l.top, l.bottom)) {
                line.push(Letter {
                    c: ' ',
                    left: at.0,
                    top: at.1,
                    right: at.0,
                    bottom: at.2,
                });
            }
            continue;
        }
        let (Ok(a), Ok(b)) = (
            place(bounds.left(), bounds.top()),
            place(bounds.right(), bounds.bottom()),
        ) else {
            continue;
        };
        line.push(Letter {
            c,
            left: a[0].min(b[0]),
            top: a[1].min(b[1]),
            right: a[0].max(b[0]),
            bottom: a[1].max(b[1]),
        });
    }
    let mut out: Vec<Line> = vec![];
    for letters in &mut lines {
        while letters.last().is_some_and(|l| l.c.is_whitespace()) {
            letters.pop();
        }
        let start = letters
            .iter()
            .position(|l| !l.c.is_whitespace())
            .unwrap_or(letters.len());
        for cell in cells(&letters[start..]) {
            let row = match out.last() {
                Some(last) if beside(last, cell) => last.row,
                Some(last) => last.row + 1,
                None => 0,
            };
            out.push(line(cell, row));
        }
    }
    Ok(Page {
        scan: None,
        number,
        width,
        height,
        source: Source::Text,
        lines: out,
    })
}

/// PDFium tells a rare letter, such as the first one of the name 𠮷野, in two halves.
fn whole(half: &mut Option<u32>, unit: u32) -> Option<char> {
    match (half.take(), unit) {
        (_, 0xd800..=0xdbff) => {
            *half = Some(unit);
            None
        }
        (Some(high), 0xdc00..=0xdfff) => char::from_u32(0x10000 + ((high - 0xd800) << 10) + (unit - 0xdc00)),
        _ => char::from_u32(unit),
    }
}

/// Words that stand far apart are cells of a table, even when the file has them in one line.
fn cells(letters: &[Letter]) -> Vec<&[Letter]> {
    let mut cells = vec![];
    let mut start = 0;
    let mut last: Option<&Letter> = None;
    for (i, letter) in letters.iter().enumerate().filter(|(_, l)| !l.c.is_whitespace()) {
        if last.is_some_and(|last| letter.left - last.right > 2.0 * (last.bottom - last.top)) {
            cells.push(&letters[start..i]);
            start = i;
        }
        last = Some(letter);
    }
    if start < letters.len() {
        cells.push(&letters[start..]);
    }
    cells
}

fn beside(line: &Line, cell: &[Letter]) -> bool {
    let (top, bottom) = (line.quad[0][1], line.quad[2][1]);
    let middle = cell.first().map_or(-1.0, |l| (l.top + l.bottom) / 2.0);
    top < middle && middle < bottom && cell[0].left >= line.quad[1][0]
}

fn line(letters: &[Letter], row: u32) -> Line {
    let end = letters
        .iter()
        .rposition(|l| !l.c.is_whitespace())
        .map_or(letters.len(), |i| i + 1);
    let letters = &letters[..end];
    let least = |f: fn(&Letter) -> f32| letters.iter().map(f).fold(1.0, f32::min);
    let most = |f: fn(&Letter) -> f32| letters.iter().map(f).fold(0.0, f32::max);
    let (left, right) = (least(|l| l.left), most(|l| l.right));
    let (top, bottom) = (least(|l| l.top), most(|l| l.bottom));
    let quad: Quad = [[left, top], [right, top], [right, bottom], [left, bottom]].map(|p| p.map(picture::part));
    let width = (right - left).max(f32::EPSILON);
    let mut at = 0.0;
    let mut edges: Vec<f32> = letters
        .iter()
        .map(|l| {
            at = picture::round(((l.left - left) / width).clamp(at, 1.0));
            at
        })
        .collect();
    edges.push(1.0);
    Line {
        text: letters.iter().map(|l| l.c).collect(),
        sure: 1.0,
        quad,
        row,
        edges,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_letter_in_two_halves_is_one_letter() {
        let mut half = None;
        let units = [0x96fb, 0xd842, 0xdfb7, 0x91ce, 0xd842, 0x41, 0xdfb7];
        let text: String = units.into_iter().filter_map(|unit| whole(&mut half, unit)).collect();
        assert_eq!(text, "電𠮷野A");
    }

    fn letters(text: &str, left: f32) -> Vec<Letter> {
        text.chars()
            .enumerate()
            .map(|(i, c)| Letter {
                c,
                left: left + i as f32 * 0.01,
                top: 0.5,
                right: left + (i + 1) as f32 * 0.01,
                bottom: 0.52,
            })
            .collect()
    }

    #[test]
    fn a_wide_gap_ends_a_cell() {
        let mut row = letters("Total ", 0.1);
        row.extend(letters("$9.00", 0.8));
        let cells: Vec<Line> = cells(&row).into_iter().map(|c| line(c, 0)).collect();
        assert_eq!(
            cells.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(),
            ["Total", "$9.00"]
        );
        assert_eq!(cells[1].edges.len(), 6);
        assert!(beside(&cells[0], &letters("$9.00", 0.8)));
    }
}
