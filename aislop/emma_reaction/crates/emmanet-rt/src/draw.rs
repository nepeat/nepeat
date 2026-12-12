//! The debug drawing of infer.py: SAM mask wash + outline, dashed boxes coloured by the emma
//! score, and a filled label with Hershey text. Lines are antialiased capsules (OpenCV's
//! LINE_AA in meaning, not bit for bit).

use crate::{hershey, image::Rgb, spec::Drawing};

pub type Colour = [u8; 3]; // RGB

fn blend(img: &mut Rgb, x: usize, y: usize, c: Colour, a: f32) {
    let i = (y * img.width + x) * 3;
    for (px, &ck) in img.data[i..i + 3].iter_mut().zip(&c) {
        let v = *px as f32 * (1.0 - a) + ck as f32 * a;
        *px = v.round().clamp(0.0, 255.0) as u8;
    }
}

fn seg_dist(px: f64, py: f64, (ax, ay): (f64, f64), (bx, by): (f64, f64)) -> f64 {
    let (dx, dy) = (bx - ax, by - ay);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 {
        (((px - ax) * dx + (py - ay) * dy) / l2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let (qx, qy) = (ax + t * dx, ay + t * dy);
    ((px - qx).powi(2) + (py - qy).powi(2)).sqrt()
}

/// Stroke a polyline of width `thickness` (round caps and joins), each pixel blended once.
pub fn polyline(img: &mut Rgb, pts: &[(f64, f64)], closed: bool, thickness: f64, c: Colour) {
    if pts.is_empty() || img.width == 0 || img.height == 0 {
        return;
    }
    let r = (thickness / 2.0).max(0.5);
    let mut segs: Vec<((f64, f64), (f64, f64))> = pts.windows(2).map(|w| (w[0], w[1])).collect();
    if closed && pts.len() > 2 {
        segs.push((pts[pts.len() - 1], pts[0]));
    }
    if segs.is_empty() {
        segs.push((pts[0], pts[0]));
    }
    let pad = r + 1.0;
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for &(a, b) in &segs {
        x0 = x0.min(a.0.min(b.0));
        y0 = y0.min(a.1.min(b.1));
        x1 = x1.max(a.0.max(b.0));
        y1 = y1.max(a.1.max(b.1));
    }
    let bx0 = (x0 - pad).floor().max(0.0) as usize;
    let by0 = (y0 - pad).floor().max(0.0) as usize;
    let bx1 = ((x1 + pad).ceil().max(0.0) as usize).min(img.width - 1);
    let by1 = ((y1 + pad).ceil().max(0.0) as usize).min(img.height - 1);
    if bx0 > bx1 || by0 > by1 {
        return;
    }
    for y in by0..=by1 {
        for x in bx0..=bx1 {
            let (px, py) = (x as f64, y as f64);
            let d = segs
                .iter()
                .map(|&(a, b)| seg_dist(px, py, a, b))
                .fold(f64::MAX, f64::min);
            let cov = (r + 0.5 - d).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend(img, x, y, c, cov as f32);
            }
        }
    }
}

/// `cv2.rectangle(img, p1, p2, c, -1)`: both corners inclusive, clipped.
pub fn fill_rect(img: &mut Rgb, (x1, y1): (i32, i32), (x2, y2): (i32, i32), c: Colour) {
    let (xa, xb) = (x1.min(x2).max(0), x1.max(x2).min(img.width as i32 - 1));
    let (ya, yb) = (y1.min(y2).max(0), y1.max(y2).min(img.height as i32 - 1));
    for y in ya..=yb {
        for x in xa..=xb {
            let i = (y as usize * img.width + x as usize) * 3;
            img.data[i..i + 3].copy_from_slice(&c);
        }
    }
}

fn pyround(v: f64) -> f64 {
    v.round_ties_even()
}

/// infer.dashed_rect.
pub fn dashed_rect(
    img: &mut Rgb,
    (x1, y1): (i32, i32),
    (x2, y2): (i32, i32),
    c: Colour,
    lw: i32,
    d: &Drawing,
) {
    let (dash, gap) = (d.dash_per_lw * lw, d.gap_per_lw * lw);
    let step = (dash + gap).max(1);
    let sides = [
        ((x1, y1), (x2, y1)),
        ((x2, y1), (x2, y2)),
        ((x2, y2), (x1, y2)),
        ((x1, y2), (x1, y1)),
    ];
    for ((ax, ay), (bx, by)) in sides {
        let n = (bx - ax).abs().max((by - ay).abs());
        let (ux, uy) = (
            (bx - ax) as f64 / n.max(1) as f64,
            (by - ay) as f64 / n.max(1) as f64,
        );
        let mut s = 0;
        while s < n {
            let e = (s + dash).min(n);
            let p = (
                pyround(ax as f64 + ux * s as f64),
                pyround(ay as f64 + uy * s as f64),
            );
            let q = (
                pyround(ax as f64 + ux * e as f64),
                pyround(ay as f64 + uy * e as f64),
            );
            polyline(img, &[p, q], false, lw as f64, c);
            s += step;
        }
    }
}

/// Line width, font scale and text thickness for a frame (infer.draw).
pub fn metrics(width: usize, height: usize, d: &Drawing) -> (i32, f64, i32) {
    let side = width.max(height) as f64;
    let lw = (d.lw_min as f64).max(pyround(side / d.lw_div)) as i32;
    let fs = d.font_scale_min.max(side / d.font_scale_div);
    let tt = d.text_thickness_min.max(lw / d.text_thickness_div);
    (lw, fs, tt)
}

/// One labelled box: dashed rectangle, filled label background, black Hershey text.
pub fn labelled_box(img: &mut Rgb, xyxy: [f64; 4], c: Colour, text: &str, d: &Drawing) {
    let (lw, fs, tt) = metrics(img.width, img.height, d);
    let [x1, y1, x2, y2] = xyxy.map(|v| v.trunc() as i32);
    dashed_rect(img, (x1, y1), (x2, y2), c, lw, d);
    let ((tw, th), base) = hershey::text_size(text, fs, tt);
    let p = &d.label;
    let ty = if y1 - th - p.need >= 0 {
        y1 - p.above
    } else {
        y1 + th + p.below
    };
    fill_rect(
        img,
        (x1, ty - th - p.above),
        (x1 + tw + p.box_right, ty + base),
        c,
    );
    for stroke in hershey::text_strokes(text, (x1 + p.text_x, ty), fs) {
        polyline(img, &stroke, false, tt as f64, d.text_colour);
    }
}

/// Outline thickness for mask contours.
pub fn contour_thickness(width: usize, height: usize, d: &Drawing) -> i32 {
    (d.contour_min as f64).max(pyround(width.max(height) as f64 / d.contour_div)) as i32
}

/// Highlighter.paint for already-decided masks: wash every mask (in order), then blend the
/// outer outlines of all masks at `edge` opacity.
pub fn paint_masks(img: &mut Rgb, masks: &[(&[bool], Colour)], d: &Drawing) {
    if masks.is_empty() || img.width == 0 || img.height == 0 {
        return;
    }
    let (w, h) = (img.width, img.height);
    let r = contour_thickness(w, h, d) as f64 / 2.0;
    let reach = (r + 0.5).ceil() as usize;
    // bounding box of every mask (+ the outline reach); nothing outside changes
    let boxes: Vec<Option<(usize, usize, usize, usize)>> =
        masks.iter().map(|(m, _)| bbox(m, w)).collect();
    for ((m, c), b) in masks.iter().zip(&boxes) {
        let Some((x0, y0, x1, y1)) = *b else { continue };
        // The wash depends only on the channel byte and the mask colour.
        let wash = c.map(|ck| {
            std::array::from_fn::<_, 256, _>(|v| {
                ((1.0 - d.wash) * v as f64 + d.wash * ck as f64) as u8
            })
        });
        for y in y0..=y1 {
            let start = y * w + x0;
            let end = y * w + x1 + 1;
            let pixels = img.data[start * 3..end * 3].as_chunks_mut::<3>().0;
            for (px, &covered) in pixels.iter_mut().zip(&m[start..end]) {
                if covered {
                    for (channel, table) in px.iter_mut().zip(&wash) {
                        *channel = table[*channel as usize];
                    }
                }
            }
        }
    }
    let Some((ux0, uy0, ux1, uy1)) =
        boxes
            .iter()
            .flatten()
            .fold(None, |acc: Option<(usize, usize, usize, usize)>, b| {
                Some(match acc {
                    None => *b,
                    Some(a) => (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)),
                })
            })
    else {
        return;
    };
    let (ox0, oy0) = (ux0.saturating_sub(reach), uy0.saturating_sub(reach));
    let (ox1, oy1) = ((ux1 + reach).min(w - 1), (uy1 + reach).min(h - 1));
    let (bw, bh) = (ox1 - ox0 + 1, oy1 - oy0 + 1);
    // outline coverage in the union box; the strongest mask's colour wins
    let mut cov = vec![0f32; bw * bh];
    let mut col = vec![[0u8; 3]; bw * bh];
    let radius = reach as i64;
    let mut stencil = Vec::new();
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            let dist = ((dx * dx + dy * dy) as f64).sqrt();
            let a = (r + 0.5 - dist).clamp(0.0, 1.0) as f32;
            if a > 0.0 {
                stencil.push((dx, dy, a));
            }
        }
    }
    for ((m, c), b) in masks.iter().zip(&boxes) {
        let Some((x0, y0, x1, y1)) = *b else { continue };
        let filled = fill_holes_in(m, w, (x0, y0, x1, y1));
        let (fw, fh) = (x1 - x0 + 3, y1 - y0 + 3);
        for fy in 1..fh - 1 {
            for fx in 1..fw - 1 {
                let fi = fy * fw + fx;
                if !filled[fi]
                    || (filled[fi - 1] && filled[fi + 1] && filled[fi - fw] && filled[fi + fw])
                {
                    continue;
                }
                // boundary pixel (x, y) in frame coordinates
                let (x, y) = (x0 + fx - 1, y0 + fy - 1);
                for &(dx, dy, a) in &stencil {
                    let (qx, qy) = (x as i64 + dx, y as i64 + dy);
                    if qx < ox0 as i64 || qy < oy0 as i64 || qx > ox1 as i64 || qy > oy1 as i64 {
                        continue;
                    }
                    let j = (qy as usize - oy0) * bw + (qx as usize - ox0);
                    if a > cov[j] {
                        cov[j] = a;
                        col[j] = *c;
                    }
                }
            }
        }
    }
    let e = d.edge as f32;
    for (j, &a) in cov.iter().enumerate() {
        if a <= 0.0 {
            continue;
        }
        let i = (oy0 + j / bw) * w + ox0 + j % bw;
        for (px, &ck) in img.data[i * 3..i * 3 + 3].iter_mut().zip(&col[j]) {
            let out = *px as f32;
            let edge = out * (1.0 - a) + ck as f32 * a;
            *px = (edge.round() * e + out * (1.0 - e))
                .round()
                .clamp(0.0, 255.0) as u8;
        }
    }
}

fn bbox(m: &[bool], w: usize) -> Option<(usize, usize, usize, usize)> {
    let mut b: Option<(usize, usize, usize, usize)> = None;
    for (y, row) in m.chunks_exact(w.max(1)).enumerate() {
        let (Some(first), Some(last)) = (row.iter().position(|&v| v), row.iter().rposition(|&v| v))
        else {
            continue;
        };
        b = Some(match b {
            None => (first, y, last, y),
            Some(a) => (a.0.min(first), a.1, a.2.max(last), y),
        });
    }
    b
}

// The mask's box with a one-pixel empty border, holes filled (RETR_EXTERNAL ignores them).
fn fill_holes_in(
    m: &[bool],
    w: usize,
    (x0, y0, x1, y1): (usize, usize, usize, usize),
) -> Vec<bool> {
    let (fw, fh) = (x1 - x0 + 3, y1 - y0 + 3);
    // 0 = unvisited background, 1 = mask, 2 = outside. The empty border connects
    // every exterior region, so a single four-connected flood from (0, 0) suffices.
    let mut local = vec![0u8; fw * fh];
    for y in y0..=y1 {
        let start = (y - y0 + 1) * fw + 1;
        for (dst, &on) in local[start..start + fw - 2]
            .iter_mut()
            .zip(&m[y * w + x0..=y * w + x1])
        {
            *dst = u8::from(on);
        }
    }
    let mut seeds = vec![(0, 0)];
    while let Some((x, y)) = seeds.pop() {
        let row = &mut local[y * fw..(y + 1) * fw];
        if row[x] != 0 {
            continue;
        }
        let left = row[..x].iter().rposition(|&v| v != 0).map_or(0, |j| j + 1);
        let end = x + row[x..].iter().position(|&v| v != 0).unwrap_or(fw - x);
        row[left..end].fill(2);
        for ny in [y.checked_sub(1), (y + 1 < fh).then_some(y + 1)]
            .into_iter()
            .flatten()
        {
            let mut in_run = false;
            for (i, &v) in local[ny * fw + left..ny * fw + end].iter().enumerate() {
                if v == 0 && !in_run {
                    seeds.push((left + i, ny));
                }
                in_run = v == 0;
            }
        }
    }
    local.into_iter().map(|v| v != 2).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holes_are_filled() {
        // 5x5 ring
        let mut m = vec![true; 25];
        m[12] = false;
        assert_eq!(
            fill_holes_in(&m, 5, (0, 0, 4, 4))
                .iter()
                .filter(|&&v| v)
                .count(),
            25
        );
        let mut empty = vec![false; 25];
        empty[0] = true;
        assert_eq!(
            fill_holes_in(&empty, 5, (0, 0, 4, 4))
                .iter()
                .filter(|&&v| v)
                .count(),
            1
        );
    }
}
