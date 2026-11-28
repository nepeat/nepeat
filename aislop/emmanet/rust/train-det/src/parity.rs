//! Forward parity: the tch YOLO11m built from a checkpoint against the shipped ONNX graph
//! (BatchNorm folded by the exporter) on the 53 fixture det inputs, eval mode, fp32.

use crate::model::Yolo;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::path::Path;
use tch::{Device, Kind, Tensor};

/// A fixture det input: name, width, height, CHW / 255.
pub type Fixture = (String, usize, usize, Vec<f32>);

/// The fixture det inputs (letterboxed uint8 PNGs).
pub fn fixtures() -> Result<Vec<Fixture>> {
    let dir = common::data_dir().join("onnx/fixtures/frames");
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .with_context(|| format!("reading {}", dir.display()))?
        .flatten()
        .filter(|e| e.path().join("det_input.png").is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|n| {
            let (w, h, rgb) = common::read_png_rgb(&dir.join(&n).join("det_input.png"))?;
            let mut x = vec![0f32; 3 * w * h];
            for i in 0..w * h {
                for c in 0..3 {
                    x[c * w * h + i] = rgb[i * 3 + c] as f32 / 255.0;
                }
            }
            Ok((n, w, h, x))
        })
        .collect()
}

/// max |a - b| over everything, over the score rows, and over the box rows where the
/// reference's best class score > 0.1 (the boxes of anchors that matter).
fn diffs(got: &[f32], want: &[f32], nc: usize) -> (f64, f64, f64) {
    let na = want.len() / (4 + nc);
    let (mut all, mut sc, mut bx) = (0f64, 0f64, 0f64);
    for a in 0..na {
        let best = (4..4 + nc).map(|k| want[k * na + a]).fold(0f32, f32::max);
        for k in 0..4 + nc {
            let d = (got[k * na + a] - want[k * na + a]).abs() as f64;
            all = all.max(d);
            if k >= 4 {
                sc = sc.max(d);
            } else if best > 0.1 {
                bx = bx.max(d);
            }
        }
    }
    (all, sc, bx)
}

/// tch eval forward of a checkpoint vs ONNX Runtime (CPU EP) on graph_dir's detector.
pub fn run(model: &Yolo, graph_dir: &Path) -> Result<Value> {
    let opts = emmanet_rt::pipeline::options(emmanet_rt::engine::Device::Cpu);
    let mut ort = emmanet_rt::Models::load_with(graph_dir, None, &opts, false, false)?;
    let mut rows = vec![];
    let (mut wa, mut ws, mut wb) = (0f64, 0f64, 0f64);
    for (name, w, h, x) in fixtures()? {
        let xt = Tensor::f_from_slice(&x)?
            .f_reshape([1, 3, h as i64, w as i64])?
            .f_to_device(model.dev)?;
        let got: Vec<f32> = {
            let _g = tch::no_grad_guard();
            let y = model.infer(&model.forward(&xt, false)?)?;
            Vec::<f32>::try_from(
                y.f_to_device(Device::Cpu)?
                    .f_to_kind(Kind::Float)?
                    .f_view([-1])?,
            )?
        };
        let (_, want) = ort.detect_raw(x, [1, 3, h, w])?;
        let (a, s, b) = diffs(&got, &want, 2);
        wa = wa.max(a);
        ws = ws.max(s);
        wb = wb.max(b);
        rows.push(json!({"frame": name, "w": w, "h": h, "max_abs": a, "max_score": s, "max_box_px_where_score_gt_0.1": b}));
    }
    Ok(
        json!({"graph_dir": graph_dir, "frames": rows.len(), "worst_max_abs": wa, "worst_score": ws,
        "worst_box_px_where_score_gt_0.1": wb, "rows": rows}),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn diffs_split_rows() {
        // 2 anchors, nc = 2: rows x, y, w, h, s0, s1
        let want = [1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 0.05, 0.9, 0.0, 0.0];
        let mut got = want;
        got[0] += 0.5; // box of anchor 0 (score 0.05: not counted as a box diff)
        got[1] += 0.25; // box of anchor 1 (score 0.9)
        got[11] += 0.125; // score
        let (a, s, b) = super::diffs(&got, &want, 2);
        assert_eq!((a, s, b), (0.5, 0.125, 0.25));
    }
}
