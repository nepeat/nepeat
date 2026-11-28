//! Checks against the Python goldens in data/tmp/det-goldens (written by ultralytics 8.4.51 /
//! torch 2.15 on this GPU, TF32 off): run with NVIDIA_TF32_OVERRIDE=0 so cuDNN / cuBLAS match.

use crate::model::{Yolo, to_host};
use anyhow::{Context, Result, bail};
use common::HostTensor;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tch::{Device, Kind, Tensor};

pub fn dir() -> PathBuf {
    common::data_dir().join("tmp/det-goldens")
}

/// Every tensor of a safetensors file as f32 (u8 / integer / bool tensors converted).
pub fn load(p: &Path) -> Result<BTreeMap<String, HostTensor>> {
    use safetensors::Dtype as D;
    let buf = std::fs::read(p).with_context(|| format!("reading {}", p.display()))?;
    let st =
        safetensors::SafeTensors::deserialize(&buf).with_context(|| p.display().to_string())?;
    let mut out = BTreeMap::new();
    for (k, v) in st.tensors() {
        let b = v.data();
        let data: Vec<f32> = match v.dtype() {
            D::F32 => b
                .as_chunks::<4>()
                .0
                .iter()
                .map(|c| f32::from_le_bytes(*c))
                .collect(),
            D::F64 => b
                .as_chunks::<8>()
                .0
                .iter()
                .map(|c| f64::from_le_bytes(*c) as f32)
                .collect(),
            D::I64 => b
                .as_chunks::<8>()
                .0
                .iter()
                .map(|c| i64::from_le_bytes(*c) as f32)
                .collect(),
            D::I32 => b
                .as_chunks::<4>()
                .0
                .iter()
                .map(|c| i32::from_le_bytes(*c) as f32)
                .collect(),
            D::U8 | D::BOOL => b.iter().map(|&x| x as f32).collect(),
            d => bail!("{}: {k}: dtype {d:?}", p.display()),
        };
        out.insert(
            k.to_string(),
            HostTensor {
                shape: v.shape().to_vec(),
                data,
            },
        );
    }
    Ok(out)
}

pub fn get<'a>(m: &'a BTreeMap<String, HostTensor>, k: &str) -> Result<&'a HostTensor> {
    m.get(k).with_context(|| format!("golden has no {k}"))
}

/// max |got - want|, max |want|, the number of elements off by more than 1e-5 relative, and
/// the shape check.
pub fn cmp(got: &Tensor, want: &HostTensor) -> Result<Value> {
    let g = to_host(got)?;
    if g.shape != want.shape {
        bail!("shape {:?} vs golden {:?}", g.shape, want.shape);
    }
    let (mut d, mut r, mut n) = (0f64, 0f64, 0usize);
    for (a, b) in g.data.iter().zip(&want.data) {
        let e = (a - b).abs() as f64;
        d = d.max(e);
        r = r.max(b.abs() as f64);
        n += usize::from(e > 1e-5 * (b.abs() as f64).max(1.0));
    }
    Ok(json!({"max_abs": d, "max_ref": r, "n_off": n, "n": g.data.len()}))
}

fn tensor(t: &HostTensor, dev: Device) -> Result<Tensor> {
    crate::model::host_to(t, dev)
}

/// forward/: eval and train-mode outputs, layer maps of image 0, BatchNorm buffers after one
/// train-mode forward, for det_v2.pt and the COCO yolo11m.pt.
pub fn forward(dev: Device) -> Result<Value> {
    let g = dir().join("forward");
    let mut res = Map::new();
    for (name, weights) in [("det_v2", "det_v2.pt"), ("coco_yolo11m", "yolo11m.pt")] {
        let state = crate::load_state(&common::data_dir().join("weights").join(weights))?;
        let mut per = Map::new();
        for batch in ["a384x640", "b640x640"] {
            let inp = load(&g.join(format!("input_{batch}.safetensors")))?;
            let want = load(&g.join(format!("{name}_{batch}.safetensors")))?;
            let x = tensor(get(&inp, "img")?, dev)?;
            let mut r = Map::new();
            {
                let m = Yolo::from_state(&state, dev)?;
                let _ng = tch::no_grad_guard();
                let h = m.forward(&x, false)?;
                r.insert("eval.y".into(), cmp(&m.infer(&h)?, get(&want, "eval.y")?)?);
                r.insert(
                    "eval.boxes".into(),
                    cmp(&h.boxes, get(&want, "eval.boxes")?)?,
                );
                r.insert(
                    "eval.scores".into(),
                    cmp(&h.scores, get(&want, "eval.scores")?)?,
                );
                for (i, f) in h.feats.iter().enumerate() {
                    r.insert(
                        format!("eval.feat{i}"),
                        cmp(f, get(&want, &format!("eval.feat{i}"))?)?,
                    );
                }
                let lp = g.join(format!("{name}_{batch}_layers_img0.safetensors"));
                if lp.is_file() {
                    let lw = load(&lp)?;
                    let (_, taps) = m.forward_taps(&x.f_narrow(0, 0, 1)?, false, true)?;
                    let mut worst = 0f64;
                    let mut lr = Map::new();
                    for (k, t) in taps {
                        let i: usize = k.trim_start_matches("model.").parse()?;
                        let c = cmp(&t, get(&lw, &format!("layer{i:02}"))?)?;
                        worst = worst.max(c["max_abs"].as_f64().unwrap_or(f64::NAN));
                        lr.insert(k, c);
                    }
                    r.insert("layers_img0_worst_max_abs".into(), json!(worst));
                    r.insert("layers_img0".into(), Value::Object(lr));
                }
            }
            {
                let m = Yolo::from_state(&state, dev)?;
                let _ng = tch::no_grad_guard();
                let h = m.forward(&x, true)?;
                r.insert(
                    "train.boxes".into(),
                    cmp(&h.boxes, get(&want, "train.boxes")?)?,
                );
                r.insert(
                    "train.scores".into(),
                    cmp(&h.scores, get(&want, "train.scores")?)?,
                );
                for (i, f) in h.feats.iter().enumerate() {
                    r.insert(
                        format!("train.feat{i}"),
                        cmp(f, get(&want, &format!("train.feat{i}"))?)?,
                    );
                }
                for (k, v) in &want {
                    if let Some(bk) = k.strip_prefix("train.after1.") {
                        let t = m.w.get(bk).with_context(|| format!("model has no {bk}"))?;
                        r.insert(k.clone(), cmp(t, v)?);
                    }
                }
            }
            per.insert(batch.into(), Value::Object(r));
        }
        res.insert(name.into(), Value::Object(per));
    }
    let _ = Kind::Float;
    Ok(Value::Object(res))
}

/// Per-image label rows from a golden batch (batch_idx, cls, normalised xywh).
fn labels_of(w: &BTreeMap<String, HostTensor>, bs: usize) -> Result<Vec<Vec<[f32; 5]>>> {
    let bi = get(w, "batch.batch_idx")?;
    let cls = get(w, "batch.cls")?;
    let bb = get(w, "batch.bboxes")?;
    let mut out = vec![vec![]; bs];
    for (i, &b) in bi.data.iter().enumerate() {
        let r = &bb.data[i * 4..i * 4 + 4];
        out.get_mut(b as usize)
            .context("batch_idx out of range")?
            .push([cls.data[i], r[0], r[1], r[2], r[3]]);
    }
    Ok(out)
}

fn feats_like(bs: i64, h: i64, w: i64, dev: Device) -> Result<Vec<Tensor>> {
    [8, 16, 32]
        .iter()
        .map(|s| Ok(Tensor::f_zeros([bs, 1, h / s, w / s], (Kind::Float, dev))?))
        .collect()
}

fn opt_cmp(
    r: &mut Map<String, Value>,
    k: &str,
    got: Option<&Tensor>,
    w: &BTreeMap<String, HostTensor>,
) -> Result<()> {
    if let (Some(g), Some(want)) = (got, w.get(k)) {
        r.insert(k.into(), cmp(g, want)?);
    }
    Ok(())
}

fn loss_cmp(
    o: &crate::loss::LossOut,
    w: &BTreeMap<String, HostTensor>,
) -> Result<Map<String, Value>> {
    let mut r = Map::new();
    r.insert("loss_items".into(), cmp(&o.items, get(w, "loss_items")?)?);
    r.insert("items".into(), json!(Vec::<f32>::try_from(&o.items)?));
    r.insert(
        "target_scores_sum".into(),
        json!(o.target_scores_sum.f_double_value(&[])?),
    );
    r.insert("fg_count".into(), json!(o.fg_count.f_int64_value(&[])?));
    let i = &o.input;
    for (k, t) in [
        ("in.pd_scores", &i.pd_scores),
        ("in.pd_bboxes", &i.pd_bboxes),
        ("in.anc_points", &i.anc_points),
        ("in.gt_labels", &i.gt_labels),
        ("in.gt_bboxes", &i.gt_bboxes),
        ("in.mask_gt", &i.mask_gt),
    ] {
        opt_cmp(&mut r, k, Some(t), w)?;
    }
    let a = &o.assigned;
    opt_cmp(&mut r, "mid.align_metric", a.align_metric.as_ref(), w)?;
    opt_cmp(&mut r, "mid.overlaps", a.overlaps.as_ref(), w)?;
    opt_cmp(&mut r, "mid.mask_pos", a.mask_pos.as_ref(), w)?;
    opt_cmp(&mut r, "mid.mask_pos_final", a.mask_pos_final.as_ref(), w)?;
    opt_cmp(&mut r, "out.target_labels", Some(&a.target_labels), w)?;
    opt_cmp(&mut r, "out.target_bboxes", Some(&a.target_bboxes), w)?;
    opt_cmp(&mut r, "out.target_scores", Some(&a.target_scores), w)?;
    opt_cmp(&mut r, "out.fg_mask", Some(&a.fg_mask), w)?;
    opt_cmp(&mut r, "out.target_gt_idx", Some(&a.target_gt_idx), w)?;
    Ok(r)
}

/// loss/: the loss and assigner on Python's own predictions (and the gradient wrt them), then
/// the whole step for the full batch: det_v1 train-mode forward, loss, backward, parameter
/// gradients and gradient norms.
pub fn loss(dev: Device) -> Result<Value> {
    let g = dir().join("loss");
    let summary: Value = serde_json::from_slice(&std::fs::read(g.join("summary.json"))?)?;
    let mut res = Map::new();
    for case in ["full", "one_empty", "all_empty"] {
        let w = load(&g.join(format!("{case}.safetensors")))?;
        let img = get(&w, "batch.img")?;
        let (bs, ih, iw) = (img.shape[0], img.shape[2] as i64, img.shape[3] as i64);
        let gt = crate::loss::pad_labels(&labels_of(&w, bs)?)?.f_to_device(dev)?;
        let boxes = tensor(get(&w, "preds.boxes")?, dev)?.set_requires_grad(true);
        let scores = tensor(get(&w, "preds.scores")?, dev)?.set_requires_grad(true);
        let h = crate::model::Head {
            boxes: boxes.shallow_clone(),
            scores: scores.shallow_clone(),
            feats: feats_like(bs as i64, ih, iw, dev)?,
        };
        let o = crate::loss::detection_loss(&h, &gt)?;
        let mut r = loss_cmp(&o, &w)?;
        r.insert(
            "python".into(),
            summary["cases"][case]["loss_items_weighted"].clone(),
        );
        o.total.f_backward()?;
        opt_cmp(&mut r, "grad.preds.boxes", Some(&boxes.f_grad()?), &w)?;
        opt_cmp(&mut r, "grad.preds.scores", Some(&scores.f_grad()?), &w)?;
        res.insert(case.into(), Value::Object(r));
    }
    // the whole step on the full batch
    let w = load(&g.join("full.safetensors"))?;
    let img = get(&w, "batch.img")?;
    let m = Yolo::from_state(
        &crate::load_state(&common::data_dir().join("weights/det_v1.pt"))?,
        dev,
    )?;
    let h = m.forward(&tensor(img, dev)?, true)?;
    let mut r = Map::new();
    r.insert(
        "preds.boxes".into(),
        cmp(&h.boxes, get(&w, "preds.boxes")?)?,
    );
    r.insert(
        "preds.scores".into(),
        cmp(&h.scores, get(&w, "preds.scores")?)?,
    );
    let gt = crate::loss::pad_labels(&labels_of(&w, img.shape[0])?)?.f_to_device(dev)?;
    let o = crate::loss::detection_loss(&h, &gt)?;
    r.insert("loss_items".into(), cmp(&o.items, get(&w, "loss_items")?)?);
    o.total.f_backward()?;
    // the same step under fp16 autocast (a fresh model: train mode moved the BN statistics)
    {
        let ma = Yolo::from_state(
            &crate::load_state(&common::data_dir().join("weights/det_v1.pt"))?,
            dev,
        )?;
        let items = crate::train::forward_backward(&ma, &tensor(img, dev)?, &gt, 65536.0, true)?;
        r.insert("amp_loss_items".into(), json!({"rust": Vec::<f32>::try_from(&items)?, "python": summary["cases"]["full"]["amp_loss_items"],
            "fp32_python": summary["cases"]["full"]["loss_items_weighted"]}));
    }
    let norms: BTreeMap<String, f64> =
        serde_json::from_slice(&std::fs::read(g.join("grad_norms_per_param.json"))?)?;
    let (mut worst_rel, mut worst_name) = (0f64, String::new());
    let mut by_group = [0f64; 3];
    for (k, p) in m.params() {
        let gr = p.f_grad()?;
        let n = gr.f_norm()?.f_double_value(&[])?;
        by_group[crate::model::group(&k)] += n * n;
        if let Some(&want) = norms.get(&k).filter(|&&v| v > 1e-4) {
            let rel = (n - want).abs() / want.max(1e-12);
            if rel > worst_rel {
                worst_rel = rel;
                worst_name = k.clone();
            }
        }
        opt_cmp(&mut r, &format!("grad.{k}"), Some(&gr), &w)?;
    }
    let total = by_group.iter().sum::<f64>().sqrt();
    r.insert(
        "grad_norm_total".into(),
        json!({"rust": total, "python": summary["cases"]["full"]["grad_norm_total_l2"]}),
    );
    r.insert("grad_norm_by_group".into(), json!({"rust": by_group.map(f64::sqrt), "python": summary["cases"]["full"]["grad_norm_by_group"]}));
    r.insert("per_param_norm_worst_rel".into(), json!({"rel": worst_rel, "param": worst_name, "n_params": norms.len(), "note": "params whose gradient norm is > 1e-4"}));
    res.insert("full_model_step".into(), Value::Object(r));
    Ok(Value::Object(res))
}

/// schedule/: every iteration of the 5-epoch det_v2 schedule against the trainer's own record.
pub fn schedule() -> Result<Value> {
    let p = dir().join("schedule/det_v2_epochs5.csv");
    let text = std::fs::read_to_string(&p).with_context(|| format!("reading {}", p.display()))?;
    let mut lines = text.lines();
    let head: Vec<&str> = lines.next().context("empty csv")?.split(',').collect();
    let col = |n: &str| {
        head.iter()
            .position(|h| *h == n)
            .with_context(|| format!("no column {n}"))
    };
    let (ce, ci, cacc, cst, cw, cbn, cb, cm, cmo, cu, cd) = (
        col("epoch")?,
        col("i")?,
        col("accumulate")?,
        col("optimizer_step")?,
        col("lr_weight")?,
        col("lr_bn")?,
        col("lr_bias")?,
        col("momentum")?,
        col("mosaic")?,
        col("ema_updates_after")?,
        col("ema_decay_used")?,
    );
    let mut s = crate::schedule::Schedule::new(73454, 16, 5);
    let (mut rows, mut bad, mut lr_d, mut m_d, mut d_d) = (0usize, 0usize, 0f64, 0f64, 0f64);
    let mut updates = 0u64;
    let mut first_bad = Value::Null;
    for l in lines {
        let f: Vec<&str> = l.split(',').collect();
        let num = |c: usize| -> Result<f64> { Ok(f.get(c).context("short row")?.parse::<f64>()?) };
        let it = s.at(num(ce)? as usize, num(ci)? as usize);
        if it.step {
            updates += 1;
        }
        rows += 1;
        lr_d = lr_d
            .max((it.lr[0] - num(cw)?).abs())
            .max((it.lr[1] - num(cbn)?).abs())
            .max((it.lr[2] - num(cb)?).abs());
        m_d = m_d.max((it.momentum - num(cm)?).abs());
        if it.step {
            d_d = d_d.max((crate::schedule::ema_decay(updates) - num(cd)?).abs());
        }
        let same = it.accumulate == num(cacc)? as usize
            && it.step == (num(cst)? != 0.0)
            && it.mosaic == (num(cmo)? != 0.0)
            && updates == num(cu)? as u64;
        if !same {
            bad += 1;
            if first_bad.is_null() {
                first_bad = json!({"row": l, "rust": format!("{it:?} updates {updates}")});
            }
        }
    }
    Ok(
        json!({"rows": rows, "rows_differing_in_accumulate_step_mosaic_updates": bad, "first_bad": first_bad,
        "max_abs_lr_diff": lr_d, "max_abs_momentum_diff": m_d, "max_abs_ema_decay_diff": d_d}),
    )
}

/// Compare an RGB image with a golden BGR (HWC) or RGB CHW array: (pixels differing, max diff).
fn img_cmp(got: &emmanet_rt::image::Rgb, want: &HostTensor, chw_rgb: bool) -> Result<Value> {
    let (w, h) = (got.width, got.height);
    let shape_ok = if chw_rgb {
        want.shape == [3, h, w]
    } else {
        want.shape == [h, w, 3]
    };
    if !shape_ok {
        bail!("image {w}x{h} vs golden shape {:?}", want.shape);
    }
    let (mut n, mut mx) = (0usize, 0i32);
    let (mut rows, mut cols) = (
        std::collections::BTreeSet::new(),
        std::collections::BTreeSet::new(),
    );
    for y in 0..h {
        for x in 0..w {
            for c in 0..3 {
                let g = got.data[(y * w + x) * 3 + c] as i32;
                let v = if chw_rgb {
                    want.data[(c * h + y) * w + x]
                } else {
                    want.data[(y * w + x) * 3 + (2 - c)]
                } as i32;
                let d = (g - v).abs();
                n += usize::from(d > 0);
                mx = mx.max(d);
                if d > 0 {
                    rows.insert(y);
                    cols.insert(x);
                }
            }
        }
    }
    let few =
        |s: &std::collections::BTreeSet<usize>| s.iter().take(12).copied().collect::<Vec<_>>();
    Ok(
        json!({"values_off": n, "max_diff": mx, "n": w * h * 3, "rows": few(&rows), "cols": few(&cols), "n_rows": rows.len(), "n_cols": cols.len()}),
    )
}

fn boxes_cmp(got: &crate::data::Inst, w: &BTreeMap<String, HostTensor>, k: &str) -> Result<Value> {
    let want_b = get(w, &format!("{k}.boxes_xyxy"))?;
    let want_c = get(w, &format!("{k}.cls"))?;
    if want_c.data.len() != got.cls.len() {
        return Ok(json!({"count": got.cls.len(), "golden_count": want_c.data.len()}));
    }
    let mut d = 0f64;
    for (b, w) in got.b.iter().zip(want_b.data.chunks(4)) {
        for (x, y) in b.iter().zip(w) {
            d = d.max((x - y).abs() as f64);
        }
    }
    let cls_ok = got.cls.iter().zip(&want_c.data).all(|(a, b)| a == b);
    Ok(json!({"count": got.cls.len(), "max_abs": d, "cls_equal": cls_ok}))
}

/// augment/: every recorded sample replayed with its own random draws, compared stage by stage
/// (load_image patches, mosaic, affine, mixup, HSV, flip, the final tensor and labels).
pub fn augment() -> Result<Value> {
    use crate::data::{self, Affine, Inst};
    let g = dir().join("augment");
    let summary: Value = serde_json::from_slice(&std::fs::read(g.join("summary.json"))?)?;
    let man: Value = serde_json::from_slice(&std::fs::read(dir().join("inputs/manifest.json"))?)?;
    // ultralytics sorts its image list: sample / randint indices refer to that order
    let mut files: Vec<PathBuf> = man["aug"]
        .as_array()
        .context("manifest aug")?
        .iter()
        .filter_map(|v| v.as_str().map(PathBuf::from))
        .collect();
    files.sort();
    let mut labels = vec![];
    for f in &files {
        labels.push(match std::fs::read_to_string(data::label_path(f)) {
            Ok(t) => data::parse_labels(&t, 2)?,
            Err(_) => vec![],
        });
    }
    let by_name: BTreeMap<String, usize> = files
        .iter()
        .enumerate()
        .filter_map(|(i, f)| Some((f.file_name()?.to_string_lossy().into_owned(), i)))
        .collect();
    let ds = data::Dataset {
        files: files.clone(),
        labels,
    };
    let t = data::HsvTables::new();
    let hyp = &summary["hyp"];
    let gains = [
        hyp["hsv_h"].as_f64().unwrap_or(0.0),
        hyp["hsv_s"].as_f64().unwrap_or(0.0),
        hyp["hsv_v"].as_f64().unwrap_or(0.0),
    ];
    let mut res = Map::new();
    let samples = summary["samples"].as_object().context("samples")?;
    for (name, s) in samples {
        let w = load(&g.join(format!("{name}.safetensors")))?;
        let draws = s["draws"].as_array().context("draws")?;
        let res_of = |i: &Value| -> Result<&Value> {
            let k = i.as_u64().context("draw index")? as usize;
            // draw indices are global over the run; the sample's own list starts at its first
            let first = s["stages"][0]["draws"][0].as_u64().unwrap_or(0) as usize;
            Ok(&draws.get(k - first).context("draw out of range")?["result"])
        };
        let main = *by_name
            .get(s["file"].as_str().context("file")?)
            .context("sample file not in the inputs")?;
        if main != s["index"].as_u64().context("index")? as usize {
            bail!(
                "{name}: sorted order puts {} at {main}, the golden at {}",
                s["file"],
                s["index"]
            );
        }
        let mut r = Map::new();
        let mut buf = data::Buffer::new(64);
        // pre-transforms in stage order: (index, mosaic, affine); the second belongs to mixup
        let mut pres: Vec<(Option<data::MosaicDraw>, Option<Affine>)> = vec![];
        let mut mix_j = None;
        let mut hsv_r = [0f64; 3];
        let mut flip = false;
        let stages = s["stages"].as_array().context("stages")?;
        let mut mos_k = 0;
        for st in stages {
            let d = st["draws"].as_array().context("stage draws")?;
            match st["stage"].as_str().unwrap_or("") {
                "mosaic" if d.len() == 4 => {
                    let partners: Vec<usize> = s["params"]["mosaic"][mos_k]["partners"]
                        .as_array()
                        .context("partners")?
                        .iter()
                        .filter_map(|p| by_name.get(p.as_str()?).copied())
                        .collect();
                    mos_k += 1;
                    let p: [usize; 3] = partners
                        .try_into()
                        .map_err(|_| anyhow::anyhow!("3 partners"))?;
                    let yc = res_of(&d[2])?.as_f64().context("yc")? as i64;
                    let xc = res_of(&d[3])?.as_f64().context("xc")? as i64;
                    pres.push((Some((p, xc, yc)), None));
                }
                "mosaic" => pres.push((None, None)),
                "affine" => {
                    let v = |k: usize| -> Result<f64> {
                        res_of(&d[k])?.as_f64().context("affine draw")
                    };
                    let a = Affine {
                        angle: v(2)?,
                        scale: v(3)?,
                        tx: v(6)?,
                        ty: v(7)?,
                    };
                    if let Some(last) = pres.last_mut() {
                        last.1 = Some(a);
                    }
                }
                "mixup" if d.len() > 1 => {
                    mix_j = Some(res_of(&d[1])?.as_u64().context("randint")? as usize)
                }
                "hsv" => {
                    let a = res_of(&d[0])?.as_array().context("hsv draw")?;
                    for k in 0..3 {
                        hsv_r[k] = a[k].as_f64().unwrap_or(0.0) * gains[k];
                    }
                }
                "fliplr" => {
                    flip = res_of(&d[0])?.as_f64().context("flip")?
                        < hyp["fliplr"].as_f64().unwrap_or(0.5)
                }
                _ => {}
            }
        }
        // replay, comparing every stage the golden recorded
        let key = |stage: &str, nth: usize| -> Option<String> {
            stages
                .iter()
                .enumerate()
                .filter(|(_, st)| st["stage"] == stage)
                .nth(nth)
                .map(|(i, _)| format!("{i:02}_{stage}"))
        };
        let mut outs: Vec<(emmanet_rt::image::Rgb, Inst)> = vec![];
        for (k, (m, a)) in pres.iter().enumerate() {
            let i = if k == 0 {
                main
            } else {
                mix_j.context("second pre-transform without mixup")?
            };
            let im = buf.get(&ds, i)?;
            let (img, inst) = match m {
                Some((p, xc, yc)) => {
                    let ims = [
                        buf.get(&ds, p[0])?,
                        buf.get(&ds, p[1])?,
                        buf.get(&ds, p[2])?,
                    ];
                    for (pi, pim) in [&im, &ims[0], &ims[1], &ims[2]].iter().enumerate() {
                        if let Some(pw) = w.get(&format!("mosaic{k}.patch{pi}.img")) {
                            r.insert(format!("mosaic{k}.patch{pi}"), img_cmp(pim, pw, false)?);
                        }
                    }
                    data::mosaic(
                        [
                            (&im, &ds.labels[i]),
                            (&ims[0], &ds.labels[p[0]]),
                            (&ims[1], &ds.labels[p[1]]),
                            (&ims[2], &ds.labels[p[2]]),
                        ],
                        *xc,
                        *yc,
                    )
                }
                None => {
                    if let Some(kk) = key("mosaic", k) {
                        r.insert(
                            format!("{kk}.img (load_image)"),
                            img_cmp(&im, get(&w, &format!("{kk}.img"))?, false)?,
                        );
                    }
                    data::letterbox(&im, &ds.labels[i])
                }
            };
            if m.is_some()
                && let Some(kk) = key("mosaic", k)
            {
                r.insert(
                    format!("{kk}.img"),
                    img_cmp(&img, get(&w, &format!("{kk}.img"))?, false)?,
                );
                r.insert(format!("{kk}.boxes"), boxes_cmp(&inst, &w, &kk)?);
            }
            let a = a.context("affine draws")?;
            let mm = data::affine_matrix(img.width, img.height, data::IMGSZ, &a);
            let want_m = &s["params"]["affine"][k]["M"];
            let mut md = 0f64;
            for (ri, row) in mm.iter().enumerate() {
                for (ci, v) in row.iter().enumerate() {
                    md = md.max((*v as f64 - want_m[ri][ci].as_f64().unwrap_or(f64::NAN)).abs());
                }
            }
            let out = data::warp_affine(&img, &mm, data::IMGSZ);
            let ob = data::affine_boxes(&inst, &mm, a.scale, data::IMGSZ);
            if let Some(kk) = key("affine", k) {
                r.insert(format!("{kk}.M_max_abs"), json!(md));
                r.insert(
                    format!("{kk}.img"),
                    img_cmp(&out, get(&w, &format!("{kk}.img"))?, false)?,
                );
                r.insert(format!("{kk}.boxes"), boxes_cmp(&ob, &w, &kk)?);
            }
            outs.push((out, ob));
        }
        let mut it = outs.into_iter();
        let (mut img, mut inst) = it.next().context("no pre-transform")?;
        if let Some((b, bi)) = it.next() {
            let rr = s["params"]["mixup_r"].as_f64().context("mixup_r")?;
            data::mixup(&mut img, &mut inst, &b, &bi, rr);
            if let Some(kk) = key("mixup", 0) {
                r.insert(
                    format!("{kk}.img"),
                    img_cmp(&img, get(&w, &format!("{kk}.img"))?, false)?,
                );
                r.insert(format!("{kk}.boxes"), boxes_cmp(&inst, &w, &kk)?);
            }
        }
        data::hsv(&mut img, hsv_r, &t);
        if let Some(kk) = key("hsv", 0) {
            r.insert(
                format!("{kk}.img"),
                img_cmp(&img, get(&w, &format!("{kk}.img"))?, false)?,
            );
        }
        let mut rows = inst.xywh(img.width, flip);
        if flip {
            data::fliplr(&mut img);
        }
        if let Some(kk) = key("fliplr", 0) {
            r.insert(
                format!("{kk}.img"),
                img_cmp(&img, get(&w, &format!("{kk}.img"))?, false)?,
            );
        }
        data::normalise(&mut rows, img.width, img.height);
        r.insert(
            "final.img".into(),
            img_cmp(&img, get(&w, "final.img")?, true)?,
        );
        let fb = get(&w, "final.bboxes_xywhn")?;
        let fc = get(&w, "final.cls")?;
        let mut d = 0f64;
        let same_n = fc.data.len() == rows.len();
        if same_n {
            for (i, row) in rows.iter().enumerate() {
                for j in 0..4 {
                    d = d.max((row[j + 1] - fb.data[i * 4 + j]).abs() as f64);
                }
            }
        }
        r.insert("final.boxes".into(), json!({"count": rows.len(), "golden_count": fc.data.len(), "max_abs": if same_n { json!(d) } else { Value::Null },
            "cls_equal": same_n && rows.iter().zip(&fc.data).all(|(a, b)| a[0] == *b)}));
        r.insert("flip".into(), json!(flip));
        res.insert(name.clone(), Value::Object(r));
    }
    Ok(Value::Object(res))
}

/// Exhaustive check of the 8-bit HSV conversions against tables dumped by cv2.cvtColor
/// (bgr2hsv.u8: every BGR triple, B major; hsv2bgr.u8: every HSV byte triple, H major).
pub fn hsv_tables(d: &Path) -> Result<Value> {
    let t = crate::data::HsvTables::new();
    let fwd = std::fs::read(d.join("bgr2hsv.u8"))?;
    let back = std::fs::read(d.join("hsv2bgr.u8"))?;
    let (mut nf, mut nb) = (0usize, 0usize);
    let (mut ef, mut eb) = (vec![], vec![]);
    for i in 0..256 * 256 * 256 {
        let (b, g, r) = ((i >> 16) as i32, ((i >> 8) & 255) as i32, (i & 255) as i32);
        let (h, s, v) = crate::data::rgb2hsv(r, g, b, &t.sdiv, &t.hdiv);
        if [h, s, v] != fwd[i * 3..i * 3 + 3] {
            nf += 1;
            if ef.len() < 5 {
                ef.push(
                    json!({"bgr": [b, g, r], "rust": [h, s, v], "cv2": &fwd[i * 3..i * 3 + 3]}),
                );
            }
        }
        let (hh, ss, vv) = ((i >> 16) as u8, ((i >> 8) & 255) as u8, (i & 255) as u8);
        let rgb = crate::data::hsv2rgb(hh, ss, vv);
        let want = [back[i * 3 + 2], back[i * 3 + 1], back[i * 3]];
        if rgb != want {
            nb += 1;
            if eb.len() < 8 {
                eb.push(json!({"hsv": [hh, ss, vv], "rust_rgb": rgb, "cv2_rgb": want}));
            }
        }
    }
    Ok(
        json!({"bgr2hsv_mismatches": nf, "hsv2bgr_mismatches": nb, "fwd_examples": ef, "back_examples": eb}),
    )
}

/// optim/: four optimizer steps from det_v1 in fp32 (steps 1-3 = det_v2's first three
/// iterations, step 4 = an epoch-2 step over 4 accumulated batches): losses, gradient norms,
/// parameter deltas, EMA (from 0 and from 5000 updates) and BatchNorm statistics.
pub fn optim(dev: Device) -> Result<Value> {
    use crate::train;
    let g = dir().join("optim");
    let summary: Value = serde_json::from_slice(&std::fs::read(g.join("summary.json"))?)?;
    let w = load(&g.join("steps.safetensors"))?;
    let m = Yolo::from_state(
        &crate::load_state(&common::data_dir().join("weights/det_v1.pt"))?,
        dev,
    )?;
    let params = m.params();
    let mut opt = train::optimizer(&m, 16)?;
    let mut ema = train::Ema::new(&m)?;
    let mut late = train::Ema::new(&m)?;
    late.updates = 5000;
    let mut sc = train::Scaler::new(false);
    let named: Vec<String> = w
        .keys()
        .filter_map(|k| k.strip_prefix("init.").map(str::to_owned))
        .collect();
    let mut res = Map::new();
    let mut init = Map::new();
    for k in &named {
        init.insert(
            k.clone(),
            cmp(
                m.w.get(k).context("named param")?,
                get(&w, &format!("init.{k}"))?,
            )?,
        );
    }
    res.insert("init".into(), Value::Object(init));
    let mut batches = vec![];
    for b in 0..2 {
        let img = get(&w, &format!("batch{b}.img"))?;
        let mut lw = BTreeMap::new();
        for k in ["batch_idx", "cls", "bboxes"] {
            lw.insert(
                format!("batch.{k}"),
                get(&w, &format!("batch{b}.{k}"))?.clone(),
            );
        }
        let gt = crate::loss::pad_labels(&labels_of(&lw, img.shape[0])?)?.f_to_device(dev)?;
        batches.push((tensor(img, dev)?, gt));
    }
    for (si, st) in summary["steps"]
        .as_array()
        .context("steps")?
        .iter()
        .enumerate()
    {
        let k = si + 1;
        let groups = ["weight", "bn", "bias"];
        let it = crate::schedule::Iter {
            epoch: 0,
            i: 0,
            ni: st["ni"].as_u64().unwrap_or(0) as usize,
            accumulate: st["accumulate"].as_u64().unwrap_or(1) as usize,
            step: true,
            lr: groups.map(|gname| st["lr"][gname].as_f64().unwrap_or(f64::NAN)),
            momentum: st["momentum"]["weight"].as_f64().unwrap_or(f64::NAN),
            mosaic: true,
        };
        train::set_groups(&mut opt, &it);
        let before: BTreeMap<String, Tensor> = named
            .iter()
            .map(|n| {
                Ok((
                    n.clone(),
                    m.w.get(n)
                        .context("param")?
                        .f_detach()?
                        .f_zeros_like()?
                        .f_add(&m.w[n])?,
                ))
            })
            .collect::<Result<_>>()?;
        let mut r = Map::new();
        let mut losses = vec![];
        for b in st["batches"].as_array().context("batches")? {
            let (x, gt) = &batches[b.as_u64().context("batch")? as usize];
            let items = train::forward_backward(&m, x, gt, 1.0, false)?;
            losses.push(Vec::<f32>::try_from(&items)?);
        }
        r.insert(
            "loss_items".into(),
            json!({"rust": losses, "python": st["loss_items_per_batch"]}),
        );
        let (norm, d) = train::optimizer_step(&m, &mut opt, &params, &mut sc, &mut ema, false)?;
        let dl = late.update(&m)?;
        r.insert(
            "grad_norm_preclip".into(),
            json!({"rust": norm, "python": st["grad_norm_total_preclip"]}),
        );
        r.insert(
            "ema_decay".into(),
            json!({"rust": [d, dl], "python": [st["ema_decay"], st["ema_late_decay"]]}),
        );
        let (mut wd, mut wp, mut we, mut wl) = (0f64, 0f64, 0f64, 0f64);
        let mut per = Map::new();
        for n in &named {
            let p = &m.w[n];
            let delta = p.f_sub(&before[n])?;
            let cd = cmp(&delta, get(&w, &format!("step{k}.delta.{n}"))?)?;
            let cp = cmp(p, get(&w, &format!("step{k}.param.{n}"))?)?;
            let ce = cmp(&ema.t[n], get(&w, &format!("step{k}.ema.{n}"))?)?;
            let cl = cmp(&late.t[n], get(&w, &format!("step{k}.ema_late.{n}"))?)?;
            let rel = cd["max_abs"].as_f64().unwrap_or(f64::NAN)
                / cd["max_ref"].as_f64().unwrap_or(f64::NAN).max(1e-30);
            wd = wd.max(rel);
            wp = wp.max(cp["max_abs"].as_f64().unwrap_or(f64::NAN));
            we = we.max(ce["max_abs"].as_f64().unwrap_or(f64::NAN));
            wl = wl.max(cl["max_abs"].as_f64().unwrap_or(f64::NAN));
            per.insert(n.clone(), json!({"delta": cd}));
        }
        for (key, v) in &w {
            if let Some(bn) = key.strip_prefix(&format!("step{k}.model.")) {
                r.insert(format!("bn.model.{bn}"), cmp(&m.w[bn], v)?);
            } else if let Some(bn) = key.strip_prefix(&format!("step{k}.ema."))
                && bn.contains("running_")
            {
                r.insert(format!("bn.ema.{bn}"), cmp(&ema.t[bn], v)?);
            }
        }
        r.insert(
            "worst".into(),
            json!({"delta_rel": wd, "param_abs": wp, "ema_abs": we, "ema_late_abs": wl}),
        );
        r.insert("deltas".into(), Value::Object(per));
        res.insert(format!("step{k}"), Value::Object(r));
    }
    Ok(Value::Object(res))
}
