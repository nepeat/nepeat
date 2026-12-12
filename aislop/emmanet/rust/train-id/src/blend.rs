//! Average two aligned identity checkpoints, then calibrate the result on the second run's
//! validation targets. The output uses the ordinary single-head exporter and scorer.
use crate::{calib, data, img, model, train};
use anyhow::{Context, Result, ensure};
use rustix::fs::{CWD, RenameFlags, renameat_with};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, path::Path};

fn validation_targets(run: &Path) -> Result<HashMap<String, (String, f64)>> {
    let mut targets = HashMap::new();
    for line in fs::read_to_string(run.join("targets.jsonl"))?.lines() {
        let row: Value = serde_json::from_str(line)?;
        if row["split"] == "val" {
            let path = row["path"].as_str().context("missing validation path")?;
            let bucket = row["bucket"]
                .as_str()
                .context("missing validation bucket")?;
            let target = row["target"]
                .as_f64()
                .context("missing validation target")?;
            ensure!((0.0..=1.0).contains(&target), "invalid target for {path}");
            ensure!(
                targets
                    .insert(path.into(), (bucket.into(), target))
                    .is_none(),
                "duplicate validation path {path}"
            );
        }
    }
    Ok(targets)
}

pub fn blend(base: &Path, second: &Path, crops: &Path, out: &Path) -> Result<Value> {
    ensure!(!out.try_exists()?, "output {} exists", out.display());
    let mut target_map = validation_targets(second)?;
    let rows: Vec<_> = data::read_crops(crops)?
        .into_iter()
        .filter(|r| r.split == "val")
        .collect();
    ensure!(
        rows.iter().any(|r| r.is_emma) && rows.iter().any(|r| !r.is_emma),
        "validation requires both Emma and other cats"
    );
    let targets = rows
        .iter()
        .map(|r| {
            let (bucket, target) = target_map
                .remove(&r.path)
                .with_context(|| format!("missing validation target {}", r.path))?;
            ensure!(
                bucket == r.bucket,
                "validation bucket differs for {}",
                r.path
            );
            Ok(target)
        })
        .collect::<Result<Vec<_>>>()?;
    ensure!(
        target_map.is_empty(),
        "validation manifest omits second-parent targets"
    );

    let (mut state, mut meta) = common::read_safetensors(&base.join("model.safetensors"))?;
    let (other, other_meta) = common::read_safetensors(&second.join("model.safetensors"))?;
    ensure!(
        meta.get("seed").is_some() && meta.get("seed") == other_meta.get("seed"),
        "parent seeds differ or are missing"
    );
    for m in [&meta, &other_meta] {
        ensure!(
            m.get("backbone").map(String::as_str) == Some(train::BACKBONE),
            "incompatible backbone"
        );
    }
    ensure!(state.keys().eq(other.keys()), "checkpoint keys differ");
    for (name, tensor) in other {
        let dst = state.get_mut(&name).context("missing tensor")?;
        ensure!(
            dst.shape == tensor.shape && dst.data.len() == tensor.data.len(),
            "shape mismatch for {name}"
        );
        if name == "temperature" {
            continue; // fitted below
        }
        if model::group(&name).is_none() {
            ensure!(dst.data == tensor.data, "frozen weights differ for {name}");
            continue;
        }
        for (x, y) in dst.data.iter_mut().zip(tensor.data) {
            *x = (*x + y) * 0.5;
        }
    }
    let model = model::Model::from_state(&state, tch::Device::Cuda(0))?;
    let (logits, _) = train::eval_pass(
        &model,
        &train::data_root(),
        &rows.iter().collect::<Vec<_>>(),
        false,
        None,
    )?;
    let t = calib::fit_temperature(&logits, &targets, &data::bucket_weights(&rows));
    let scores = logits
        .iter()
        .map(|&x| calib::score(x, t))
        .collect::<Vec<_>>();
    let labels = rows
        .iter()
        .map(|r| (r.is_emma, r.bucket))
        .collect::<Vec<_>>();
    let threshold = calib::choose_threshold(&scores, &labels, train::TARGET_RECALL);
    let temperature = &mut state
        .get_mut("temperature")
        .context("missing temperature")?
        .data;
    ensure!(temperature.len() == 1, "invalid temperature shape");
    temperature[0] = t as f32;
    meta.retain(|k, _| matches!(k.as_str(), "seed" | "backbone"));
    meta.insert(
        "recipe".into(),
        "equal mean of two same-seed checkpoints".into(),
    );
    meta.insert("T".into(), t.to_string());
    meta.insert("threshold".into(), threshold.to_string());
    let cal = json!({"T": t, "threshold": threshold, "backbone": train::BACKBONE, "img_size": img::SIZE,
        "selected_on": "val", "checkpoint": out.join("model.safetensors"), "parents": [base, second],
        "parent_weights": [0.5, 0.5], "validation_rows": rows.len(), "crops": crops});
    let staging = tempfile::tempdir_in(out.parent().context("no output parent")?)?;
    common::write_safetensors(&staging.path().join("model.safetensors"), &state, meta)?;
    fs::write(
        staging.path().join("calibration.json"),
        serde_json::to_vec_pretty(&cal)?,
    )?;
    renameat_with(CWD, staging.path(), CWD, out, RenameFlags::NOREPLACE)?;
    Ok(cal)
}
