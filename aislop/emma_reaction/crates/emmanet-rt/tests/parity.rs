//! Parity against the Python pipeline's fixtures (aislop/emmanet/data/onnx/fixtures).
//!
//! Skipped (with a message) when the ONNX directory is absent. EMMANET_ONNX_DIR overrides the
//! default ../../../emmanet/data/onnx; EMMANET_RT_CPU=1 runs on the CPU; EMMANET_RT_DET=fp32
//! uses det_v2.onnx instead of the FP16 detector; EMMANET_RT_SAM=fp16 the FP16 SAM encoder;
//! EMMANET_RT_ID=fp16 the FP16 identity graph;
//! EMMANET_RT_TRT_CACHE=DIR runs the SAM encoder on TensorRT (engines cached in DIR). The measured
//! distributions are printed (cargo test -- --nocapture) and written to
//! $CARGO_TARGET_TMPDIR/parity.json.
#![forbid(unsafe_code)]

use anyhow::{Context, Result};
use emmanet_rt::{
    Choice, Models,
    detect::Det,
    engine::{Device, Options},
    pngio,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn onnx_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("EMMANET_ONNX_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../emmanet/data/onnx")
        });
    (dir.join("spec.json").is_file() && dir.join("fixtures/index.json").is_file()).then_some(dir)
}

fn iou(a: &[f64], b: &[f64]) -> f64 {
    let w = a[2].min(b[2]) - a[0].max(b[0]);
    let h = a[3].min(b[3]) - a[1].max(b[1]);
    let i = w.max(0.0) * h.max(0.0);
    let u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
    if u > 0.0 { i / u } else { 0.0 }
}

fn mask_iou(a: &[bool], b: &[u8]) -> f64 {
    let (mut i, mut u) = (0usize, 0usize);
    for (&x, &y) in a.iter().zip(b) {
        let y = y > 127;
        i += (x && y) as usize;
        u += (x || y) as usize;
    }
    if u == 0 { 1.0 } else { i as f64 / u as f64 }
}

#[derive(Default)]
struct Dist(Vec<f64>);

impl Dist {
    fn push(&mut self, v: f64) {
        self.0.push(v)
    }
    fn json(&self) -> Value {
        let mut s = self.0.clone();
        s.sort_by(f64::total_cmp);
        let q = |p: f64| {
            s.get(((s.len() as f64 - 1.0) * p).round() as usize)
                .copied()
        };
        json!({"n": s.len(), "min": q(0.0), "p05": q(0.05), "p50": q(0.5), "p95": q(0.95), "max": q(1.0)})
    }
    fn worst_below(&self, t: f64) -> usize {
        self.0.iter().filter(|&&v| v < t).count()
    }
    fn worst_above(&self, t: f64) -> usize {
        self.0.iter().filter(|&&v| v > t).count()
    }
}

struct Pair<'a> {
    wi: usize,
    want: &'a Value,
    got: &'a Det,
    idx: usize,
}

/// greedy best-IoU matching of python boxes to ours
fn pair<'a>(want: &'a [Value], got: &'a [Det]) -> (Vec<Pair<'a>>, usize) {
    let mut used = vec![false; got.len()];
    let mut out = vec![];
    let mut missing = 0;
    for (wi, w) in want.iter().enumerate() {
        let wb: Vec<f64> = w["xyxy"]
            .as_array()
            .map(|a| a.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        let best = got
            .iter()
            .enumerate()
            .filter(|(i, _)| !used[*i])
            .map(|(i, g)| (i, iou(&wb, &g.xyxy)))
            .max_by(|a, b| a.1.total_cmp(&b.1));
        match best {
            Some((i, v)) if v > 0.3 => {
                used[i] = true;
                out.push(Pair {
                    wi,
                    want: w,
                    got: &got[i],
                    idx: i,
                });
            }
            _ => missing += 1,
        }
    }
    (out, missing)
}

#[test]
fn parity() -> Result<()> {
    let Some(dir) = onnx_dir() else {
        eprintln!("SKIP parity: no spec.json + fixtures/index.json (set EMMANET_ONNX_DIR)");
        return Ok(());
    };
    let device = if std::env::var_os("EMMANET_RT_CPU").is_some() {
        Device::Cpu
    } else {
        Device::Cuda(0)
    };
    let choice = Choice {
        sam: true,
        det_fp16: std::env::var("EMMANET_RT_DET").map_or(true, |v| v != "fp32"),
        sam_fp16: std::env::var("EMMANET_RT_SAM").is_ok_and(|v| v == "fp16"),
        id_fp16: std::env::var("EMMANET_RT_ID").is_ok_and(|v| v == "fp16"),
        trt_cache: std::env::var_os("EMMANET_RT_TRT_CACHE")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
    };
    let mut m = Models::load_choice(
        &dir,
        None,
        &Options {
            device,
            ..Options::default()
        },
        &choice,
    )?;
    let fx = dir.join("fixtures");
    let index: Value = serde_json::from_str(&std::fs::read_to_string(fx.join("index.json"))?)?;
    let names = m.spec.classes.clone();

    // ---------------------------------------------------------------- still frames
    let (mut box_iou, mut dconf, mut dscore, mut miou) = (
        Dist::default(),
        Dist::default(),
        Dist::default(),
        Dist::default(),
    );
    let (
        mut n_frames,
        mut extra,
        mut missing,
        mut class_bad,
        mut label_bad,
        mut mask_skipped,
        mut mask_presence_bad,
    ) = (0, 0, 0, 0, 0, 0, 0);
    let mut per_frame = vec![];
    for f in index["frames"].as_array().context("index.frames")? {
        let d = fx.join(f["dir"].as_str().context("frame dir")?);
        let fj: Value = serde_json::from_str(&std::fs::read_to_string(d.join("frame.json"))?)?;
        let frame = pngio::read_rgb(&d.join("input.png"))?;
        let dets = m.predict(&frame)?;
        let want = fj["detections"].as_array().cloned().unwrap_or_default();
        let (pairs, miss) = pair(&want, &dets);
        n_frames += 1;
        missing += miss;
        extra += dets.len() - pairs.len();
        let masks = if dets.iter().any(|d| d.emma_score.is_some()) {
            m.masks(&frame, &dets)?
        } else {
            vec![]
        };
        let dropped_py = fj["sam_dropped"].as_array().is_some_and(|a| !a.is_empty());
        let mut worst = 1.0f64;
        for (k, p) in pairs.iter().enumerate() {
            let wb: Vec<f64> = p.want["xyxy"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_f64).collect())
                .unwrap_or_default();
            let v = iou(&wb, &p.got.xyxy);
            worst = worst.min(v);
            box_iou.push(v);
            class_bad += (p.want["det_class"].as_str()
                != names.get(p.got.class).map(String::as_str)) as usize;
            dconf.push((p.want["det_conf"].as_f64().unwrap_or(f64::NAN) - p.got.conf).abs());
            if let (Some(a), Some(b)) = (p.want["emma_score"].as_f64(), p.got.emma_score) {
                dscore.push((a - b).abs());
            }
            label_bad += (p.want["label"].as_str() != Some(p.got.label.as_str())) as usize;
            // python dets[] carry the mask file of the same index as detections[]
            let mfile = fj["dets"][k]["mask"].as_str();
            let ours = masks.get(p.idx).and_then(|x| x.as_ref());
            match (mfile, ours) {
                _ if dropped_py => mask_skipped += 1,
                (Some(mf), Some(ours)) => {
                    let (w, h, px) = pngio::read_gray(&d.join(mf))?;
                    if (w, h) == (frame.width, frame.height) {
                        miou.push(mask_iou(ours, &px));
                    }
                }
                (None, None) => {}
                _ => mask_presence_bad += 1,
            }
        }
        per_frame.push(json!({"dir": f["dir"], "python": want.len(), "rust": dets.len(), "worst_box_iou": worst}));
    }

    // ---------------------------------------------------------------- clip
    let clip = &index["clip"];
    let clip_dir = fx.join("clip");
    let py: Vec<Value> = std::fs::read_to_string(clip_dir.join("detections.jsonl"))?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()?;
    let pyf: Vec<Value> = std::fs::read_to_string(clip_dir.join("frames.jsonl"))?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()?;
    let out = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("parity_clip.mp4");
    let mut ours: Vec<Vec<Det>> = vec![];
    let src = clip_dir.join(
        clip["clip"]
            .as_str()
            .map(|s| s.trim_start_matches("clip/"))
            .unwrap_or("clip.mp4"),
    );
    // every mask of the clip against masks/<frame>_<i>.png; outliers listed with their box IoU
    let mut c_miou = Dist::default();
    let mut outliers: Vec<Value> = vec![];
    let mut cb_err: Vec<String> = vec![];
    let timings = m.annotate(&src, &out, true, |k, ds, masks| {
        ours.push(ds.to_vec());
        let (Some(w), Some(fr), Some(masks)) = (py.get(k), pyf.get(k), masks) else { return };
        let want = w["detections"].as_array().cloned().unwrap_or_default();
        let (pairs, _) = pair(&want, ds);
        for p in pairs {
            let wb: Vec<f64> = p.want["xyxy"].as_array().map(|a| a.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
            let biou = iou(&wb, &p.got.xyxy);
            let dscore = match (p.want["emma_score"].as_f64(), p.got.emma_score) {
                (Some(a), Some(b)) => (a - b).abs(),
                _ => 0.0,
            };
            let mut miou_v = None;
            if let (Some(mf), Some(Some(ours))) = (fr["dets"][p.wi]["mask"].as_str(), masks.get(p.idx)) {
                match pngio::read_gray(&clip_dir.join(mf)) {
                    Ok((_, _, px)) => {
                        let v = mask_iou(ours, &px);
                        c_miou.push(v);
                        miou_v = Some(v);
                    }
                    Err(e) => cb_err.push(format!("{e:#}")),
                }
            } else if fr["dets"][p.wi]["mask"].is_string() != masks.get(p.idx).is_some_and(Option::is_some) {
                outliers.push(json!({"frame": k, "box_iou": biou, "mask": "present on one side only"}));
            }
            if dscore > 0.02 || miou_v.is_some_and(|v| v < 0.95) {
                outliers.push(json!({"frame": k, "box_iou": biou, "emma_python": p.want["emma_score"], "emma_rust": p.got.emma_score, "mask_iou": miou_v}));
            }
        }
    })?;
    if let Some(e) = cb_err.first() {
        anyhow::bail!("reading clip masks: {e}");
    }
    let (mut c_iou, mut c_dsm, mut c_dscore) = (Dist::default(), Dist::default(), Dist::default());
    let (mut track_bad, mut sm_exact, mut sm_n, mut c_label_bad, mut c_missing, mut c_extra) =
        (0, 0, 0, 0, 0, 0);
    for (i, w) in py.iter().enumerate() {
        let Some(got) = ours.get(i) else {
            c_missing += w["detections"].as_array().map_or(0, Vec::len);
            continue;
        };
        let want = w["detections"].as_array().cloned().unwrap_or_default();
        let (pairs, miss) = pair(&want, got);
        c_missing += miss;
        c_extra += got.len() - pairs.len();
        for p in pairs {
            let wb: Vec<f64> = p.want["xyxy"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_f64).collect())
                .unwrap_or_default();
            c_iou.push(iou(&wb, &p.got.xyxy));
            track_bad += (p.want["track_id"].as_u64() != p.got.track_id) as usize;
            c_label_bad += (p.want["label"].as_str() != Some(p.got.label.as_str())) as usize;
            if let (Some(a), Some(b)) = (p.want["emma_score"].as_f64(), p.got.emma_score) {
                c_dscore.push((a - b).abs());
            }
            if let (Some(a), Some(b)) = (
                p.want["emma_score_smoothed"].as_f64(),
                p.got.emma_score_smoothed,
            ) {
                c_dsm.push((a - b).abs());
                sm_n += 1;
                sm_exact += (a == b) as usize;
            }
        }
    }
    // A shorter duration can arrive while the first batch is already on the GPU.
    // Buffered frames from the old window must never reach the drawing callback.
    let shortened = std::sync::atomic::AtomicBool::new(false);
    let mut seen = vec![];
    let trimmed = m.annotate_window(
        &src,
        &out.with_file_name("parity_shortened.mp4"),
        false,
        0.0,
        &|| {
            if shortened.load(std::sync::atomic::Ordering::Relaxed) {
                0.0
            } else {
                f64::INFINITY
            }
        },
        |k, _, _| {
            seen.push(k);
            shortened.store(true, std::sync::atomic::Ordering::Relaxed);
        },
    )?;
    assert_eq!(seen, [0]);
    assert_eq!(trimmed.frames, 1);

    let report = json!({
        "device": m.device().to_string(),
        "detector": m.det.path.display().to_string(),
        "identity": m.id.path.display().to_string(),
        "sam_encoder": m.sam.as_ref().map(|s| s.encoder.path.display().to_string()),
        "sam_encoder_placement": m.sam.as_ref().map(|s| s.encoder.summary()),
        "spec": m.spec.version,
        "frames": {
            "n": n_frames, "python_boxes_missing": missing, "rust_extra_boxes": extra,
            "class_mismatch": class_bad, "label_mismatch": label_bad,
            "box_iou": box_iou.json(), "conf_abs_diff": dconf.json(), "emma_abs_diff": dscore.json(),
            "mask_iou": miou.json(), "mask_skipped_python_dropped": mask_skipped, "mask_presence_mismatch": mask_presence_bad,
            "per_frame": per_frame,
        },
        "clip": {
            "frames_python": py.len(), "frames_rust": ours.len(), "missing": c_missing, "extra": c_extra,
            "box_iou": c_iou.json(), "emma_abs_diff": c_dscore.json(), "smoothed_abs_diff": c_dsm.json(),
            "smoothed_exact": format!("{sm_exact}/{sm_n}"), "track_id_mismatch": track_bad, "label_mismatch": c_label_bad,
            "mask_iou": c_miou.json(), "outliers": outliers, "timings": timings.to_string(),
        },
    });
    let text = serde_json::to_string_pretty(&report)?;
    eprintln!("{text}");
    std::fs::write(
        PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("parity.json"),
        &text,
    )?;

    let mut fails = vec![];
    let mut check = |ok: bool, what: String| {
        if !ok {
            fails.push(what)
        }
    };
    check(
        missing == 0 && extra == 0,
        format!("frames: {missing} python boxes unmatched, {extra} extra rust boxes"),
    );
    check(
        box_iou.worst_below(0.95) == 0,
        format!(
            "frames: {} boxes with IoU < 0.95",
            box_iou.worst_below(0.95)
        ),
    );
    check(
        class_bad == 0,
        format!("frames: {class_bad} class mismatches"),
    );
    check(
        dconf.worst_above(0.02) == 0,
        format!("frames: {} conf diffs > 0.02", dconf.worst_above(0.02)),
    );
    check(
        dscore.worst_above(0.02) == 0,
        format!("frames: {} emma diffs > 0.02", dscore.worst_above(0.02)),
    );
    check(
        label_bad == 0,
        format!("frames: {label_bad} label mismatches"),
    );
    check(
        miou.worst_below(0.95) == 0,
        format!("frames: {} masks with IoU < 0.95", miou.worst_below(0.95)),
    );
    check(
        mask_presence_bad == 0,
        format!("frames: {mask_presence_bad} masks present on one side only"),
    );
    check(
        ours.len() == py.len(),
        format!("clip: {} rust frames vs {} python", ours.len(), py.len()),
    );
    check(
        c_missing == 0 && c_extra == 0,
        format!("clip: {c_missing} unmatched, {c_extra} extra"),
    );
    check(
        track_bad == 0,
        format!("clip: {track_bad} track id mismatches"),
    );
    check(
        c_dsm.worst_above(0.02) == 0,
        format!("clip: {} smoothed diffs > 0.02", c_dsm.worst_above(0.02)),
    );
    check(
        c_label_bad == 0,
        format!("clip: {c_label_bad} label mismatches"),
    );
    // Known and accepted (coordinator, from the exporter's own check): on clip frame 59 a
    // ~2.6 px box difference makes SAM pick a different mask; on frame 63 (FP32 detector) a
    // box difference moves the emma score 0.918 -> 0.844 (both emma). Any other outlier fails.
    const KNOWN: &[u64] = &[59, 63];
    let unknown: Vec<&Value> = outliers
        .iter()
        .filter(|o| !o["frame"].as_u64().is_some_and(|f| KNOWN.contains(&f)))
        .collect();
    check(
        unknown.is_empty(),
        format!("clip: outliers outside the known frames {KNOWN:?}: {unknown:?}"),
    );
    assert!(
        fails.is_empty(),
        "parity failures:\n  {}",
        fails.join("\n  ")
    );
    Ok(())
}
