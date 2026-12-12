//! Detector evaluation: eval_det.py's matching (ultralytics-style), COCO 101-point AP,
//! P/R at the operating confidence, Emma buckets, backgrounds, confusion, the sweep, the report.

use crate::{
    data::{self, Row, get_str, read_gt, truthy},
    np,
    pyfmt::{dict_repr, repr},
};
use anyhow::{Context, Result, bail};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, io::Write, path::Path};

pub const DET_NAMES: [&str; 2] = ["animal", "cat"];
/// eval_det.EMMA_BUCKETS: stratum -> bucket name
pub const EMMA_STRATA: [(&str, &str); 5] = [
    ("emma_pet/adult", "photo_adult"),
    ("emma_pet/kitten", "photo_kitten"),
    ("protect/tapo", "tapo"),
    ("protect/indoor_day", "indoor_day"),
    ("protect/indoor_ir", "indoor_ir"),
];
/// GT short side in model-input pixels
const SIZE_BINS: [(f64, f64); 5] = [
    (0.0, 24.0),
    (24.0, 32.0),
    (32.0, 48.0),
    (48.0, 96.0),
    (96.0, 1e9),
];

fn iouv() -> Vec<f64> {
    np::linspace(0.5, 0.95, 10)
}

/// eval_det.load_meta: manifest fields per build_dataset uid.
#[derive(Clone, Debug, Default)]
pub struct DetMeta {
    pub path: String,
    pub source: String,
    pub label: String,
    pub stratum: Option<String>,
    pub hardneg: Option<String>,
}

pub fn load_meta(root: &Path, ds: &Path) -> Result<HashMap<String, DetMeta>> {
    let mut meta = HashMap::new();
    for sp in ["train", "val", "test", "test_v2_extra"] {
        let mf = ds.join("manifests").join(format!("{sp}.jsonl"));
        if !mf.exists() {
            continue;
        }
        for r in data::read_manifest(&mf)? {
            let m = &r.meta;
            let s = |k: &str| get_str(m, k).map(str::to_owned);
            let hardneg = truthy(m.get("hardneg")).then(|| data::py_str(m.get("hardneg"), ""));
            meta.insert(
                data::uid(root, &r.path),
                DetMeta {
                    path: r.path.clone(),
                    source: r.source.clone(),
                    label: r.label.clone(),
                    stratum: s("stratum"),
                    hardneg,
                },
            );
        }
    }
    Ok(meta)
}

/// One prediction of preds_*.jsonl: [x1, y1, x2, y2, name, conf, orig].
#[derive(Clone, Debug, PartialEq)]
pub struct Pred {
    pub xyxy: [f64; 4],
    pub name: String,
    pub conf: f64,
    pub orig: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PredImage {
    pub img: String,
    pub w: usize,
    pub h: usize,
    pub dets: Vec<Pred>,
}

fn parse_pred_image(r: &Row) -> Result<PredImage> {
    let img = get_str(r, "img").context("no img")?.to_owned();
    let w = r.get("w").and_then(Value::as_u64).context("no w")? as usize;
    let h = r.get("h").and_then(Value::as_u64).context("no h")? as usize;
    let mut dets = vec![];
    for d in r.get("dets").and_then(Value::as_array).context("no dets")? {
        let a = d.as_array().context("det is not a list")?;
        if a.len() < 7 {
            bail!("det with {} fields", a.len());
        }
        let n = |i: usize| a[i].as_f64().with_context(|| format!("det field {i}"));
        let s = |i: usize| {
            a[i].as_str()
                .map(str::to_owned)
                .with_context(|| format!("det field {i}"))
        };
        dets.push(Pred {
            xyxy: [n(0)?, n(1)?, n(2)?, n(3)?],
            name: s(4)?,
            conf: n(5)?,
            orig: s(6)?,
        });
    }
    Ok(PredImage { img, w, h, dets })
}

pub fn read_preds(path: &Path) -> Result<Vec<PredImage>> {
    data::read_jsonl(path)?
        .iter()
        .enumerate()
        .map(|(i, r)| parse_pred_image(r).with_context(|| format!("{}:{}", path.display(), i + 1)))
        .collect()
}

pub fn pred_line(p: &PredImage) -> Result<String> {
    let dets: Vec<Value> = p
        .dets
        .iter()
        .map(|d| {
            json!([
                d.xyxy[0], d.xyxy[1], d.xyxy[2], d.xyxy[3], d.name, d.conf, d.orig
            ])
        })
        .collect();
    serde_json::to_string(&json!({"img": p.img, "w": p.w, "h": p.h, "dets": dets}))
        .context("pred line")
}

pub fn append_preds(f: &mut impl Write, ps: &[PredImage]) -> Result<()> {
    for p in ps {
        writeln!(f, "{}", pred_line(p)?).context("writing predictions")?;
    }
    Ok(())
}

/// eval_det.prep: one image with GT (pixels) and predictions.
#[derive(Clone, Debug)]
pub struct Item {
    pub img: String,
    pub w: usize,
    pub h: usize,
    pub meta: Option<DetMeta>,
    pub gt_cls: Vec<usize>,
    pub gt_xy: Vec<[f64; 4]>,
    pub p: Vec<Pred>,
}

pub fn prep(preds: Vec<PredImage>, meta: &HashMap<String, DetMeta>) -> Result<Vec<Item>> {
    preds
        .into_iter()
        .map(|p| {
            let (gc, gb) = read_gt(&p.img)?;
            let (w, h) = (p.w as f64, p.h as f64);
            let gxy = gb
                .iter()
                .map(|b| {
                    [
                        (b[0] - b[2] / 2.0) * w,
                        (b[1] - b[3] / 2.0) * h,
                        (b[0] + b[2] / 2.0) * w,
                        (b[1] + b[3] / 2.0) * h,
                    ]
                })
                .collect();
            Ok(Item {
                meta: meta.get(data::stem(&p.img)).cloned(),
                img: p.img,
                w: p.w,
                h: p.h,
                gt_cls: gc,
                gt_xy: gxy,
                p: p.dets,
            })
        })
        .collect()
}

/// eval_det.box_iou (with its +1e-9), [len(a)][len(b)]
pub fn box_iou(a: &[[f64; 4]], b: &[[f64; 4]]) -> Vec<Vec<f64>> {
    let ar = |x: &[f64; 4]| (x[2] - x[0]) * (x[3] - x[1]);
    a.iter()
        .map(|p| {
            b.iter()
                .map(|q| {
                    let w = (p[2].min(q[2]) - p[0].max(q[0])).max(0.0);
                    let h = (p[3].min(q[3]) - p[1].max(q[1])).max(0.0);
                    let inter = w * h;
                    inter / (ar(p) + ar(q) - inter + 1e-9)
                })
                .collect()
        })
        .collect()
}

/// eval_det.match_tp: [npred][10] correct flags, class must agree. Per threshold: all
/// (gt, pred) pairs with IoU >= t, sorted by IoU descending (numpy's `argsort()[::-1]`, ties
/// taken in reverse order), the first pair per prediction kept, then -- in prediction order --
/// the first pair per GT.
pub fn match_tp(
    gt_cls: &[usize],
    gt_xy: &[[f64; 4]],
    p_cls: &[usize],
    p_xy: &[[f64; 4]],
) -> Vec<[bool; 10]> {
    let mut correct = vec![[false; 10]; p_cls.len()];
    if gt_cls.is_empty() || p_cls.is_empty() {
        return correct;
    }
    let mut iou = box_iou(gt_xy, p_xy);
    for (g, row) in iou.iter_mut().enumerate() {
        for (p, v) in row.iter_mut().enumerate() {
            if gt_cls[g] != p_cls[p] {
                *v = 0.0;
            }
        }
    }
    for (j, t) in iouv().into_iter().enumerate() {
        let mut m: Vec<(usize, usize, f64)> = vec![];
        for (g, row) in iou.iter().enumerate() {
            for (p, &v) in row.iter().enumerate() {
                if v >= t {
                    m.push((g, p, v));
                }
            }
        }
        if m.is_empty() {
            continue;
        }
        m.sort_by(|a, b| a.2.total_cmp(&b.2));
        m.reverse();
        // np.unique(m[:, 1], return_index=True): first occurrence per pred, ordered by pred
        let mut by_pred: Vec<(usize, usize, f64)> = vec![];
        let mut seen = vec![false; p_cls.len()];
        for &x in &m {
            if !seen[x.1] {
                seen[x.1] = true;
                by_pred.push(x);
            }
        }
        by_pred.sort_by_key(|x| x.1);
        let mut seen_g = vec![false; gt_cls.len()];
        for &(g, p, _) in &by_pred {
            if !seen_g[g] {
                seen_g[g] = true;
                correct[p][j] = true;
            }
        }
    }
    correct
}

/// eval_det.compute_ap: precision envelope, np.interp at 101 recall points, np.trapezoid.
pub fn compute_ap(recall: &[f64], precision: &[f64]) -> f64 {
    let mut mrec = vec![0.0];
    mrec.extend_from_slice(recall);
    mrec.push(1.0);
    let mut mpre = vec![1.0];
    mpre.extend_from_slice(precision);
    mpre.push(0.0);
    for i in (0..mpre.len() - 1).rev() {
        mpre[i] = mpre[i].max(mpre[i + 1]);
    }
    let x = np::linspace(0.0, 1.0, 101);
    let y: Vec<f64> = x.iter().map(|&v| np::interp(v, &mrec, &mpre)).collect();
    np::trapezoid(&y, &x)
}

/// eval_det.ap_table: per class with GT: mAP50, mAP50-95, n_gt; plus "all".
pub fn ap_table(
    tp: &[[bool; 10]],
    conf: &[f64],
    pcls: &[usize],
    n_gt: &[usize; 2],
) -> Map<String, Value> {
    let mut out = Map::new();
    let (mut a50, mut a5095) = (vec![], vec![]);
    for (c, name) in DET_NAMES.iter().enumerate() {
        let ng = n_gt[c];
        if ng == 0 {
            continue;
        }
        let mut sel: Vec<usize> = (0..pcls.len()).filter(|&i| pcls[i] == c).collect();
        // np.argsort(-conf): ties in python's quicksort order are not reproducible; stable here
        sel.sort_by(|&a, &b| conf[b].total_cmp(&conf[a]));
        let aps: Vec<f64> = (0..10)
            .map(|j| {
                if sel.is_empty() {
                    return 0.0;
                }
                let (mut ctp, mut cfp) = (0.0, 0.0);
                let (mut rec, mut prec) = (vec![], vec![]);
                for &i in &sel {
                    if tp[i][j] {
                        ctp += 1.0;
                    } else {
                        cfp += 1.0;
                    }
                    rec.push(ctp / ng as f64);
                    prec.push(ctp / f64::max(ctp + cfp, 1.0));
                }
                compute_ap(&rec, &prec)
            })
            .collect();
        let m = np::mean(&aps);
        a50.push(aps[0]);
        a5095.push(m);
        out.insert(
            (*name).into(),
            json!({"mAP50": aps[0], "mAP50-95": m, "n_gt": ng}),
        );
    }
    out.insert(
        "all".into(),
        json!({"mAP50": np::mean(&a50), "mAP50-95": np::mean(&a5095)}),
    );
    out
}

/// conf-independent part of the evaluation: matching for mAP and P/R.
pub struct Matched {
    pub tps: Vec<Vec<[bool; 10]>>,
    pub confs: Vec<Vec<f64>>,
    pub pcls: Vec<Vec<usize>>,
}

pub fn match_all(items: &[Item]) -> Result<Matched> {
    let (mut tps, mut confs, mut pcls) = (vec![], vec![], vec![]);
    for it in items {
        let keep: Vec<&Pred> = it.p.iter().filter(|p| p.name != "teddy").collect();
        let pc = keep
            .iter()
            .map(|p| {
                DET_NAMES
                    .iter()
                    .position(|n| *n == p.name)
                    .with_context(|| format!("{}: unknown class {}", it.img, p.name))
            })
            .collect::<Result<Vec<usize>>>()?;
        let xy: Vec<[f64; 4]> = keep.iter().map(|p| p.xyxy).collect();
        tps.push(match_tp(&it.gt_cls, &it.gt_xy, &pc, &xy));
        confs.push(keep.iter().map(|p| p.conf).collect());
        pcls.push(pc);
    }
    Ok(Matched { tps, confs, pcls })
}

fn count_gt<'a>(items: impl IntoIterator<Item = &'a Item>) -> [usize; 2] {
    let mut n = [0usize; 2];
    for it in items {
        for &c in &it.gt_cls {
            if c < 2 {
                n[c] += 1;
            }
        }
    }
    n
}

/// For each GT box: index of the best-IoU prediction >= conf (of class `cls` if given) if that
/// IoU >= iou_thr, else None (eval_det.best_match).
fn best_match(
    gxy: &[[f64; 4]],
    it: &Item,
    conf: f64,
    iou_thr: f64,
    cls: Option<&str>,
) -> Vec<Option<usize>> {
    let idx: Vec<usize> = (0..it.p.len())
        .filter(|&i| it.p[i].conf >= conf && cls.is_none_or(|c| it.p[i].name == c))
        .collect();
    if gxy.is_empty() {
        return vec![];
    }
    if idx.is_empty() {
        return vec![None; gxy.len()];
    }
    let pxy: Vec<[f64; 4]> = idx.iter().map(|&i| it.p[i].xyxy).collect();
    box_iou(gxy, &pxy)
        .iter()
        .map(|row| {
            let mut j = 0;
            for (k, &v) in row.iter().enumerate() {
                if v > row[j] {
                    j = k;
                }
            }
            (row[j] >= iou_thr).then_some(idx[j])
        })
        .collect()
}

fn counter_inc(c: &mut Vec<(String, u64)>, k: &str) {
    match c.iter_mut().find(|(kk, _)| kk == k) {
        Some((_, v)) => *v += 1,
        None => c.push((k.to_owned(), 1)),
    }
}

fn counter_json(c: &[(String, u64)]) -> Value {
    Value::Object(c.iter().map(|(k, v)| (k.clone(), json!(v))).collect())
}

fn subset_key(it: &Item) -> String {
    let src = it.meta.as_ref().map_or("?", |m| m.source.as_str());
    if src == "public/coco" {
        let mp = it.meta.as_ref().map_or("", |m| m.path.as_str());
        return if it.img.contains("/train2017/") || mp.contains("train2017") {
            "coco_train2017".into()
        } else {
            "coco_val2017".into()
        };
    }
    if src.starts_with("protect") {
        return "home_nvr".into();
    }
    if src == "emma_pet" {
        return "home_photos".into();
    }
    src.replace("public/", "")
}

fn above(it: &Item, conf: f64, f: impl Fn(&Pred) -> bool) -> impl Iterator<Item = &Pred> {
    it.p.iter().filter(move |p| p.conf >= conf && f(p))
}

fn gather<T: Clone>(v: &[Vec<T>], idx: &[usize]) -> Vec<T> {
    idx.iter().flat_map(|&i| v[i].iter().cloned()).collect()
}

/// eval_det.evaluate (the mAP part comes from `m`, computed once).
pub fn evaluate(items: &[Item], m: &Matched, conf: f64, imgsz: usize) -> Map<String, Value> {
    let mut rep = Map::new();
    rep.insert("n_images".into(), json!(items.len()));
    rep.insert("conf".into(), json!(conf));
    rep.insert("imgsz".into(), json!(imgsz));
    let n_gt = count_gt(items);
    let tp: Vec<[bool; 10]> = m.tps.concat();
    let cf: Vec<f64> = m.confs.concat();
    let pc: Vec<usize> = m.pcls.concat();
    rep.insert("map".into(), Value::Object(ap_table(&tp, &cf, &pc, &n_gt)));
    let keys: Vec<String> = items.iter().map(subset_key).collect();
    let mut uniq = keys.clone();
    uniq.sort();
    uniq.dedup();
    let mut by_src = Map::new();
    for k in &uniq {
        let idx: Vec<usize> = (0..items.len()).filter(|&i| &keys[i] == k).collect();
        let mut t = ap_table(
            &gather(&m.tps, &idx),
            &gather(&m.confs, &idx),
            &gather(&m.pcls, &idx),
            &count_gt(idx.iter().map(|&i| &items[i])),
        );
        t.insert("images".into(), json!(idx.len()));
        by_src.insert(k.clone(), Value::Object(t));
    }
    rep.insert("map_by_source".into(), Value::Object(by_src));
    rep.extend(metrics_at_conf(items, m, conf, imgsz, n_gt));
    rep
}

// Average precision integrates over the confidence curve. Only the metrics
// below depend on the selected threshold and need repeating in a sweep.
fn metrics_at_conf(
    items: &[Item],
    m: &Matched,
    conf: f64,
    imgsz: usize,
    n_gt: [usize; 2],
) -> Map<String, Value> {
    let mut rep = Map::new();
    // P/R per class at conf, IoU 0.5
    let mut pr = Map::new();
    for (c, name) in DET_NAMES.iter().enumerate() {
        let mut npred = 0usize;
        let mut ntp = 0usize;
        for ((&class, &score), tp) in m
            .pcls
            .iter()
            .flatten()
            .zip(m.confs.iter().flatten())
            .zip(m.tps.iter().flatten())
        {
            if class == c && score >= conf {
                npred += 1;
                ntp += usize::from(tp[0]);
            }
        }
        pr.insert(
            (*name).into(),
            json!({"P": ntp as f64 / npred.max(1) as f64, "R": ntp as f64 / n_gt[c].max(1) as f64,
                   "n_pred": npred, "n_gt": n_gt[c]}),
        );
    }
    rep.insert("pr_at_conf".into(), Value::Object(pr));
    // confusion of GT boxes (best IoU >= 0.5 prediction of any class above conf)
    let (mut c_cat, mut c_an) = (vec![], vec![]);
    for it in items {
        let bm = best_match(&it.gt_xy, it, conf, 0.5, None);
        for (&gc, j) in it.gt_cls.iter().zip(&bm) {
            let k = j.map_or("missed", |j| it.p[j].name.as_str());
            if gc == 1 {
                counter_inc(&mut c_cat, k);
            } else {
                counter_inc(&mut c_an, k);
            }
        }
    }
    rep.insert(
        "confusion_gt_to_pred".into(),
        json!({"cat": counter_json(&c_cat), "animal": counter_json(&c_an)}),
    );
    // Emma buckets
    let mut eb = Map::new();
    for (key, bucket) in EMMA_STRATA {
        let its: Vec<&Item> = items
            .iter()
            .filter(|it| {
                it.meta
                    .as_ref()
                    .is_some_and(|m| m.stratum.as_deref() == Some(key) && m.label == "emma")
            })
            .collect();
        if its.is_empty() {
            continue;
        }
        let mut n = 0usize;
        let (mut h5c, mut h3c, mut h5a, mut img_hit) = (0usize, 0usize, 0usize, 0usize);
        let mut pred_cls = vec![];
        let mut sizes: Vec<(f64, String, u64, u64)> = vec![];
        for it in &its {
            let g: Vec<[f64; 4]> = it
                .gt_cls
                .iter()
                .zip(&it.gt_xy)
                .filter(|(c, _)| **c == 1)
                .map(|(_, b)| *b)
                .collect();
            n += g.len();
            let m5c = best_match(&g, it, conf, 0.5, Some("cat"));
            let m3c = best_match(&g, it, conf, 0.3, Some("cat"));
            let m5a = best_match(&g, it, conf, 0.5, None);
            h5c += m5c.iter().filter(|j| j.is_some()).count();
            h3c += m3c.iter().filter(|j| j.is_some()).count();
            h5a += m5a.iter().filter(|j| j.is_some()).count();
            for j in &m5a {
                counter_inc(&mut pred_cls, j.map_or("missed", |j| it.p[j].orig.as_str()));
            }
            img_hit += usize::from(!g.is_empty() && m3c.iter().all(Option::is_some));
            let s = imgsz as f64 / it.w.max(it.h) as f64;
            for (gx, ok) in g.iter().zip(m5c.iter().map(Option::is_some)) {
                let short = (gx[2] - gx[0]).min(gx[3] - gx[1]) * s;
                for (lo, hi) in SIZE_BINS {
                    if lo <= short && short < hi {
                        let k = format!(
                            "{}-{}",
                            lo as i64,
                            if hi < 1e9 {
                                (hi as i64).to_string()
                            } else {
                                "inf".into()
                            }
                        );
                        match sizes.iter_mut().find(|x| x.1 == k) {
                            Some(x) => {
                                x.2 += 1;
                                x.3 += u64::from(ok);
                            }
                            None => sizes.push((lo, k, 1, u64::from(ok))),
                        }
                    }
                }
            }
        }
        sizes.sort_by(|a, b| a.0.total_cmp(&b.0));
        let nn = n.max(1) as f64;
        let by_size: Map<String, Value> = sizes
            .iter()
            .map(|(_, k, n, ok)| {
                (
                    k.clone(),
                    json!({"n": n, "recall": *ok as f64 / (*n).max(1) as f64}),
                )
            })
            .collect();
        eb.insert(
            bucket.into(),
            json!({"images": its.len(), "gt_cat_boxes": n,
                   "recall_cat_iou50": h5c as f64 / nn, "recall_cat_iou30": h3c as f64 / nn,
                   "recall_anyclass_iou50": h5a as f64 / nn,
                   "images_all_emma_found_cat_iou30": img_hit as f64 / its.len() as f64,
                   "pred_class_of_emma_box": counter_json(&pred_cls),
                   "recall_cat_iou50_by_size": by_size}),
        );
    }
    rep.insert("emma_buckets".into(), Value::Object(eb));
    // backgrounds and negatives
    let bg: Vec<&Item> = items.iter().filter(|it| it.gt_cls.is_empty()).collect();
    let not_teddy = |p: &Pred| p.name != "teddy";
    let is_cat = |p: &Pred| p.name == "cat";
    let fp_img = bg
        .iter()
        .filter(|it| above(it, conf, not_teddy).next().is_some())
        .count();
    let fp_cat = bg
        .iter()
        .filter(|it| above(it, conf, is_cat).next().is_some())
        .count();
    let fp_n: usize = bg.iter().map(|it| above(it, conf, not_teddy).count()).sum();
    let nb = bg.len().max(1) as f64;
    rep.insert(
        "background".into(),
        json!({"images": bg.len(), "frac_images_with_any_det": fp_img as f64 / nb,
               "frac_images_with_cat_det": fp_cat as f64 / nb, "fp_per_image": fp_n as f64 / nb}),
    );
    let mut kinds: Vec<(String, Vec<&Item>)> = vec![];
    for it in &bg {
        let k = match &it.meta {
            Some(m) => m.hardneg.clone().unwrap_or_else(|| {
                if m.source == "public/coco" {
                    "coco_random".into()
                } else {
                    m.stratum
                        .clone()
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "?".into())
                }
            }),
            None => "?".into(),
        };
        match kinds.iter_mut().find(|(kk, _)| *kk == k) {
            Some((_, v)) => v.push(it),
            None => kinds.push((k, vec![it])),
        }
    }
    kinds.sort_by(|a, b| a.0.cmp(&b.0));
    let mut bk = Map::new();
    for (k, its) in &kinds {
        let hits: Vec<&&Item> = its
            .iter()
            .filter(|it| above(it, conf, not_teddy).next().is_some())
            .collect();
        let ncat = its
            .iter()
            .filter(|it| above(it, conf, is_cat).next().is_some())
            .count();
        let mut firing: Vec<(String, String, f64)> = hits
            .iter()
            .map(|it| {
                // argmax of conf * (name != teddy): first maximum
                let mut best = (0usize, f64::NEG_INFINITY);
                for (i, p) in it.p.iter().enumerate() {
                    let v = if p.name != "teddy" { p.conf } else { 0.0 };
                    if v > best.1 {
                        best = (i, v);
                    }
                }
                let name = it.img.rsplit('/').next().unwrap_or(&it.img).to_owned();
                (name, it.p[best.0].name.clone(), best.1)
            })
            .collect();
        firing.sort_by(|a, b| b.2.total_cmp(&a.2));
        bk.insert(
            k.clone(),
            json!({"images": its.len(), "frac_any": hits.len() as f64 / its.len() as f64,
                   "frac_cat": ncat as f64 / its.len() as f64,
                   "firing": firing.iter().map(|(a, b, c)| json!([a, b, c])).collect::<Vec<_>>()}),
        );
    }
    rep.insert("background_by_kind".into(), Value::Object(bk));
    let nocat: Vec<&Item> = items
        .iter()
        .filter(|it| !it.gt_cls.is_empty() && !it.gt_cls.contains(&1))
        .collect();
    let nc = nocat
        .iter()
        .filter(|it| above(it, conf, is_cat).next().is_some())
        .count();
    rep.insert(
        "animal_only_images".into(),
        json!({"images": nocat.len(), "frac_with_cat_det": nc as f64 / nocat.len().max(1) as f64}),
    );
    rep
}

fn num(v: &Value, path: &[&str]) -> f64 {
    path.iter()
        .try_fold(v, |v, k| v.get(*k))
        .and_then(Value::as_f64)
        .unwrap_or(f64::NAN)
}

pub const SWEEP_GRID: [f64; 10] = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6];

/// eval_det.sweep
pub fn sweep(items: &[Item], m: &Matched, imgsz: usize) -> Vec<Value> {
    let n_gt = count_gt(items);
    SWEEP_GRID
        .iter()
        .map(|&c| {
            let r = Value::Object(metrics_at_conf(items, m, c, imgsz, n_gt));
            let (p, rc) = (
                num(&r, &["pr_at_conf", "cat", "P"]),
                num(&r, &["pr_at_conf", "cat", "R"]),
            );
            let mut row = Map::new();
            row.insert("conf".into(), json!(c));
            row.insert("cat_P".into(), json!(p));
            row.insert("cat_R".into(), json!(rc));
            row.insert(
                "cat_F1".into(),
                json!(2.0 * p * rc / f64::max(p + rc, 1e-9)),
            );
            row.insert(
                "animal_P".into(),
                json!(num(&r, &["pr_at_conf", "animal", "P"])),
            );
            row.insert(
                "animal_R".into(),
                json!(num(&r, &["pr_at_conf", "animal", "R"])),
            );
            row.insert(
                "bg_any".into(),
                json!(num(&r, &["background", "frac_images_with_any_det"])),
            );
            row.insert(
                "animal_img_cat".into(),
                json!(num(&r, &["animal_only_images", "frac_with_cat_det"])),
            );
            let eb = r
                .get("emma_buckets")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let tot: f64 = eb.values().map(|b| num(b, &["gt_cat_boxes"])).sum();
            let s: f64 = eb
                .values()
                .map(|b| num(b, &["recall_cat_iou50"]) * num(b, &["gt_cat_boxes"]))
                .fold(0.0, |a, b| a + b);
            row.insert("emma_recall_cat_iou50".into(), json!(s / tot.max(1.0)));
            for (k, b) in &eb {
                row.insert(format!("emma_{k}"), json!(num(b, &["recall_cat_iou50"])));
            }
            Value::Object(row)
        })
        .collect()
}

/// `f = lambda v: f"{v:.3f}" if isinstance(v, float) else str(v)` on a JSON number
fn fv(v: Option<&Value>) -> String {
    match v {
        Some(Value::Number(n)) if n.is_f64() => format!("{:.3}", n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => "0.000".into(),
    }
}

fn counter_from(v: Option<&Value>) -> Vec<(String, u64)> {
    v.and_then(Value::as_object)
        .map(|o| {
            o.iter()
                .map(|(k, v)| (k.clone(), v.as_u64().unwrap_or(0)))
                .collect()
        })
        .unwrap_or_default()
}

/// eval_det.to_md
pub fn to_md(rep: &Value, name: &str) -> String {
    let g = |p: &[&str]| p.iter().try_fold(rep, |v, k| v.get(*k));
    let s = |p: &[&str]| {
        g(p).map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Number(n) if n.is_f64() => repr(n.as_f64().unwrap_or(f64::NAN)),
            other => other.to_string(),
        })
    };
    let mut o = vec![
        format!(
            "# detector eval: {name} ({}, imgsz {}, conf {})",
            s(&["split"]).unwrap_or_default(),
            s(&["imgsz"]).unwrap_or_default(),
            s(&["conf"]).unwrap_or_default()
        ),
        String::new(),
        format!(
            "weights: {}  images: {}",
            s(&["weights"]).unwrap_or_default(),
            s(&["n_images"]).unwrap_or_default()
        ),
        String::new(),
        "| class | mAP50 | mAP50-95 | P@conf | R@conf | GT |".into(),
        "|---|---|---|---|---|---|".into(),
    ];
    for k in DET_NAMES {
        let m = g(&["map", k]);
        let p = g(&["pr_at_conf", k]);
        o.push(format!(
            "| {k} | {} | {} | {} | {} | {} |",
            fv(m.and_then(|m| m.get("mAP50"))),
            fv(m.and_then(|m| m.get("mAP50-95"))),
            fv(p.and_then(|p| p.get("P"))),
            fv(p.and_then(|p| p.get("R"))),
            fv(p.and_then(|p| p.get("n_gt")))
        ));
    }
    o.push(format!(
        "| all | {} | {} | | | |",
        fv(g(&["map", "all", "mAP50"])),
        fv(g(&["map", "all", "mAP50-95"]))
    ));
    o.extend([
        String::new(),
        "mAP by source (cat mAP50 / mAP50-95; animal mAP50 / mAP50-95):".into(),
        String::new(),
    ]);
    if let Some(Value::Object(ms)) = g(&["map_by_source"]) {
        for (k, v) in ms {
            let part = |c: &str| match v.get(c) {
                Some(x) => format!(
                    "{:.3} / {:.3} (n={})",
                    num(x, &["mAP50"]),
                    num(x, &["mAP50-95"]),
                    x.get("n_gt").map_or(String::new(), Value::to_string)
                ),
                None => "-".into(),
            };
            o.push(format!(
                "- {k} ({} img): cat {}; animal {}",
                v.get("images").map_or(String::new(), Value::to_string),
                part("cat"),
                part("animal")
            ));
        }
    }
    o.extend([
        String::new(),
        "## Emma images (GT cat boxes)".into(),
        String::new(),
        "| bucket | images | boxes | R cat IoU.5 | R cat IoU.3 | R any-class IoU.5 | images fully found | predicted as |".into(),
        "|---|---|---|---|---|---|---|---|".into(),
    ]);
    let eb = g(&["emma_buckets"])
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (k, b) in &eb {
        o.push(format!(
            "| {k} | {} | {} | {} | {} | {} | {} | {} |",
            fv(b.get("images")),
            fv(b.get("gt_cat_boxes")),
            fv(b.get("recall_cat_iou50")),
            fv(b.get("recall_cat_iou30")),
            fv(b.get("recall_anyclass_iou50")),
            fv(b.get("images_all_emma_found_cat_iou30")),
            dict_repr(&counter_from(b.get("pred_class_of_emma_box")))
        ));
    }
    o.extend([
        String::new(),
        "Recall (cat, IoU .5) by GT short side in model-input pixels:".into(),
        String::new(),
    ]);
    for (k, b) in &eb {
        let parts: Vec<String> = b
            .get("recall_cat_iou50_by_size")
            .and_then(Value::as_object)
            .map(|m| {
                m.iter()
                    .map(|(s, v)| format!("{s}: {:.3} (n={})", num(v, &["recall"]), fv(v.get("n"))))
                    .collect()
            })
            .unwrap_or_default();
        o.push(format!("- {k}: {}", parts.join(", ")));
    }
    o.extend([
        String::new(),
        "## Confusion (GT box -> best IoU>=.5 prediction above conf)".into(),
        String::new(),
    ]);
    if let Some(Value::Object(c)) = g(&["confusion_gt_to_pred"]) {
        for (k, v) in c {
            o.push(format!("- GT {k}: {}", dict_repr(&counter_from(Some(v)))));
        }
    }
    o.extend([
        String::new(),
        format!(
            "## Background images ({})",
            fv(g(&["background", "images"]))
        ),
        String::new(),
        format!(
            "- images with any detection: {}; with a cat detection: {}; FP boxes/image: {}",
            fv(g(&["background", "frac_images_with_any_det"])),
            fv(g(&["background", "frac_images_with_cat_det"])),
            fv(g(&["background", "fp_per_image"]))
        ),
        format!(
            "- animal-only images ({}) with a cat detection: {}",
            fv(g(&["animal_only_images", "images"])),
            fv(g(&["animal_only_images", "frac_with_cat_det"]))
        ),
    ]);
    if let Some(Value::Object(bk)) = g(&["background_by_kind"])
        && !bk.is_empty()
    {
        o.extend([
            String::new(),
            "| background kind | images | any det | cat det | top firing (class conf) |".into(),
            "|---|---|---|---|---|".into(),
        ]);
        for (k, v) in bk {
            let top: Vec<String> = v
                .get("firing")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .take(5)
                        .map(|f| {
                            format!(
                                "{} {:.2}",
                                f.get(1).and_then(Value::as_str).unwrap_or(""),
                                f.get(2).and_then(Value::as_f64).unwrap_or(f64::NAN)
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            o.push(format!(
                "| {k} | {} | {} | {} | {} |",
                fv(v.get("images")),
                fv(v.get("frac_any")),
                fv(v.get("frac_cat")),
                top.join(", ")
            ));
        }
    }
    if let Some(Value::Array(sw)) = g(&["sweep"])
        && let Some(Value::Object(first)) = sw.first()
    {
        let ks: Vec<String> = first.keys().cloned().collect();
        o.extend([
            String::new(),
            "## Confidence sweep".into(),
            String::new(),
            format!("| {} |", ks.join(" | ")),
            format!("|{}", "---|".repeat(ks.len())),
        ]);
        for r in sw {
            let cells: Vec<String> = ks.iter().map(|k| fv(r.get(k))).collect();
            o.push(format!("| {} |", cells.join(" | ")));
        }
    }
    o.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ap_values_dumped_from_eval_det() {
        // python -c "from emmanet.eval_det import compute_ap; print(repr(compute_ap(np.array(r), np.array(p))))"
        let cases: [(&[f64], &[f64], f64); 5] = [
            (&[0.5, 1.0], &[1.0, 1.0], 0.995),
            (&[1.0, 1.0], &[1.0, 0.5], 0.995),
            (&[0.0, 1.0], &[0.0, 0.5], 0.4975),
            (&[0.5], &[1.0], 0.75),
            (
                &[0.25, 0.5, 0.5, 0.75],
                &[1.0, 0.6667, 0.5, 0.6],
                0.6830040000000001,
            ),
        ];
        for (r, p, want) in cases {
            let got = compute_ap(r, p);
            assert!((got - want).abs() < 1e-15, "{r:?} {p:?}: {got} vs {want}");
        }
    }

    #[test]
    fn match_tp_like_ultralytics() {
        let gt = [[0.0, 0.0, 10.0, 10.0], [20.0, 0.0, 30.0, 10.0]];
        let gc = [1, 1];
        // pred 0 overlaps gt0 well, pred 1 overlaps gt0 a bit less, pred 2 is gt1 at IoU ~0.6
        let p = [
            [0.0, 0.0, 10.0, 9.0],
            [0.0, 0.0, 10.0, 8.0],
            [20.0, 0.0, 30.0, 6.0],
        ];
        let pc = [1, 1, 1];
        let c = match_tp(&gc, &gt, &pc, &p);
        assert!(c[0][0] && !c[1][0] && c[2][0]);
        // pred 2 IoU = 0.6 -> correct at 0.5, 0.55, 0.6000000000000001? no (0.6 < 0.6000000000000001)
        assert!(c[2][1] && !c[2][2]);
        // a class mismatch never matches
        let c = match_tp(&gc, &gt, &[0, 0, 0], &p);
        assert!(c.iter().all(|r| r.iter().all(|v| !v)));
    }

    #[test]
    fn match_tp_second_dedupe_is_by_prediction_order() {
        // one GT, two preds both above 0.5: pred 1 has the higher IoU, but after the per-pred
        // dedupe python keeps, per GT, the first pair in prediction order -> pred 0
        let gt = [[0.0, 0.0, 10.0, 10.0]];
        let p = [[0.0, 0.0, 10.0, 7.0], [0.0, 0.0, 10.0, 9.0]];
        let c = match_tp(&[1], &gt, &[1, 1], &p);
        assert!(c[0][0] && !c[1][0]);
    }
}
