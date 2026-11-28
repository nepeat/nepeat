//! train_det.split_lists: the train / val / test image lists of a dataset from its CURRENT
//! manifests (a det image goes to the split its record is in now; images whose record is gone
//! are dropped), with the home-camera oversampling: train images of a source with prefix
//! "protect" are listed 3 times. Lines sorted, as Python writes them.

use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

/// source prefix -> times listed in train
pub const OVERSAMPLE: [(&str, usize); 1] = [("protect", 3)];
pub const SPLITS: [&str; 3] = ["train", "val", "test"];

pub fn split_lists(dataset: &Path, out: &Path) -> Result<Value> {
    let data_root = common::data_dir().canonicalize().context("data root")?;
    let det = dataset
        .join("det")
        .canonicalize()
        .with_context(|| format!("{}/det", dataset.display()))?;
    let mut files: HashMap<String, std::path::PathBuf> = HashMap::new();
    for sp in SPLITS {
        let d = det.join("images").join(sp);
        for e in std::fs::read_dir(&d).with_context(|| format!("reading {}", d.display()))? {
            let p = e?.path();
            let stem = p
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            files.insert(stem, p);
        }
    }
    std::fs::create_dir_all(out).with_context(|| format!("creating {}", out.display()))?;
    let mut seen = HashSet::new();
    let mut moved: BTreeMap<String, usize> = BTreeMap::new();
    let mut counts = serde_json::Map::new();
    for sp in SPLITS {
        let mf = dataset.join("manifests").join(format!("{sp}.jsonl"));
        let mut lines = vec![];
        let mut extra = 0;
        for r in emmanet_eval::data::read_manifest(&mf)? {
            let u = emmanet_eval::data::uid(&data_root, &r.path);
            let Some(f) = files.get(&u) else { continue };
            if !seen.insert(u) {
                continue;
            }
            let from = f
                .parent()
                .and_then(|p| p.file_name())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            if from != sp {
                *moved.entry(format!("{from}->{sp}")).or_default() += 1;
            }
            let n = if sp == "train" {
                OVERSAMPLE
                    .iter()
                    .filter(|(p, _)| r.source.starts_with(p))
                    .map(|&(_, t)| t)
                    .max()
                    .unwrap_or(1)
            } else {
                1
            };
            let s = f.to_string_lossy().into_owned();
            lines.extend(std::iter::repeat_n(s, n));
            extra += n - 1;
        }
        lines.sort();
        std::fs::write(out.join(format!("{sp}.txt")), lines.join("\n") + "\n")?;
        counts.insert(
            sp.into(),
            json!({"images": lines.len() - extra, "repeats": extra}),
        );
    }
    Ok(
        json!({"out": out, "splits": counts, "moved_vs_det_dirs": moved, "dropped": files.len() - seen.len()}),
    )
}
