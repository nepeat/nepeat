#![forbid(unsafe_code)]
//! train-det: emmanet's detector (YOLO11m, classes animal / cat) trained in Rust on tch
//! (libtorch) with ultralytics 8.4.51's detection recipe as det_v2 ran it.
//!
//!   train-det parity [--weights data/weights/det_v2.pt] [--graphs data/onnx] [--cuda]
//!       eval-mode forward of the checkpoint vs the ONNX graph on the fixture det inputs

mod data;
mod export;
mod golden;
mod lists;
mod loss;
mod model;
mod parity;
mod schedule;
mod train;

use anyhow::{Context, Result, bail};
use std::collections::HashMap;
use std::path::PathBuf;
use tch::Device;

const USAGE: &str = "usage:
  train-det train --name NAME [--seed N] [--channels-last]
  train-det bench-step [--batch 16] [--iters 40] [--channels-last]
  train-det export --checkpoint FILE --name NAME
  train-det parity [--weights PT] [--graphs DIR] [--cuda]
  train-det golden --what forward      (NVIDIA_TF32_OVERRIDE=0: the goldens were made with TF32 off)";

struct Args {
    kv: HashMap<String, String>,
    flags: Vec<String>,
}

impl Args {
    fn parse(rest: &[String]) -> Result<Args> {
        let mut kv = HashMap::new();
        let mut flags = vec![];
        let mut it = rest.iter().peekable();
        while let Some(k) = it.next() {
            let k = k
                .strip_prefix("--")
                .with_context(|| format!("unexpected {k:?}\n{USAGE}"))?;
            match it.peek() {
                Some(v) if !v.starts_with("--") => {
                    kv.insert(k.to_owned(), (*v).clone());
                    it.next();
                }
                _ => flags.push(k.to_owned()),
            }
        }
        Ok(Args { kv, flags })
    }
    fn path(&self, k: &str, default: PathBuf) -> PathBuf {
        self.kv.get(k).map_or(default, PathBuf::from)
    }
    fn num<T: std::str::FromStr>(&self, k: &str, d: T) -> Result<T> {
        match self.kv.get(k) {
            None => Ok(d),
            Some(v) => v
                .parse()
                .map_err(|_| anyhow::anyhow!("--{k}: bad value {v:?}")),
        }
    }
    fn flag(&self, k: &str) -> bool {
        self.flags.iter().any(|f| f == k)
    }
}

fn device(cuda: bool) -> Device {
    if cuda && tch::Cuda::is_available() {
        Device::Cuda(0)
    } else {
        Device::Cpu
    }
}

/// An ultralytics checkpoint's model (the "model" entry; strip_optimizer stores it in fp16) or a
/// safetensors state dict, as f32 host tensors by ultralytics name: the state dict only (the
/// pickled module also holds plain tensor attributes: stride, Detect's anchors / strides).
pub fn load_state(
    p: &std::path::Path,
) -> Result<std::collections::BTreeMap<String, common::HostTensor>> {
    let all = if p.extension().is_some_and(|e| e == "safetensors") {
        common::read_safetensors(p)?.0
    } else {
        common::read_pt(p, Some("model"))?
    };
    let state_key = |k: &str| {
        k.starts_with("model.")
            && [
                ".weight",
                ".bias",
                ".running_mean",
                ".running_var",
                ".num_batches_tracked",
            ]
            .iter()
            .any(|s| k.ends_with(s))
    };
    Ok(all.into_iter().filter(|(k, _)| state_key(k)).collect())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        bail!("{USAGE}")
    };
    let a = Args::parse(rest)?;
    let data = common::data_dir();
    let r = match cmd.as_str() {
        "parity" => {
            let w = a.path("weights", data.join("weights/det_v2.pt"));
            let m = model::Yolo::from_state(&load_state(&w)?, device(a.flag("cuda")))?;
            parity::run(&m, &a.path("graphs", data.join("onnx")))?
        }
        "train" => {
            let name = a.kv.get("name").context("--name is required")?;
            let o = train::Opts {
                weights: a.path("weights", data.join("weights/det_v1.pt")),
                train_list: a.path(
                    "train",
                    common::emmanet_dir().join("runs/det/v2_data/train.txt"),
                ),
                out: common::emmanet_dir()
                    .join("runs/det")
                    .join(format!("rs-{name}")),
                epochs: a.num("epochs", train::EPOCHS)?,
                batch: a.num("batch", train::BATCH)?,
                workers: a.num("workers", 8)?,
                seed: a.num("seed", 0)? as u64,
                max_iters: a.kv.get("max-iters").map(|v| v.parse()).transpose()?,
                amp: !a.flag("fp32"),
                channels_last: a.flag("channels-last"),
            };
            train::train(&o)?
        }
        "export" => export::export(
            &a.path("checkpoint", PathBuf::new()),
            a.kv.get("name").context("--name is required")?,
        )?,
        "to-safetensors" => {
            let w = a.path("weights", data.join("weights/det_v2.pt"));
            let out = a.path("out", PathBuf::new());
            common::write_safetensors(&out, &load_state(&w)?, Default::default())?;
            serde_json::json!({"from": w, "to": out})
        }
        "lists" => lists::split_lists(
            &a.path("dataset", data.join("datasets/v2")),
            &a.path("out", common::scratch_dir().join("det_lists")),
        )?,
        "bench-data" => train::bench_data(
            &a.path(
                "train",
                common::emmanet_dir().join("runs/det/v2_data/train.txt"),
            ),
            a.num("batches", 32)?,
            a.num("workers", 8)?,
            a.num("batch", train::BATCH)?,
        )?,
        "bench-step" => train::bench_step(
            &a.path("weights", data.join("weights/det_v1.pt")),
            &a.path(
                "train",
                common::emmanet_dir().join("runs/det/v2_data/train.txt"),
            ),
            a.num("batch", train::BATCH)?,
            a.num("iters", 30)?,
            a.flag("channels-last"),
        )?,
        "golden" => match a.kv.get("what").map(String::as_str) {
            Some("forward") => golden::forward(device(true))?,
            Some("loss") => golden::loss(device(true))?,
            Some("schedule") => golden::schedule()?,
            Some("augment") => golden::augment()?,
            Some("optim") => golden::optim(device(true))?,
            Some("hsv-tables") => golden::hsv_tables(&a.path("dir", PathBuf::from(".")))?,
            w => bail!("golden --what forward|...: {w:?}"),
        },
        _ => bail!("{USAGE}"),
    };
    println!("{}", serde_json::to_string_pretty(&r)?);
    Ok(())
}
