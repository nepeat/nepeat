//! Pixel ops against references made by the Python stack (PIL 13, OpenCV 4.13):
//! EMMANET_RT_GOLDEN=DIR, DIR made by tests/make_golden.py (in the emmanet dev shell:
//! `python -I tests/make_golden.py DIR`); skipped when the variable is unset.
#![forbid(unsafe_code)]
use emmanet_rt::{hershey, image, pngio};
use std::path::PathBuf;

#[test]
fn golden_ops() -> anyhow::Result<()> {
    let Some(dir) = std::env::var_os("EMMANET_RT_GOLDEN").map(PathBuf::from) else {
        eprintln!("SKIP golden_ops: EMMANET_RT_GOLDEN is not set");
        return Ok(());
    };
    let g: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("golden.json"))?)?;
    let mut bad = 0;
    for c in g["cases"].as_array().into_iter().flatten() {
        let (kind, i) = (c[0].as_str().unwrap_or(""), c[1].as_u64().unwrap_or(0));
        let (ow, oh) = (
            c[2].as_u64().unwrap_or(0) as usize,
            c[3].as_u64().unwrap_or(0) as usize,
        );
        let src = pngio::read_rgb(&dir.join(format!("{kind}_in_{i}.png")))?;
        let want = pngio::read_rgb(&dir.join(format!("{kind}_out_{i}.png")))?;
        let got = if kind == "pil" {
            image::resize_bicubic_pillow(&src, ow, oh)
        } else {
            image::resize_linear(&src, ow, oh)
        };
        let diffs: Vec<i32> = got
            .data
            .iter()
            .zip(&want.data)
            .map(|(a, b)| (*a as i32 - *b as i32).abs())
            .collect();
        let max = diffs.iter().copied().max().unwrap_or(0);
        let exact = diffs.iter().filter(|&&d| d == 0).count() as f64 / diffs.len().max(1) as f64;
        eprintln!(
            "{kind} {i}: {}x{} -> {ow}x{oh}: max |diff| {max}, exact {:.4}%",
            src.width,
            src.height,
            exact * 100.0
        );
        if kind == "pil" && max > 0 || max > 1 {
            bad += 1;
        }
    }
    for t in g["texts"].as_array().into_iter().flatten() {
        let ((w, h), b) = hershey::text_size(
            t[0].as_str().unwrap_or(""),
            t[1].as_f64().unwrap_or(0.0),
            t[2].as_i64().unwrap_or(0) as i32,
        );
        let want = (
            t[3].as_i64().unwrap_or(-1) as i32,
            t[4].as_i64().unwrap_or(-1) as i32,
            t[5].as_i64().unwrap_or(-1) as i32,
        );
        if (w, h, b) != want {
            eprintln!("text {t}: got {:?}", (w, h, b));
            bad += 1;
        }
    }
    assert_eq!(bad, 0, "golden mismatches");
    Ok(())
}
