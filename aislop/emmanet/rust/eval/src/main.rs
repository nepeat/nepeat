#![forbid(unsafe_code)]
//! emmanet-eval: evaluate.py / eval_det.py in Rust.
//!
//!   emmanet-eval id --split test --out DIR [--scores id_scores.jsonl] [--causal]  identity buckets + owner criteria
//!                                                                        (+ evaluate.py's causal shortcut checks)
//!   emmanet-eval empty --split test --out DIR                             empty home scenes at Emma's rects (gate: max < 0.15)
//!   emmanet-eval det predict --split test --out preds.jsonl               detector predictions (conf 0.001)
//!   emmanet-eval det report --preds preds.jsonl --split test --conf 0.25 --out DIR [--sweep]
//!   emmanet-eval e2e --split test --out DIR [--dets e2e_dets.jsonl]       detector + identity tiers
//!   emmanet-eval batch-check                                             batched == batch 1 on a sample
//!   emmanet-eval diff A.json B.json [--tol 1e-4] [--skip k,..]           numeric report comparison
//!
//! Common: --data ROOT (default $EMMANET_DATA or emmanet/data), --dataset DIR (default
//! ROOT/datasets/v2), --models DIR (default ROOT/onnx), --batch N, --threads N, --cpu, --tf32,
//! --gpu-mem MIB (ORT arena cap per session, default 2560), --det-fp16 (the FP16 detector graph).

use anyhow::{Context, Result, bail};
use emmanet_eval::{
    causal, data, det, diff, e2e, id,
    np::round_py,
    pyfmt::{repr, write_json, write_text},
    run::{self, GpuSampler, Timing},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const USAGE: &str = "usage:
  emmanet-eval id --split S --out DIR [--scores FILE] [--threshold X] [--weights-label S] [--extra-pool F1,F2,..] [--causal]
  emmanet-eval empty [--split test] [--out DIR] [--threshold X]
  emmanet-eval det predict --split S --out FILE [--lists DIR] [--limit N]
  emmanet-eval det report --preds FILE --split S --conf C --out DIR [--name N] [--weights W] [--sweep] [--imgsz 640]
  emmanet-eval e2e --split S --out DIR [--dets FILE] [--conf 0.35] [--iou 0.5] [--threshold X]
  emmanet-eval batch-check [--n 32] [--lists DIR]
  emmanet-eval diff A.json B.json [--tol 1e-4] [--skip k1,k2] [--limit 40]
common: --data ROOT --dataset DIR --models DIR --batch N --threads N --cpu --tf32 --gpu-mem MIB --det-fp16 --id-fp16";

#[derive(Default)]
struct Args {
    pos: Vec<String>,
    kv: HashMap<String, String>,
    flags: Vec<String>,
}

const FLAGS: [&str; 7] = [
    "--cpu",
    "--tf32",
    "--det-fp16",
    "--id-fp16",
    "--sweep",
    "--help",
    "--causal",
];

fn parse(args: &[String]) -> Result<Args> {
    let mut a = Args::default();
    let mut it = args.iter();
    while let Some(s) = it.next() {
        if FLAGS.contains(&s.as_str()) {
            a.flags.push(s.clone());
        } else if let Some(k) = s.strip_prefix("--") {
            let v = it
                .next()
                .with_context(|| format!("--{k} needs a value\n{USAGE}"))?;
            a.kv.insert(k.to_owned(), v.clone());
        } else {
            a.pos.push(s.clone());
        }
    }
    Ok(a)
}

impl Args {
    fn get(&self, k: &str) -> Option<&str> {
        self.kv.get(k).map(String::as_str)
    }
    fn need(&self, k: &str) -> Result<&str> {
        self.get(k)
            .with_context(|| format!("--{k} is required\n{USAGE}"))
    }
    fn flag(&self, k: &str) -> bool {
        self.flags.iter().any(|f| f == k)
    }
    fn num<T: std::str::FromStr>(&self, k: &str, default: T) -> Result<T> {
        match self.get(k) {
            None => Ok(default),
            Some(v) => v
                .parse()
                .map_err(|_| anyhow::anyhow!("--{k}: bad value {v:?}")),
        }
    }
    fn root(&self) -> Result<PathBuf> {
        data::data_root(self.get("data").map(Path::new))
    }
    fn dataset(&self, root: &Path) -> PathBuf {
        self.get("dataset")
            .map_or_else(|| root.join("datasets/v2"), PathBuf::from)
    }
    fn models(&self, root: &Path) -> PathBuf {
        self.get("models")
            .map_or_else(|| root.join("onnx"), PathBuf::from)
    }
    fn threads(&self) -> Result<usize> {
        let n = std::thread::available_parallelism().map_or(8, |n| n.get());
        self.num("threads", n.saturating_sub(4).clamp(1, 24))
    }
    fn load(&self, root: &Path) -> Result<emmanet_rt::Models> {
        let opts = run::options(
            self.flag("--cpu"),
            self.flag("--tf32"),
            self.num("gpu-mem", 3072)?,
        );
        run::load_models(
            &self.models(root),
            &opts,
            self.flag("--det-fp16"),
            self.flag("--id-fp16"),
        )
    }
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        bail!("{USAGE}")
    };
    let a = parse(rest)?;
    if a.flag("--help") {
        println!("{USAGE}");
        return Ok(());
    }
    match cmd.as_str() {
        "id" => cmd_id(&a),
        "empty" => cmd_empty(&a),
        "det" => match a.pos.first().map(String::as_str) {
            Some("predict") => cmd_det_predict(&a),
            Some("report") => cmd_det_report(&a),
            _ => bail!("{USAGE}"),
        },
        "e2e" => cmd_e2e(&a),
        "batch-check" => cmd_batch_check(&a),
        "diff" => cmd_diff(&a),
        // debugging aid: decoded RGB as a binary PPM (P6), to compare decoders pixel by pixel
        "decode-dump" => {
            let [src, dst] = a.pos.as_slice() else {
                bail!("decode-dump IN OUT.ppm [--orient 1]")
            };
            let mut img = run::load_rgb(Path::new(src), a.get("orient") == Some("1"))?;
            if let Some(s) = a.get("resize") {
                let s: usize = s.parse().context("--resize N")?;
                img = match a.get("order") {
                    Some("h") => emmanet_rt::image::resize_bicubic_pil_passes(&img, s, s, false),
                    Some("v") => emmanet_rt::image::resize_bicubic_pil_passes(&img, s, s, true),
                    _ => emmanet_rt::image::resize_bicubic_pillow(&img, s, s),
                };
            }
            let mut buf = format!("P6\n{} {}\n255\n", img.width, img.height).into_bytes();
            buf.extend_from_slice(&img.data);
            std::fs::write(dst, buf).with_context(|| format!("writing {dst}"))
        }
        _ => bail!("{USAGE}"),
    }
}

fn mkdir(p: &Path) -> Result<()> {
    std::fs::create_dir_all(p).with_context(|| format!("creating {}", p.display()))
}

fn spec_json(models: &Path) -> Result<Value> {
    let p = models.join("spec.json");
    serde_json::from_str(
        &std::fs::read_to_string(&p).with_context(|| format!("reading {}", p.display()))?,
    )
    .with_context(|| format!("parsing {}", p.display()))
}

fn timing_out(name: &str, t: &Timing, gpu: Value, extra: Value) -> Value {
    let v = json!({"stage": name, "timing": t.to_json(), "gpu": gpu, "run": extra});
    eprintln!("[emmanet-eval] {name}: {}", v);
    v
}

// ---------------------------------------------------------------- id

fn cmd_id(a: &Args) -> Result<()> {
    let root = a.root()?;
    let ds = a.dataset(&root);
    let split = a.need("split")?;
    let out = PathBuf::from(a.need("out")?);
    mkdir(&out)?;
    let models = a.models(&root);
    let sj = spec_json(&models)?;
    let spec_thr = sj["identity"]["emma_threshold"]
        .as_f64()
        .context("spec identity.emma_threshold")?;
    let t_cal = sj["identity"]["calibration_baked"]["T"].as_f64();
    let threshold: f64 = a.num("threshold", spec_thr)?;
    let all = data::read_crops(&ds.join("id/crops.jsonl"))?;
    let (rows, note) = data::eval_rows(all, split, "test");
    if rows.is_empty() {
        bail!("no crops in split {split}");
    }
    let mut timing = None;
    let mut model = None;
    let score_source;
    let scores: Vec<f64> = match a.get("scores") {
        Some(f) => {
            score_source = f.to_owned();
            let m: HashMap<String, f64> = data::read_jsonl(Path::new(f))?
                .iter()
                .filter_map(|r| {
                    let s = r
                        .get("score_raw")
                        .or_else(|| r.get("score"))
                        .and_then(Value::as_f64)?;
                    Some((data::get_str(r, "path")?.to_owned(), s))
                })
                .collect();
            rows.iter()
                .map(|r| {
                    m.get(&r.path)
                        .copied()
                        .with_context(|| format!("{f}: no score for {}", r.path))
                })
                .collect::<Result<_>>()?
        }
        None => {
            let gpu = GpuSampler::start(Duration::from_millis(500));
            let mut m = a.load(&root)?;
            score_source = m.id.path.display().to_string();
            let paths: Vec<PathBuf> = rows.iter().map(|r| data::resolve(&root, &r.path)).collect();
            let (s, t) = run::score_crops(&mut m, &paths, a.num("batch", 64)?, a.threads()?)?;
            let g = gpu.finish();
            timing = Some((t, g));
            model = Some(m);
            let mut f = std::io::BufWriter::new(
                std::fs::File::create(out.join("id_scores.jsonl"))
                    .context("creating id_scores.jsonl")?,
            );
            for (r, &v) in rows.iter().zip(&s) {
                let g = |k: &str| r.row.get(k).cloned().unwrap_or(Value::Null);
                let line = json!({"path": r.path, "src_path": g("src_path"), "split": r.split, "bucket": r.bucket,
                    "bucket_v1": r.bucket_v1(), "group": g("group"), "short_side": g("short_side"),
                    "clip_coat": g("clip_coat"), "fluffy_light": g("fluffy_light"), "mono_p": g("mono_p"),
                    "ir": g("ir"), "score": round_py(f64::from(v), 4), "score_raw": f64::from(v)});
                writeln!(f, "{line}").context("writing id_scores.jsonl")?;
            }
            s.into_iter().map(f64::from).collect()
        }
    };
    let mut pool = vec![];
    for f in a
        .get("extra-pool")
        .map(|s| s.split(',').collect::<Vec<_>>())
        .unwrap_or_default()
    {
        for r in data::read_jsonl(Path::new(f))? {
            pool.push(
                r.get("score")
                    .and_then(Value::as_f64)
                    .with_context(|| format!("{f}: row without score"))?,
            );
        }
    }
    let causal = if a.flag("--causal") {
        let mut m = match model.take() {
            Some(m) => m,
            None => a.load(&root)?,
        };
        let ts = Instant::now();
        let c = causal::causal_checks(
            &mut m,
            &causal::CausalInput {
                ctx: causal::Ctx {
                    root: &root,
                    dataset: &ds,
                    plate_camera: causal::plate_camera(&root),
                },
                rows: &rows,
                scores: &scores,
                threshold,
                seed: 0,
            },
        )?;
        write_json(&causal::trace_path(&out), &c.trace)?;
        eprintln!(
            "[emmanet-eval] {split}: causal checks in {:.1} s",
            ts.elapsed().as_secs_f64()
        );
        Some(c.json)
    } else {
        None
    };
    let tm = Instant::now();
    let weights = a.get("weights-label").unwrap_or(&score_source);
    let ev = id::identity_eval(&id::IdEvalInput {
        rows: &rows,
        scores: &scores,
        split,
        note: note.as_deref(),
        weights,
        t: t_cal,
        threshold,
        threshold_given: a.get("threshold").is_some(),
        criteria: &id::Criteria::default(),
        extra_pool: &pool,
        causal: causal.as_ref(),
    });
    write_json(&out.join("report_id.json"), &ev.json)?;
    // evaluate.py's older identity section (`evaluate --skip idb`: report.json "identity")
    let is_e: Vec<bool> = rows.iter().map(|r| r.is_emma).collect();
    let look: Vec<bool> = rows.iter().map(|r| r.lookalike).collect();
    let src: Vec<String> = rows
        .iter()
        .map(|r| data::py_str(r.row.get("source"), ""))
        .collect();
    write_json(
        &out.join("identity_report.json"),
        &json!({"identity_report": id::identity_report(&scores, &is_e, &look, threshold, Some(&src))}),
    )?;
    write_text(&out.join("report_id.md"), &ev.markdown)?;
    for (k, v) in ev.report.verdicts() {
        eprintln!("[emmanet-eval] {split}: {k} {v}");
    }
    if let Some((mut t, g)) = timing {
        t.metrics = tm.elapsed();
        let v = timing_out(&format!("id {split}"), &t, g, json!({"crops": rows.len()}));
        write_json(&out.join("timing.json"), &v)?;
    }
    println!("{}", ev.markdown);
    Ok(())
}

/// The empty-scene check of the causal set on evaluate's sample and on every Emma crop
/// (the identity training gate: every max < 0.15).
fn cmd_empty(a: &Args) -> Result<()> {
    let root = a.root()?;
    let ds = a.dataset(&root);
    let split = a.get("split").unwrap_or("test");
    let all = data::read_crops(&ds.join("id/crops.jsonl"))?;
    let (rows, _) = data::eval_rows(all, split, "test");
    if rows.is_empty() {
        bail!("no crops in split {split}");
    }
    let mut m = a.load(&root)?;
    let ctx = causal::Ctx {
        root: &root,
        dataset: &ds,
        plate_camera: causal::plate_camera(&root),
    };
    let mut v = causal::empty_gate(&mut m, &ctx, &rows)?;
    if let Some(o) = v.as_object_mut() {
        o.insert(
            "models".into(),
            json!(a.models(&root).display().to_string()),
        );
        o.insert("split".into(), json!(split));
    }
    if let Some(dir) = a.get("out") {
        let dir = PathBuf::from(dir);
        mkdir(&dir)?;
        write_json(&dir.join("empty_scenes.json"), &v)?;
    }
    println!("{}", emmanet_eval::pyfmt::to_json(&v)?);
    Ok(())
}

// ---------------------------------------------------------------- det

fn lists_dir(a: &Args, root: &Path) -> PathBuf {
    a.get("lists").map_or_else(
        || root.parent().unwrap_or(root).join("runs/det/v2_data"),
        PathBuf::from,
    )
}

fn cmd_det_predict(a: &Args) -> Result<()> {
    let root = a.root()?;
    let split = a.need("split")?;
    let out = PathBuf::from(a.need("out")?);
    let list = lists_dir(a, &root).join(format!("{split}.txt"));
    let mut images: Vec<String> = std::fs::read_to_string(&list)
        .with_context(|| format!("reading {}", list.display()))?
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    if let Some(n) = a.get("limit") {
        images.truncate(n.parse().context("--limit")?);
    }
    let gpu = GpuSampler::start(Duration::from_millis(500));
    let mut m = a.load(&root)?;
    // eval_det.predict: conf=0.001, iou=0.7, max_det=300, one image per call (rect letterbox)
    m.spec.det.conf = 0.001;
    m.spec.det.iou = 0.7;
    m.spec.det.max_det = 300;
    let paths: Vec<PathBuf> = images.iter().map(PathBuf::from).collect();
    // --eval-det-chunk N (default 16 = eval_det.py --batch 16): reproduce eval_det's letterbox
    // (square 640x640 for every image of a 16-path chunk with mixed shapes); 0 = always the
    // minimal rectangle (infer.py / the live service)
    let chunk: usize = a.num("eval-det-chunk", 16)?;
    let square = if chunk > 0 {
        run::eval_det_square(&paths, chunk)?
    } else {
        vec![]
    };
    eprintln!(
        "[emmanet-eval] {} of {} images letterboxed square (eval_det chunks of {chunk})",
        square.iter().filter(|&&s| s).count(),
        paths.len()
    );
    let (res, mut t) = run::detect_files(
        &mut m,
        &paths,
        a.num("batch", 16)?,
        a.threads()?,
        false,
        &square,
    )?;
    let g = gpu.finish();
    let s = Instant::now();
    let names = m.spec.classes.clone();
    let preds: Vec<det::PredImage> = images
        .iter()
        .zip(res)
        .map(|(img, (w, h, ds))| det::PredImage {
            img: img.clone(),
            w,
            h,
            dets: ds
                .iter()
                .map(|d| {
                    let n = names
                        .get(d.class)
                        .cloned()
                        .unwrap_or_else(|| "animal".into());
                    det::Pred {
                        xyxy: d.xyxy,
                        name: n.clone(),
                        conf: d.conf,
                        orig: n,
                    }
                })
                .collect(),
        })
        .collect();
    if let Some(dir) = out.parent() {
        mkdir(dir)?;
    }
    let mut f = std::io::BufWriter::new(
        std::fs::File::create(&out).with_context(|| format!("creating {}", out.display()))?,
    );
    det::append_preds(&mut f, &preds)?;
    t.postprocess += s.elapsed();
    let v = timing_out(
        &format!("det predict {split}"),
        &t,
        g,
        json!({"images": preds.len(), "det_graph": m.det.path.display().to_string()}),
    );
    write_json(&out.with_extension("timing.json"), &v)?;
    Ok(())
}

fn cmd_det_report(a: &Args) -> Result<()> {
    let root = a.root()?;
    let ds = a.dataset(&root);
    let split = a.need("split")?;
    let conf: f64 = a.need("conf")?.parse().context("--conf")?;
    let imgsz: usize = a.num("imgsz", 640)?;
    let preds_path = PathBuf::from(a.need("preds")?);
    let out = PathBuf::from(a.need("out")?);
    mkdir(&out)?;
    let t0 = Instant::now();
    let meta = det::load_meta(&root, &ds)?;
    let items = det::prep(det::read_preds(&preds_path)?, &meta)?;
    let t_load = t0.elapsed();
    let m = det::match_all(&items)?;
    let mut rep = det::evaluate(&items, &m, conf, imgsz);
    rep.insert("split".into(), json!(split));
    rep.insert(
        "weights".into(),
        json!(
            a.get("weights")
                .map_or_else(|| preds_path.display().to_string(), str::to_owned)
        ),
    );
    if a.flag("--sweep") {
        rep.insert("sweep".into(), Value::Array(det::sweep(&items, &m, imgsz)));
    }
    let rep = Value::Object(rep);
    let name = a.get("name").unwrap_or("rust");
    let stem = format!(
        "report_{split}_{imgsz}_c{}",
        repr(conf).trim_end_matches(".0")
    );
    write_json(&out.join(format!("{stem}.json")), &rep)?;
    let md = det::to_md(&rep, name);
    write_text(&out.join(format!("{stem}.md")), &md)?;
    eprintln!(
        "[emmanet-eval] det report: {} images, load {:.2} s, metrics {:.2} s",
        items.len(),
        t_load.as_secs_f64(),
        (t0.elapsed() - t_load).as_secs_f64()
    );
    print!("{md}");
    Ok(())
}

// ---------------------------------------------------------------- e2e

fn cmd_e2e(a: &Args) -> Result<()> {
    let root = a.root()?;
    let ds = a.dataset(&root);
    let split = a.need("split")?;
    let out = PathBuf::from(a.need("out")?);
    mkdir(&out)?;
    let iou: f64 = a.num("iou", 0.5)?;
    // evaluate.py: DET_EXCLUDE + multi_cat, records with boxes or background labels, files present
    let ex = [
        "no_animal",
        "uncertain",
        "class_swap",
        "background_has_animal",
        "multi_cat",
    ];
    let recs: Vec<data::Record> =
        data::read_manifest(&ds.join("manifests").join(format!("{split}.jsonl")))?
            .into_iter()
            .filter(|r| r.boxes.is_some() || r.label == "background")
            .filter(|r| {
                !r.review
                    .as_deref()
                    .unwrap_or("")
                    .split(',')
                    .any(|f| !f.is_empty() && ex.contains(&f))
            })
            .filter(|r| data::resolve(&root, &r.path).exists())
            .collect();
    let mut timing = None;
    let (preds, threshold): (Vec<Vec<e2e::E2eDet>>, f64) = match a.get("dets") {
        Some(f) => {
            let rows = data::read_jsonl(Path::new(f))?;
            let by: HashMap<String, Vec<e2e::E2eDet>> = rows
                .iter()
                .filter_map(|r| {
                    let p = data::get_str(r, "path")?.to_owned();
                    let ds = r
                        .get("detections")?
                        .as_array()?
                        .iter()
                        .filter_map(parse_e2e_det)
                        .collect();
                    Some((p, ds))
                })
                .collect();
            let thr = match a.get("threshold") {
                Some(t) => t.parse().context("--threshold")?,
                None => spec_json(&a.models(&root))?["identity"]["emma_threshold"]
                    .as_f64()
                    .context("spec identity.emma_threshold")?,
            };
            let p = recs
                .iter()
                .map(|r| {
                    by.get(&r.path)
                        .cloned()
                        .with_context(|| format!("{f}: no detections for {}", r.path))
                })
                .collect::<Result<_>>()?;
            (p, thr)
        }
        None => {
            let gpu = GpuSampler::start(Duration::from_millis(500));
            let mut m = a.load(&root)?;
            if let Some(c) = a.get("conf") {
                m.spec.det.conf = c.parse().context("--conf")?;
            }
            if let Some(t) = a.get("threshold") {
                m.spec.id.threshold = t.parse().context("--threshold")?;
            }
            let paths: Vec<PathBuf> = recs.iter().map(|r| data::resolve(&root, &r.path)).collect();
            // batch 8: a 16-frame 640x640 detector batch plus the identity session overflow the
            // per-session arena cap (--gpu-mem) once many letterbox shapes have fragmented it
            let (res, t) =
                run::detect_files(&mut m, &paths, a.num("batch", 8)?, a.threads()?, true, &[])?;
            timing = Some((
                t,
                gpu.finish(),
                m.det.path.display().to_string(),
                m.spec.det.conf,
            ));
            let names = m.spec.classes.clone();
            let mut f = std::io::BufWriter::new(
                std::fs::File::create(out.join("e2e_dets.jsonl"))
                    .context("creating e2e_dets.jsonl")?,
            );
            let mut preds = vec![];
            for (r, (w, h, ds)) in recs.iter().zip(res) {
                let dets: Vec<Value> = ds
                    .iter()
                    .map(|d| {
                        json!({"xyxy": d.xyxy, "det_class": names.get(d.class), "det_conf": d.conf,
                                    "emma_score": d.emma_score, "label": d.label})
                    })
                    .collect();
                writeln!(
                    f,
                    "{}",
                    json!({"path": r.path, "width": w, "height": h, "detections": dets})
                )
                .context("writing e2e_dets.jsonl")?;
                preds.push(
                    ds.iter()
                        .map(|d| e2e::E2eDet {
                            xyxy: d.xyxy,
                            det_conf: d.conf,
                            emma_score: d.emma_score,
                            label: d.label.clone(),
                        })
                        .collect(),
                );
            }
            (preds, m.spec.id.threshold)
        }
    };
    let tm = Instant::now();
    let e = e2e::end_to_end(&recs, &preds, iou, threshold);
    let rep = json!({"dataset": ds.display().to_string(), "split": split, "end_to_end": e});
    write_json(&out.join("report.json"), &rep)?;
    let md = e2e::markdown(&rep["end_to_end"]);
    write_text(&out.join("report.md"), &md)?;
    if let Some((mut t, g, graph, conf)) = timing {
        t.metrics = tm.elapsed();
        let v = timing_out(
            &format!("e2e {split}"),
            &t,
            g,
            json!({"images": recs.len(), "det_graph": graph, "conf": conf}),
        );
        write_json(&out.join("timing.json"), &v)?;
    }
    print!("{md}");
    Ok(())
}

fn parse_e2e_det(v: &Value) -> Option<e2e::E2eDet> {
    let xy: Vec<f64> = v
        .get("xyxy")?
        .as_array()?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    Some(e2e::E2eDet {
        xyxy: [*xy.first()?, *xy.get(1)?, *xy.get(2)?, *xy.get(3)?],
        det_conf: v.get("det_conf")?.as_f64()?,
        emma_score: v.get("emma_score").and_then(Value::as_f64),
        label: v.get("label")?.as_str()?.to_owned(),
    })
}

// ---------------------------------------------------------------- checks

fn cmd_batch_check(a: &Args) -> Result<()> {
    let root = a.root()?;
    let ds = a.dataset(&root);
    let n: usize = a.num("n", 32)?;
    let crops: Vec<PathBuf> = data::read_crops(&ds.join("id/crops.jsonl"))?
        .iter()
        .filter(|c| c.split == "test")
        .step_by(37)
        .take(n)
        .map(|c| data::resolve(&root, &c.path))
        .collect();
    let list = lists_dir(a, &root).join("test.txt");
    let frames: Vec<PathBuf> = std::fs::read_to_string(&list)
        .with_context(|| format!("reading {}", list.display()))?
        .split_whitespace()
        .step_by(7)
        .take(4 * n)
        .map(PathBuf::from)
        .collect();
    let mut m = a.load(&root)?;
    let v = run::batch_check(&mut m, &crops, &frames, n)?;
    println!("{}", emmanet_eval::pyfmt::to_json(&v)?);
    Ok(())
}

fn cmd_diff(a: &Args) -> Result<()> {
    let [pa, pb] = a.pos.as_slice() else {
        bail!("diff needs A.json B.json\n{USAGE}")
    };
    let read = |p: &str| -> Result<Value> {
        serde_json::from_str(&std::fs::read_to_string(p).with_context(|| format!("reading {p}"))?)
            .with_context(|| format!("parsing {p}"))
    };
    let skip: Vec<String> = a
        .get("skip")
        .map(|s| s.split(',').map(str::to_owned).collect())
        .unwrap_or_default();
    let d = diff::diff(&read(pa)?, &read(pb)?, &skip);
    println!("{}", d.markdown(a.num("tol", 1e-4)?, a.num("limit", 40)?));
    Ok(())
}
