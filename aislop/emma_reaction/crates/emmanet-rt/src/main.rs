#![forbid(unsafe_code)]
//! emmanet-rt: the emmanet debug drawing without Python.
//!
//!   emmanet-rt annotate SOURCE OUTPUT [--models DIR] [--cpu] [--no-highlight] [--jsonl FILE]
//!   emmanet-rt image IN.png [IN2.png ...] --out DIR [--models DIR] [--cpu]
//!   emmanet-rt probe MODEL.onnx [--cpu] [--strict] [--runs N]
//!
//! --models defaults to $EMMANET_MODELS; --ort (libonnxruntime.so) to $ORT_DYLIB_PATH;
//! --sam-fp16 to EMMANET_RT_SAM=fp16; --id-fp16 to EMMANET_RT_ID=fp16; --trt-cache to
//! $EMMANET_RT_TRT_CACHE.

use anyhow::{Context, Result, bail};
use emmanet_rt::{
    Choice, Models,
    detect::Det,
    engine::{self, Device, Options},
    pngio,
};
use ort::value::Tensor;
use serde_json::{Value, json};
use std::{io::Write, path::PathBuf, time::Instant};

const USAGE: &str = "usage:
  emmanet-rt annotate SOURCE OUTPUT [--models DIR] [--cpu] [--no-highlight] [--jsonl FILE] [--repeat N] [--det-fp32] [--sam-fp16] [--id-fp16] [--trt-cache DIR] [--ort LIB]
  emmanet-rt image IN.png [...] --out DIR [--models DIR] [--cpu] [--no-highlight] [--det-fp32] [--sam-fp16] [--id-fp16] [--trt-cache DIR] [--ort LIB]
  emmanet-rt probe MODEL.onnx [--cpu] [--strict] [--runs N] [--ort LIB]";

struct Args {
    pos: Vec<String>,
    models: Option<PathBuf>,
    ort: Option<PathBuf>,
    out: Option<PathBuf>,
    jsonl: Option<PathBuf>,
    cpu: bool,
    strict: bool,
    highlight: bool,
    runs: usize,
    repeat: usize,
    det_fp32: bool,
    sam_fp16: bool,
    id_fp16: bool,
    trt_cache: Option<PathBuf>,
}

fn parse(args: &[String]) -> Result<Args> {
    let mut a = Args {
        pos: vec![],
        models: None,
        ort: None,
        out: None,
        jsonl: None,
        cpu: false,
        strict: false,
        highlight: true,
        runs: 20,
        repeat: 1,
        det_fp32: false,
        // defaults from the environment, as the parity test reads them
        sam_fp16: std::env::var("EMMANET_RT_SAM").is_ok_and(|v| v == "fp16"),
        id_fp16: std::env::var("EMMANET_RT_ID").is_ok_and(|v| v == "fp16"),
        trt_cache: std::env::var_os("EMMANET_RT_TRT_CACHE")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
    };
    let mut it = args.iter();
    while let Some(s) = it.next() {
        let mut val = |flag: &str| {
            it.next()
                .cloned()
                .with_context(|| format!("{flag} needs a value\n{USAGE}"))
        };
        match s.as_str() {
            "--models" => a.models = Some(val("--models")?.into()),
            "--ort" => a.ort = Some(val("--ort")?.into()),
            "--out" => a.out = Some(val("--out")?.into()),
            "--jsonl" => a.jsonl = Some(val("--jsonl")?.into()),
            "--runs" => a.runs = val("--runs")?.parse().context("--runs N")?,
            "--repeat" => a.repeat = val("--repeat")?.parse().context("--repeat N")?,
            "--cpu" => a.cpu = true,
            "--strict" => a.strict = true,
            "--no-highlight" => a.highlight = false,
            "--det-fp32" => a.det_fp32 = true,
            "--sam-fp16" => a.sam_fp16 = true,
            "--id-fp16" => a.id_fp16 = true,
            "--trt-cache" => a.trt_cache = Some(val("--trt-cache")?.into()),
            "-h" | "--help" => bail!("{USAGE}"),
            f if f.starts_with("--") => bail!("unknown flag {f}\n{USAGE}"),
            p => a.pos.push(p.to_owned()),
        }
    }
    Ok(a)
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        bail!("{USAGE}")
    };
    let a = parse(rest)?;
    match cmd.as_str() {
        "annotate" => annotate(a),
        "image" => image(a),
        "probe" => probe(a),
        _ => bail!("{USAGE}"),
    }
}

fn load(a: &Args) -> Result<Models> {
    let dir = a
        .models
        .clone()
        .or_else(|| std::env::var_os("EMMANET_MODELS").map(PathBuf::from))
        .context("no model directory: pass --models DIR or set EMMANET_MODELS")?;
    let opts = Options {
        device: if a.cpu { Device::Cpu } else { Device::Cuda(0) },
        strict: a.strict,
        tf32: Some(std::env::var("EMMANET_RT_TF32").map_or(true, |v| v != "0")),
        shrink_arena: std::env::var("EMMANET_RT_SHRINK").map_or(true, |v| v != "0"),
        ..Options::default()
    };
    let t = Instant::now();
    let choice = Choice {
        sam: a.highlight,
        det_fp16: !a.det_fp32,
        sam_fp16: a.sam_fp16,
        id_fp16: a.id_fp16,
        trt_cache: a.trt_cache.clone(),
    };
    let m = Models::load_choice(&dir, a.ort.as_deref(), &opts, &choice)
        .with_context(|| format!("loading models from {}", dir.display()))?;
    eprintln!(
        "[emmanet-rt] spec {} from {}, models on {} in {:.0} ms",
        m.spec.version,
        dir.display(),
        m.device(),
        t.elapsed().as_secs_f64() * 1e3
    );
    for d in &m.spec.defaulted {
        eprintln!("[emmanet-rt] spec fallback: {d}");
    }
    for p in m.placement() {
        eprintln!("[emmanet-rt] {p}");
    }
    Ok(m)
}

pub fn det_json(m: &Models, d: &Det) -> Value {
    json!({
        "xyxy": d.xyxy,
        "det_class": m.spec.classes.get(d.class),
        "det_conf": d.conf,
        "emma_score": d.emma_score,
        "emma_score_smoothed": d.emma_score_smoothed,
        "track_id": d.track_id,
        "label": d.label,
    })
}

fn annotate(a: Args) -> Result<()> {
    let [src, dst] = a.pos.as_slice() else {
        bail!("annotate needs SOURCE OUTPUT\n{USAGE}")
    };
    let t = Instant::now();
    let mut m = load(&a)?;
    let loaded = t.elapsed();
    let mut jf = match &a.jsonl {
        Some(p) => Some(std::io::BufWriter::new(
            std::fs::File::create(p).with_context(|| format!("creating {}", p.display()))?,
        )),
        None => None,
    };
    let mut lines = vec![];
    let mut timings = m.annotate(
        src.as_ref(),
        dst.as_ref(),
        a.highlight,
        |i: usize, ds: &[Det], _| lines.push((i, ds.to_vec())),
    )?;
    // --repeat N: the same clip again with the models warm (benchmarks)
    for k in 1..a.repeat.max(1) {
        eprintln!("[emmanet-rt] run {k}: {timings}");
        timings = m.annotate(src.as_ref(), dst.as_ref(), a.highlight, |_, _, _| {})?;
    }
    if let Some(f) = jf.as_mut() {
        for (i, ds) in &lines {
            let v = json!({"path": src, "frame": i, "detections": ds.iter().map(|d| det_json(&m, d)).collect::<Vec<_>>()});
            writeln!(f, "{v}").context("writing jsonl")?;
        }
        f.flush()?;
    }
    eprintln!(
        "[emmanet-rt] load {:.0} ms; {timings}",
        loaded.as_secs_f64() * 1e3
    );
    eprintln!(
        "[emmanet-rt] wall {:.0} ms",
        t.elapsed().as_secs_f64() * 1e3
    );
    Ok(())
}

fn image(a: Args) -> Result<()> {
    let out = a.out.clone().context("image needs --out DIR")?;
    std::fs::create_dir_all(&out).with_context(|| format!("creating {}", out.display()))?;
    let mut m = load(&a)?;
    for p in &a.pos {
        let path = PathBuf::from(p);
        let mut frame = pngio::read_rgb(&path)?;
        let dets = m.predict(&frame)?;
        let masks = if a.highlight && dets.iter().any(|d| d.emma_score.is_some()) {
            // --repeat N: segment N times and report the SAM stage times (benchmarks)
            for _ in 1..a.repeat.max(1) {
                m.masks(&frame, &dets)?;
            }
            Some(m.masks(&frame, &dets)?)
        } else {
            None
        };
        if let (Some(s), true) = (&m.sam, a.repeat > 1) {
            let ms = |d: std::time::Duration| d.as_secs_f64() * 1e3 / a.repeat as f64;
            let [p, e, d, u] = s.stages;
            eprintln!(
                "[emmanet-rt] sam per call over {}: prep {:.1} ms, encoder {:.1} ms, decoder {:.1} ms, upscale {:.1} ms",
                a.repeat,
                ms(p),
                ms(e),
                ms(d),
                ms(u)
            );
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("frame")
            .to_owned();
        if let Some(ms) = &masks {
            for (i, mk) in ms.iter().enumerate() {
                if let Some(mk) = mk {
                    let px: Vec<u8> = mk.iter().map(|&b| if b { 255 } else { 0 }).collect();
                    pngio::write_gray(
                        &out.join(format!("{stem}_mask{i}.png")),
                        frame.width,
                        frame.height,
                        &px,
                    )?;
                }
            }
        }
        m.draw(&mut frame, &dets, masks.as_deref());
        pngio::write_rgb(&out.join(format!("{stem}_annotated.png")), &frame)?;
        let v = json!({"path": p, "width": frame.width, "height": frame.height,
            "detections": dets.iter().map(|d| det_json(&m, d)).collect::<Vec<_>>(),
            "masks": masks.as_ref().map(|ms| ms.iter().map(|x| x.is_some()).collect::<Vec<_>>())});
        println!("{v}");
    }
    Ok(())
}

fn probe(a: Args) -> Result<()> {
    let [model] = a.pos.as_slice() else {
        bail!("probe needs MODEL\n{USAGE}")
    };
    let opts = Options {
        device: if a.cpu { Device::Cpu } else { Device::Cuda(0) },
        strict: a.strict,
        tf32: Some(std::env::var("EMMANET_RT_TF32").map_or(true, |v| v != "0")),
        ..Options::default()
    };
    let t0 = Instant::now();
    let env = engine::environment(a.ort.as_deref())?;
    let t1 = Instant::now();
    let mut m = engine::open(&env, model.as_ref(), &opts)?;
    let t2 = Instant::now();
    eprintln!(
        "load ort {:.0} ms, session {:.0} ms",
        (t1 - t0).as_secs_f64() * 1e3,
        (t2 - t1).as_secs_f64() * 1e3
    );
    eprintln!("{}", m.summary());
    eprintln!("all nodes on {}: {:?}", m.device, m.all_on_device());
    let input = m.session.inputs().first().context("model has no inputs")?;
    let name = input.name().to_owned();
    let Some(shape) = input.dtype().tensor_shape() else {
        bail!("input {name} is not a tensor")
    };
    let shape: Vec<i64> = shape.iter().map(|&d| if d < 0 { 1 } else { d }).collect();
    let n: i64 = shape.iter().product();
    let data: Vec<f32> = (0..n)
        .map(|i| ((i * 7919) % 1000) as f32 / 1000.0)
        .collect();
    let mut times = vec![];
    for _ in 0..a.runs.max(2) {
        let x = Tensor::from_array((shape.clone(), data.clone()))?;
        let t = Instant::now();
        let out = m.session.run(ort::inputs![name.as_str() => x])?;
        let (_, v) = out[0].try_extract_tensor::<f32>()?;
        std::hint::black_box(v.first());
        times.push(t.elapsed().as_secs_f64() * 1e3);
    }
    let first = times[0];
    let mut rest = times[1..].to_vec();
    rest.sort_by(f64::total_cmp);
    eprintln!(
        "{name} {shape:?} on {}: first run {first:.1} ms, then median {:.2} ms, min {:.2} ms over {} runs",
        m.device,
        rest[rest.len() / 2],
        rest[0],
        rest.len()
    );
    Ok(())
}
