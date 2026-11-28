//! Candidate export: trained weights written into a COPY of the shipped detector graph
//! (onnx-patch's same-length initializer overwrite, BatchNorm folded as the exporter did) with
//! its own spec.json, checked against the tch model on the fixture det inputs. data/onnx is only
//! read; an existing candidate directory is only reused when train-det wrote it.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::path::Path;

const BASE: &str = "det_v2.onnx";

pub fn export(ckpt: &Path, name: &str) -> Result<Value> {
    ensure!(
        !name.is_empty()
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)),
        "bad candidate name {name:?}"
    );
    let root = common::data_dir();
    let onnx = root.join("onnx");
    let cand = root.join("onnx-candidates").join(name);
    if cand.exists() {
        let spec: Value = std::fs::read(cand.join("spec.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        if spec["candidate"]["writer"] != "train-det" {
            bail!(
                "{} exists and was not written by train-det: refusing to touch it",
                cand.display()
            );
        }
    }
    std::fs::create_dir_all(&cand).with_context(|| format!("creating {}", cand.display()))?;
    let plan_path = common::scratch_dir().join("plan_det_v2.json");
    if !plan_path.exists() {
        onnx_patch::plan(
            "det",
            &onnx.join(BASE),
            &root.join("weights/det_v2.pt"),
            &plan_path,
        )?;
    }
    let plan = onnx_patch::read_plan(&plan_path)?;
    let mut state = crate::load_state(ckpt)?;
    // -0.0 -> +0.0: the exporter's BatchNorm fold (a matmul) never produces negative zeros
    for t in state.values_mut() {
        for v in &mut t.data {
            *v += 0.0;
        }
    }
    let ck = onnx_patch::Ck {
        t: state.clone(),
        scalars: Default::default(),
    };
    let base_bytes = std::fs::read(onnx.join(BASE)).with_context(|| format!("reading {BASE}"))?;
    let mut bytes = base_bytes.clone();
    let n = onnx_patch::patch_bytes(&mut bytes, &plan, &ck)?;
    let changed = bytes
        .iter()
        .zip(&base_bytes)
        .filter(|(a, b)| a != b)
        .count();
    let file = format!("det_{name}.onnx");
    std::fs::write(cand.join(&file), &bytes).with_context(|| format!("writing {file}"))?;
    let mut spec: Value = serde_json::from_slice(&std::fs::read(onnx.join("spec.json"))?)
        .context("parsing spec.json")?;
    let det = spec
        .get_mut("detector")
        .and_then(Value::as_object_mut)
        .context("spec.json: detector")?;
    det.insert("onnx".into(), json!(file));
    // the FP16 alternative is det_v2's own graph: not offered for a candidate
    det.remove("onnx_fp16_alternative");
    if let Some(files) = spec.get_mut("files").and_then(Value::as_object_mut) {
        let mut entry = files.remove(BASE).unwrap_or(json!({}));
        files.remove("det_v2_fp16.onnx");
        entry["bytes"] = json!(bytes.len());
        files.insert(file.clone(), entry);
        for f in files.keys().filter(|f| **f != file) {
            let link = cand.join(f);
            if link.symlink_metadata().is_err() {
                std::os::unix::fs::symlink(Path::new("../../onnx").join(f), &link)
                    .with_context(|| format!("linking {f}"))?;
            }
        }
    }
    spec["candidate"] = json!({"name": name, "writer": "train-det", "base_graph": BASE, "patched_initializers": n,
        "bytes_changed_vs_base": changed, "checkpoint": ckpt});
    std::fs::write(cand.join("spec.json"), serde_json::to_string_pretty(&spec)?)?;
    let m = crate::model::Yolo::from_state(&state, tch::Device::Cpu)?;
    let check = crate::parity::run(&m, &cand)?;
    let worst = check["worst_score"].as_f64().unwrap_or(f64::NAN);
    if worst.is_nan() || worst >= 1e-4 {
        bail!("patched graph differs from the checkpoint's tch forward: score diff {worst}");
    }
    Ok(
        json!({"candidate": cand, "graph": file, "patched_initializers": n, "bytes_changed_vs_det_v2_onnx": changed,
        "identical_to_det_v2_onnx": changed == 0, "fixture_check": {"frames": check["frames"], "worst_score": check["worst_score"],
        "worst_box_px_where_score_gt_0.1": check["worst_box_px_where_score_gt_0.1"], "worst_max_abs": check["worst_max_abs"]}}),
    )
}
