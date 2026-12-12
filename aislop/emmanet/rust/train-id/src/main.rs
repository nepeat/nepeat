#![forbid(unsafe_code)]
//! train-id: emmanet's identity model trained in Rust on tch (libtorch), the plain recipe of
//! train_id.py (what produced the shipped model): DINOv2 ViT-B/14, last 4 blocks + final norm
//! tuned, Emma prototypes with a bounded cosine score, graded soft targets, bucket-share
//! sampling, context swap + empty scenes, the standard augmentations, AdamW, bf16 by explicit
//! casts, val-only selection, T and threshold on val.
//!
//!   train-id train  --crops CROPS.jsonl --name NAME [--seed 0] [--threads 6] [--epochs 10] [--samples 12288]
//!   train-id export --run RUN_DIR --name NAME [--share-from MODELS_DIR]     -> data/onnx-candidates/NAME (patched graph + spec.json)
//!   train-id equiv  --crops CROPS.jsonl --out DIR [--seed 0]   inputs for rust/reference/ref_train_id.py
//!   train-id bench  --crops CROPS.jsonl [--n 2048] [--threads 6] input pipelines alone, then the GPU alone
//!
//! Runs go to emmanet/runs/id/NAME; the pretrained backbone is timm's model.safetensors in the
//! HF cache under data/cache/hf (override with --pretrained FILE).

mod blend;
mod calib;
mod ctx;
mod data;
mod export;
mod img;
mod model;
mod teacher_cache;
mod train;

use anyhow::{Context, Result, bail};
use std::collections::HashMap;
use std::path::PathBuf;

const USAGE: &str = "usage:
  train-id train  --crops CROPS.jsonl --name NAME [--seed 0] [--threads 6] [--epochs 10] [--samples 12288] [--pretrained FILE] [--calico-target-cap P]
  train-id blend  --base RUN_DIR --second RUN_DIR --crops SECOND_MANIFEST --name NAME
  train-id export --run RUN_DIR --name NAME [--share-from MODELS_DIR]
  train-id equiv  --crops CROPS.jsonl --out DIR [--seed 0] [--pretrained FILE]
  train-id bench  --crops CROPS.jsonl [--n 2048] [--threads 6]";

fn pretrained_default() -> Result<PathBuf> {
    let snap = train::data_root()
        .join("cache/hf/hub/models--timm--vit_base_patch14_dinov2.lvd142m/snapshots");
    let rd = std::fs::read_dir(&snap).with_context(|| {
        format!(
            "no pretrained DINOv2 under {} (pass --pretrained)",
            snap.display()
        )
    })?;
    for e in rd.flatten() {
        let p = e.path().join("model.safetensors");
        if p.is_file() {
            return Ok(p);
        }
    }
    bail!("no model.safetensors under {}", snap.display())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        bail!("{USAGE}")
    };
    let mut kv = HashMap::new();
    let mut it = rest.iter();
    while let Some(k) = it.next() {
        let k = k
            .strip_prefix("--")
            .with_context(|| format!("unexpected {k:?}\n{USAGE}"))?;
        kv.insert(
            k.to_owned(),
            it.next()
                .with_context(|| format!("--{k} needs a value"))?
                .clone(),
        );
    }
    let need = |k: &str| {
        kv.get(k)
            .cloned()
            .with_context(|| format!("--{k} is required\n{USAGE}"))
    };
    let num = |k: &str, d: u64| -> Result<u64> {
        kv.get(k)
            .map_or(Ok(d), |v| v.parse().with_context(|| format!("--{k} {v}")))
    };
    let threads = num("threads", 6)? as usize;
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build_global()?;
    let opts = |out: PathBuf| -> Result<train::Opts> {
        let calico_target_cap = kv
            .get("calico-target-cap")
            .map(|s| s.parse::<f64>().context("--calico-target-cap"))
            .transpose()?;
        anyhow::ensure!(
            calico_target_cap.is_none_or(|p| (0.0..=1.0).contains(&p)),
            "--calico-target-cap must be a probability in [0, 1]"
        );
        Ok(train::Opts {
            calico_target_cap,
            crops: PathBuf::from(need("crops")?),
            out,
            pretrained: kv
                .get("pretrained")
                .map_or_else(pretrained_default, |p| Ok(PathBuf::from(p)))?,
            seed: num("seed", 0)?,
            epochs: num("epochs", 10)? as usize,
            samples: num("samples", 12288)? as usize,
        })
    };
    let r = match cmd.as_str() {
        "train" => {
            let name = need("name")?;
            train::train(&opts(common::emmanet_dir().join("runs/id").join(&name))?)?
        }
        "blend" => blend::blend(
            &PathBuf::from(need("base")?),
            &PathBuf::from(need("second")?),
            &PathBuf::from(need("crops")?),
            &common::emmanet_dir().join("runs/id").join(need("name")?),
        )?,
        "export" => export::export(
            &PathBuf::from(need("run")?),
            &need("name")?,
            kv.get("share-from").map(std::path::Path::new),
        )?,
        "equiv" => export::equiv(&opts(PathBuf::from(need("out")?))?)?,
        "bench" => train::bench(&opts(PathBuf::new())?, num("n", 2048)? as usize)?,
        _ => bail!("{USAGE}"),
    };
    println!("{}", serde_json::to_string_pretty(&r)?);
    Ok(())
}
