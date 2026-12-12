#![forbid(unsafe_code)]
//! foolers: find cats that the emma identity model mistakes for Emma, as a dataset.
//!
//!   foolers openverse --out DIR --queries FILE [--search-only] [--workers 8]
//!   foolers tenor --out DIR --queries FILE [--frames 4] [--workers 4]
//!   foolers v2-scores --out FILE [--crops datasets/v2/id/crops.jsonl]
//!   foolers detect --items F1,F2 --out FILE
//!   foolers boxes --items F1,F2 --dets FILE --out FILE
//!   foolers sheet --input FILE --out PREFIX [--take N] [--skip N] [--sample --seed S] [--where k=v,..]
//!                 [--keys FILE] [--min-score X] [--max-score X] [--per 48] [--cols 8] [--size 200] [--caption k,..] [--title T]
//!   foolers variants --input FILE --out FILE
//!   foolers manifest --items F1,F2 --boxes FILE --tags FILE --out FILE --splits FILE --stats FILE [--v2 FILE] [--variants FILE]
//!   foolers v3 [--out datasets/v3] [--v2 datasets/v2/id/crops.jsonl] [--manifest manifests/public_foolers.jsonl]
//!              [--splits manifests/public_foolers_split.json]        identity dataset v3 (src/v3.rs)
//!   foolers v3-report --arms FILE --out FILE [--crops datasets/v3/id/crops.jsonl]   fooler_test of scored models
//!   foolers dark-probe --out DIR [--dataset datasets/v2]      dark / blurred / synthetic probe crops (src/probe.rs)
//!
//! common: --data ROOT (default $EMMANET_DATA or emmanet/data), --models DIR (default ROOT/onnx),
//! --id-fp16, --batch N, --threads N, --gpu-mem MIB (ORT arena cap per session, default 1536).
//! Relative paths are relative to the data root.

mod http;
mod manifest;
mod openverse;
mod probe;
mod score;
mod sheet;
mod tenor;
mod util;
mod v3;

use anyhow::{Context, Result, bail};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    time::Duration,
};

const USAGE: &str = "usage: foolers <openverse|tenor|v2-scores|detect|boxes|sheet|variants|manifest|v3|v3-report|dark-probe> [options] (see src/main.rs)";
const FLAGS: [&str; 4] = ["--search-only", "--sample", "--help", "--id-fp16"];

#[derive(Default)]
struct Args {
    kv: HashMap<String, String>,
    flags: Vec<String>,
}

impl Args {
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
                bail!("unexpected argument {s:?}\n{USAGE}");
            }
        }
        Ok(a)
    }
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
    fn path(&self, root: &Path, k: &str) -> Result<PathBuf> {
        Ok(util::resolve(root, self.need(k)?))
    }
    fn paths(&self, root: &Path, k: &str) -> Result<Vec<PathBuf>> {
        Ok(self
            .need(k)?
            .split(',')
            .filter(|s| !s.is_empty())
            .map(|s| util::resolve(root, s))
            .collect())
    }
    fn threads(&self) -> Result<usize> {
        let n = std::thread::available_parallelism().map_or(8, |n| n.get());
        self.num("threads", n.saturating_sub(4).clamp(1, 16))
    }
    fn models(&self, root: &Path) -> PathBuf {
        self.get("models")
            .map_or_else(|| root.join("onnx"), PathBuf::from)
    }
    fn load(&self, root: &Path) -> Result<emmanet_rt::Models> {
        score::load(
            &self.models(root),
            self.num("gpu-mem", 1536)?,
            self.flag("--id-fp16"),
        )
    }
}

fn queries(path: &Path) -> Result<Vec<String>> {
    let t = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    Ok(t.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(str::to_owned)
        .collect())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((cmd, rest)) = args.split_first() else {
        bail!("{USAGE}")
    };
    let a = Args::parse(rest)?;
    if a.flag("--help") {
        println!("{USAGE}");
        return Ok(());
    }
    let root = emmanet_eval::data::data_root(a.get("data").map(Path::new))?;
    match cmd.as_str() {
        "openverse" => {
            // anonymous limit 100/min: one request start per 0.8 s on the API host
            let c = http::Client::new(4, &[("api.openverse.org", Duration::from_millis(800))]);
            let out = a.path(&root, "out")?;
            let qs = queries(&a.path(&root, "queries")?)?;
            openverse::run(
                &c,
                &openverse::Opts {
                    root: &root,
                    out: &out,
                    queries: &qs,
                    workers: a.num("workers", 8)?,
                    search_only: a.flag("--search-only"),
                },
            )
        }
        "tenor" => {
            let c = http::Client::new(2, &[("tenor.com", Duration::from_millis(1500))]);
            let out = a.path(&root, "out")?;
            let qs = queries(&a.path(&root, "queries")?)?;
            tenor::run(
                &c,
                &tenor::Opts {
                    root: &root,
                    out: &out,
                    queries: &qs,
                    frames: a.num("frames", 4)?,
                    workers: a.num("workers", 4)?,
                },
            )
        }
        "v2-scores" => {
            let crops = util::resolve(
                &root,
                a.get("crops").unwrap_or("datasets/v2/id/crops.jsonl"),
            );
            let mut m = a.load(&root)?;
            score::v2(
                &root,
                &mut m,
                &crops,
                &a.path(&root, "out")?,
                a.num("batch", 32)?,
                a.threads()?,
            )
        }
        "detect" => {
            let mut m = a.load(&root)?;
            score::detect(
                &root,
                &mut m,
                &a.paths(&root, "items")?,
                &a.path(&root, "out")?,
                a.num("batch", 8)?,
                a.threads()?,
            )
        }
        "boxes" => manifest::boxes(
            &a.paths(&root, "items")?,
            &a.path(&root, "dets")?,
            &a.path(&root, "out")?,
        ),
        "sheet" => {
            let spec = emmanet_rt::spec::Spec::load(&a.models(&root))?;
            let mut rows = emmanet_eval::data::read_jsonl(&a.path(&root, "input")?)?;
            if let Some(w) = a.get("where") {
                let conds: Vec<(&str, &str)> =
                    w.split(',').filter_map(|c| c.split_once('=')).collect();
                rows.retain(|r| {
                    conds.iter().all(|(k, v)| {
                        r.get(*k).is_some_and(|x| {
                            x.as_str().map_or_else(|| x.to_string(), str::to_owned) == *v
                        })
                    })
                });
            }
            if let Some(kf) = a.get("keys") {
                let t = std::fs::read_to_string(util::resolve(&root, kf))
                    .with_context(|| format!("reading {kf}"))?;
                let keys: HashSet<&str> =
                    t.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
                rows.retain(|r| util::get_str(r, "key").is_some_and(|k| keys.contains(k)));
            }
            let (lo, hi) = (a.num("min-score", f64::MIN)?, a.num("max-score", f64::MAX)?);
            rows.retain(|r| util::get_f64(r, "score").is_some_and(|s| s >= lo && s <= hi));
            let sel = sheet::Select {
                skip: a.num("skip", 0)?,
                take: a.num("take", 48)?,
                sample: a.flag("--sample"),
                seed: a.get("seed").unwrap_or("0").to_owned(),
                per: a.num("per", 48)?,
                cols: a.num("cols", 8)?,
                size: a.num("size", 200)?,
                caption_keys: a
                    .get("caption")
                    .map(|s| s.split(',').map(str::to_owned).collect())
                    .unwrap_or_default(),
                title: a.get("title").unwrap_or("").to_owned(),
            };
            let n = sheet::sheets(&root, &spec, &rows, &sel, &a.path(&root, "out")?)?;
            eprintln!("[foolers] sheet: {n} tiles");
            Ok(())
        }
        "variants" => {
            let mut m = a.load(&root)?;
            score::variants(
                &root,
                &mut m,
                &a.path(&root, "input")?,
                &a.path(&root, "out")?,
            )
        }
        "manifest" => {
            let v2 = a.get("v2").map(|p| util::resolve(&root, p));
            let variants = a.get("variants").map(|p| util::resolve(&root, p));
            manifest::run(&manifest::Opts {
                item_files: &a.paths(&root, "items")?,
                boxes: &a.path(&root, "boxes")?,
                tags: &a.path(&root, "tags")?,
                out: &a.path(&root, "out")?,
                splits: &a.path(&root, "splits")?,
                stats: &a.path(&root, "stats")?,
                v2: v2.as_deref(),
                variants: variants.as_deref(),
            })
        }
        "v3" => {
            let spec = emmanet_rt::spec::Spec::load(&a.models(&root))?;
            let p = |k: &str, d: &str| util::resolve(&root, a.get(k).unwrap_or(d));
            v3::build(&v3::BuildOpts {
                root: &root,
                v2: &p("v2", "datasets/v2/id/crops.jsonl"),
                manifest: &p("manifest", "manifests/public_foolers.jsonl"),
                splits: &p("splits", "manifests/public_foolers_split.json"),
                out: &p("out", "datasets/v3"),
                id: &spec.id,
            })
        }
        "dark-probe" => probe::build(
            &root,
            &util::resolve(&root, a.get("dataset").unwrap_or("datasets/v2")),
            &a.path(&root, "out")?,
        ),
        "v3-report" => {
            let crops = util::resolve(
                &root,
                a.get("crops").unwrap_or("datasets/v3/id/crops.jsonl"),
            );
            let arms = v3::read_arms(&root, &a.path(&root, "arms")?)?;
            v3::report(&crops, &arms, &a.path(&root, "out")?)
        }
        _ => bail!("unknown command {cmd:?}\n{USAGE}"),
    }
}
