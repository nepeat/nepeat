//! Candidate export: the trained weights written into a COPY of the shipped identity graph
//! (onnx-patch, same-length initializer overwrite) with its own spec.json carrying the new
//! threshold, checked against the tch model on the identity fixture crops. data/onnx is only read.

use crate::model::Model;
use crate::train::{self, Opts, data_root, to_input};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::path::Path;

const BASE: &str = "id_v2b.onnx";

/// Clone a compatible graph, then overwrite only differing 128 KiB records. Reading back
/// the clone for comparison also works if the reference changes during the export.
fn write_graph(path: &Path, bytes: &[u8], reference: &Path) -> Result<usize> {
    use std::{fs::File, io::Write, os::unix::fs::FileExt};
    let mut dest = File::options()
        .create_new(true)
        .read(true)
        .write(true)
        .open(path)?;
    let cloned = File::open(reference)
        .ok()
        .filter(|f| f.metadata().is_ok_and(|m| m.len() == bytes.len() as u64))
        .is_some_and(|f| rustix::fs::ioctl_ficlone(&dest, &f).is_ok());
    if !cloned {
        dest.write_all(bytes)?;
        return Ok(0);
    }
    let mut buffer = vec![0; 128 * 1024];
    let mut offset = 0;
    let mut shared = 0;
    for chunk in bytes.chunks(buffer.len()) {
        let old = &mut buffer[..chunk.len()];
        dest.read_exact_at(old, offset)?;
        if old == chunk {
            shared += chunk.len();
        } else {
            dest.write_all_at(chunk, offset)?;
        }
        offset += chunk.len() as u64;
    }
    Ok(shared)
}

pub fn export(run: &Path, name: &str, share_from: Option<&Path>) -> Result<Value> {
    ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)),
        "bad candidate name {name:?}"
    );
    let root = data_root();
    let onnx = root.join("onnx");
    let reference = match share_from {
        Some(dir) => Some(emmanet_rt::spec::Spec::load(dir)?),
        None => emmanet_rt::spec::Spec::load(&root.join("onnx-live")).ok(),
    };
    let parent = root.join("onnx-candidates");
    std::fs::create_dir_all(&parent)?;
    let destination = parent.join(name);
    if destination.exists() {
        ensure!(
            destination.symlink_metadata()?.is_dir(),
            "candidate path is not a directory"
        );
        let previous: Value =
            serde_json::from_slice(&std::fs::read(destination.join("spec.json"))?)?;
        ensure!(
            previous["candidate"]["name"] == name && previous["candidate"]["base_graph"] == BASE,
            "existing directory is not this identity candidate"
        );
    }
    // Build and validate beside the candidate so relative model links resolve normally.
    let stage = tempfile::tempdir_in(&parent)?;
    let cand = stage.path();
    let ckp = run.join("model.safetensors");
    let ck = onnx_patch::load_ck("id", &ckp)?;
    let thr = *ck
        .scalars
        .get("threshold")
        .context("no threshold in the checkpoint metadata")?;
    let t = *ck
        .scalars
        .get("T")
        .context("no T in the checkpoint metadata")?;
    // the initializer plan is discovered once from the shipped graph and its own checkpoint
    let plan_path = root.join("tmp/rust-train/plan_id.json");
    if !plan_path.exists() {
        std::fs::create_dir_all(plan_path.parent().context("plan dir")?)?;
        onnx_patch::plan(
            "id",
            &onnx.join(BASE),
            &root.join("weights/id_v2b.pt"),
            &plan_path,
        )?;
    }
    let plan = onnx_patch::read_plan(&plan_path)?;
    let mut bytes = std::fs::read(onnx.join(BASE)).with_context(|| format!("reading {BASE}"))?;
    let n = onnx_patch::patch_bytes(&mut bytes, &plan, &ck)?;
    let file = format!("id_{name}.onnx");
    let base_path = onnx.join(BASE);
    let reference32 = reference.as_ref().map(|s| &s.id.onnx).unwrap_or(&base_path);
    let shared32 = write_graph(&cand.join(&file), &bytes, reference32)
        .with_context(|| format!("writing {file}"))?;
    // spec: the shipped one with this graph, threshold and calibration
    let mut spec: Value = serde_json::from_slice(&std::fs::read(onnx.join("spec.json"))?)
        .context("parsing spec.json")?;
    let fp16_file = format!("id_{name}_fp16.onnx");
    // Both templates use the same initializer names. The FP16 graph keeps FP32 I/O.
    let fp16_base = spec
        .pointer("/identity/onnx_fp16_alternative/file")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let mut shared16 = 0;
    let fp16_size = if let Some(base) = &fp16_base {
        let mut half = std::fs::read(onnx.join(base))?;
        onnx_patch::patch_bytes(&mut half, &plan, &ck)?;
        let base_path = onnx.join(base);
        let reference16 = reference
            .as_ref()
            .and_then(|s| s.id.onnx_fp16.as_ref())
            .filter(|p| p.is_file())
            .unwrap_or(&base_path);
        shared16 = write_graph(&cand.join(&fp16_file), &half, reference16)?;
        Some(half.len())
    } else {
        None
    };
    let scal = |k: &str| {
        ck.t.get(k)
            .and_then(|x| x.data.first().copied())
            .map(f64::from)
    };
    let id = spec
        .get_mut("identity")
        .and_then(Value::as_object_mut)
        .context("spec.json: identity")?;
    id.insert("onnx".into(), json!(file));
    id.insert("emma_threshold".into(), json!(thr));
    id.insert(
        "threshold_source".into(),
        json!(format!(
            "train-id run {}: calibration.json (T and threshold chosen on val)",
            run.display()
        )),
    );
    id.insert("calibration_baked".into(), json!({"T": t, "scale": scal("scale"), "bias": scal("bias"), "note": "informative only: these are inside the graph"}));
    if fp16_base.is_some() {
        let alt = &mut id["onnx_fp16_alternative"];
        alt["file"] = json!(fp16_file);
        alt["note"] = json!("FP16 weights from this candidate, with FP32 inputs and scores");
    }
    if let Some(files) = spec.get_mut("files").and_then(Value::as_object_mut) {
        let mut entry = files.remove(BASE).unwrap_or(json!({}));
        entry["bytes"] = json!(bytes.len());
        files.insert(file.clone(), entry);
        if let (Some(base), Some(size)) = (&fp16_base, fp16_size) {
            let mut entry = files.remove(base).unwrap_or(json!({}));
            entry["bytes"] = json!(size);
            files.insert(fp16_file.clone(), entry);
        }
        // the other graphs are the shipped ones (relative links, nothing copied)
        for f in files.keys().filter(|f| **f != file && **f != fp16_file) {
            let link = cand.join(f);
            if link.symlink_metadata().is_err() {
                std::os::unix::fs::symlink(Path::new("../../onnx").join(f), &link)
                    .with_context(|| format!("linking {f}"))?;
            }
        }
    }
    spec["candidate"] = json!({"name": name, "run": run, "base_graph": BASE, "patched_initializers": n, "checkpoint": ckp});
    std::fs::write(cand.join("spec.json"), serde_json::to_string_pretty(&spec)?)?;
    std::fs::copy(run.join("calibration.json"), cand.join("calibration.json"))
        .context("copying calibration.json")?;
    let check = check_graph(cand, &ckp, t, fp16_size.is_some())?;
    if destination.exists() {
        // Rename replaces stale symlinks without following them. Publish the spec last.
        for entry in std::fs::read_dir(cand)? {
            let entry = entry?;
            if entry.file_name() != "spec.json" {
                std::fs::rename(entry.path(), destination.join(entry.file_name()))?;
            }
        }
        std::fs::rename(cand.join("spec.json"), destination.join("spec.json"))?;
    } else {
        std::fs::rename(cand, &destination)?;
    }
    Ok(
        json!({"candidate": destination, "graph": file, "patched_initializers": n, "threshold": thr, "T": t, "fixture_check": check, "matching_clone_bytes": {"fp32": shared32, "fp16": shared16}}),
    )
}

/// fp32 scores of the identity fixture crops: the tch model (sigmoid(logit / T)) vs the patched
/// graph on ONNX Runtime's CPU EP.
fn check_graph(cand: &Path, ckp: &Path, t: f64, fp16: bool) -> Result<Value> {
    let crops = common::load_crops()?;
    let x: Vec<f32> = crops.iter().flat_map(|c| c.chw.iter().copied()).collect();
    let (state, _) = common::read_safetensors(ckp)?;
    let dev = if tch::Cuda::is_available() {
        tch::Device::Cuda(0)
    } else {
        tch::Device::Cpu
    };
    let model = Model::from_state(&state, dev)?;
    let xt = tch::Tensor::f_from_slice(&x)?
        .f_reshape([crops.len() as i64, 3, 224, 224])?
        .f_to_device(dev)?;
    let lg: Vec<f32> = {
        let _g = tch::no_grad_guard();
        Vec::<f32>::try_from(&model.forward(&xt, false)?)?
    };
    let want: Vec<f32> = lg
        .iter()
        .map(|&l| (1.0 / (1.0 + (-(l as f64) / t).exp())) as f32)
        .collect();
    let opts = emmanet_rt::pipeline::options(emmanet_rt::engine::Device::Cpu);
    let mut m = emmanet_rt::Models::load_with(cand, None, &opts, false, false)?;
    let got = m.score_tensor(x.clone(), crops.len())?;
    ensure!(
        got.iter().chain(&want).all(|s| s.is_finite()),
        "nonfinite identity fixture score"
    );
    drop(m);
    let d = got
        .iter()
        .zip(&want)
        .map(|(a, b)| (a - b).abs() as f64)
        .fold(0.0, f64::max);
    if d > 1e-4 {
        bail!("patched graph differs from the trained model by {d} on the fixture crops");
    }
    let mut check = json!({"crops": crops.len(), "max_abs_diff_vs_tch_fp32": d});
    if fp16 {
        let choice = emmanet_rt::pipeline::Choice {
            id_fp16: true,
            ..Default::default()
        };
        let mut half = emmanet_rt::Models::load_choice(cand, None, &opts, &choice)?;
        let scores = half.score_tensor(x, crops.len())?;
        ensure!(
            scores.len() == got.len() && scores.iter().all(|s| s.is_finite()),
            "invalid FP16 identity fixture scores"
        );
        let delta = scores
            .iter()
            .zip(&got)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        ensure!(
            delta <= 0.01,
            "FP16 identity fixture score differs from FP32 by {delta}"
        );
        check["fp16_max_abs_diff_vs_onnx_fp32"] = json!(delta);
    }
    Ok(check)
}

/// The cheap equivalence proof against train_id.py (rust/reference/ref_train_id.py reads this):
/// soft targets and sampler weights on the whole crop list, and, for one real batch (the first
/// 64 train crops, eval transform, no augmentation) from the same initial weights, the losses
/// of three optimiser steps in fp32 and in mixed precision.
pub fn equiv(o: &Opts) -> Result<Value> {
    use crate::data;
    std::fs::create_dir_all(&o.out)?;
    let train::Prepared {
        mut model,
        tr,
        va,
        info,
        ..
    } = train::prepare(o)?;
    train::write_targets(&o.out.join("targets.jsonl"), &tr, &va)?;
    let mut trw = tr.clone();
    trw.extend((0..2000).map(data::empty_row));
    let w = data::sampler_weights(&trw);
    let lines: Vec<String> = trw
        .iter()
        .zip(&w)
        .map(|(r, x)| {
            json!({"path": r.path, "group": r.group, "bucket": r.bucket, "weight": x}).to_string()
        })
        .collect();
    std::fs::write(o.out.join("weights.jsonl"), lines.join("\n") + "\n")?;
    train::init_protos(&mut model, &tr, o.seed)?;
    let init = model.state(1.0)?;
    common::write_safetensors(&o.out.join("init.safetensors"), &init, Default::default())?;
    let root = data_root();
    let rows: Vec<&data::Row> = tr.iter().take(train::BATCH).collect();
    let mut px = vec![];
    for r in &rows {
        px.extend(crate::img::eval_pixels(&crate::img::load_jpeg(&root.join(&r.path))?).data);
    }
    let dev = model.dev;
    drop(model);
    let x = to_input(&px, rows.len(), dev)?;
    let ys: Vec<f32> = rows.iter().map(|r| r.target as f32).collect();
    let y = tch::Tensor::f_from_slice(&ys)?.f_to_device(dev)?;
    let mut st = std::collections::BTreeMap::new();
    st.insert("x".to_string(), crate::model::to_host(&x)?);
    st.insert("y".to_string(), crate::model::to_host(&y)?);
    common::write_safetensors(&o.out.join("batch.safetensors"), &st, Default::default())?;
    std::fs::write(
        o.out.join("batch_paths.txt"),
        rows.iter()
            .map(|r| r.path.as_str())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )?;
    let steps_per_epoch = o.samples / train::BATCH;
    let (steps, warm) = (o.epochs * steps_per_epoch, (steps_per_epoch / 2).max(1));
    let mut res = serde_json::Map::new();
    let mut logits = serde_json::Map::new();
    for (mode, mixed) in [("fp32", false), ("mixed_bf16", true)] {
        let m = Model::from_state(&init, dev)?;
        let lg: Vec<f32> = {
            let _g = tch::no_grad_guard();
            Vec::<f32>::try_from(&m.forward(&x, mixed)?)?
        };
        logits.insert(mode.into(), json!(lg));
        let mut opt = train::optimizer(&m)?;
        let vars = opt.trainable_variables();
        let mut losses = vec![];
        for s in 0..3 {
            train::set_lr(&mut opt, train::lr_factor(s, steps, warm));
            losses.push(train::step(&m, &mut opt, &vars, &x, &y, mixed)?.f_double_value(&[])?);
        }
        res.insert(mode.into(), json!(losses));
    }
    let out = json!({"prepare": info, "batch": rows.len(), "lr_steps": steps, "lr_warm": warm, "losses": res, "init_logits": logits,
        "bucket_shares": data::bucket_shares(&trw, &w)});
    std::fs::write(
        o.out.join("equiv.json"),
        serde_json::to_string_pretty(&out)?,
    )?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_export_only_changes_the_new_graph() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let base = dir.path().join("base");
        let dest = dir.path().join("dest");
        let data = vec![6; 300_000];
        std::fs::write(&base, &data)?;
        let mut changed = data.clone();
        changed[130_999] = 99;
        changed[299_999] = 7;
        write_graph(&dest, &changed, &base)?;
        assert_eq!(std::fs::read(&dest)?, changed);
        assert_eq!(std::fs::read(&base)?, data);
        let standalone = dir.path().join("standalone");
        assert_eq!(
            write_graph(&standalone, &changed, &dir.path().join("absent"))?,
            0
        );
        assert_eq!(std::fs::read(standalone)?, changed);
        Ok(())
    }
}
