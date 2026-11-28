#![forbid(unsafe_code)]
//! onnx-patch CLI (see the library doc): list / plan / apply, and ORT CPU runs against references.
use anyhow::{Context, Result, bail};
use onnx_patch::{apply, initializers, plan};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::Path;

// ------------------------------------------------------------------ running (ORT, CPU EP)
fn session(p: &Path) -> Result<ort::session::Session> {
    let lib = std::env::var("ORT_DYLIB_PATH").unwrap_or_else(|_| "libonnxruntime.so".into());
    let env = ort::init_from(&lib)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_name("onnx-patch")
        .build()
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    ort::session::Session::builder(&env)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_intra_threads(8)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .commit_from_file(p)
        .map_err(|e| anyhow::anyhow!("{e}"))
}

fn run_id(model: &Path, refp: &Path) -> Result<serde_json::Value> {
    let crops = common::load_crops()?;
    let rj: serde_json::Value = serde_json::from_slice(&std::fs::read(refp)?)?;
    let refs: BTreeMap<(String, u64), f32> = rj["rows"]
        .as_array()
        .context("rows")?
        .iter()
        .map(|r| {
            (
                (
                    r["frame"].as_str().unwrap().to_string(),
                    r["i"].as_u64().unwrap(),
                ),
                r["score"].as_f64().unwrap() as f32,
            )
        })
        .collect();
    let mut s = session(model)?;
    let mut got = vec![];
    for ch in crops.chunks(8) {
        let x: Vec<f32> = ch.iter().flat_map(|c| c.chw.iter().copied()).collect();
        let t = ort::value::Tensor::from_array((vec![ch.len() as i64, 3, 224, 224], x))?;
        let o = s.run(ort::inputs!["crops" => t])?;
        let (_, v) = o["emma_score"].try_extract_tensor::<f32>()?;
        got.extend_from_slice(v);
    }
    let want: Vec<f32> = crops
        .iter()
        .map(|c| refs[&(c.frame.clone(), c.i as u64)])
        .collect();
    let thr = rj["threshold"].as_f64().unwrap_or(0.5) as f32;
    let flips = got
        .iter()
        .zip(&want)
        .filter(|(a, b)| (**a >= thr) != (**b >= thr))
        .count();
    Ok(
        json!({"model": model, "reference": refp, "vs_reference": common::stats(&got, &want), "label_flips": flips,
        "first4": &got[..4], "ref_first4": &want[..4]}),
    )
}

fn run_det(model: &Path, refp: &Path) -> Result<serde_json::Value> {
    let rj: serde_json::Value = serde_json::from_slice(&std::fs::read(refp)?)?;
    let mut s = session(model)?;
    let mut rows = vec![];
    let mut worst = 0f64;
    for r in rj["rows"].as_array().context("rows")? {
        let (w, h, rgb) = common::read_png_rgb(Path::new(r["png"].as_str().unwrap()))?;
        let mut x = vec![0f32; 3 * w * h];
        for i in 0..w * h {
            for c in 0..3 {
                x[c * w * h + i] = rgb[i * 3 + c] as f32 / 255.0;
            }
        }
        let t = ort::value::Tensor::from_array((vec![1i64, 3, h as i64, w as i64], x))?;
        let o = s.run(ort::inputs!["images" => t])?;
        let (_, v) = o["output0"].try_extract_tensor::<f32>()?;
        let want: Vec<f32> = r["out"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap() as f32)
            .collect();
        // compare: class scores everywhere, boxes where the best class score > 0.1
        let na = want.len() / 6;
        let mut dscore = 0f64;
        let mut dbox = 0f64;
        for a in 0..na {
            let sc = (4..6).map(|k| want[k * na + a]).fold(0f32, f32::max);
            for k in 0..6 {
                let d = (v[k * na + a] - want[k * na + a]).abs() as f64;
                if k >= 4 {
                    dscore = dscore.max(d)
                } else if sc > 0.1 {
                    dbox = dbox.max(d)
                }
            }
        }
        worst = worst.max(dscore);
        rows.push(json!({"png": r["png"], "anchors": na, "max_score_diff": dscore, "max_box_diff_px_where_score_gt_0.1": dbox}));
    }
    Ok(json!({"model": model, "reference": refp, "worst_score_diff": worst, "frames": rows}))
}

fn main() -> Result<()> {
    let a: Vec<String> = std::env::args().collect();
    let p = |i: usize| Path::new(&a[i]);
    let r = match a.get(1).map(|s| s.as_str()) {
        Some("list") => {
            let b = std::fs::read(p(2))?;
            let v: Vec<_> = initializers(&b)?
                .into_iter()
                .map(|i| json!({"name": i.name, "dims": i.dims, "dtype": i.dtype}))
                .collect();
            json!(v)
        }
        Some("plan") => plan(&a[2], p(3), p(4), p(5))?,
        Some("apply") => apply(&a[2], p(3), p(4), p(5), p(6))?,
        Some("run-id") => run_id(p(2), p(3))?,
        Some("run-det") => run_det(p(2), p(3))?,
        _ => bail!("usage: see the module doc"),
    };
    println!("{}", serde_json::to_string_pretty(&r)?);
    Ok(())
}
