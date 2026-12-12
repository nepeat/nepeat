#![forbid(unsafe_code)]
//! onnx-patch: put new weights into an existing ONNX graph (same architecture) from Rust.
//!
//! The graph is edited in place at the protobuf wire level: every initializer's raw_data is
//! located by offset and overwritten with bytes of the same length, so nothing else in the file
//! (nodes, opsets, metadata, unknown fields) is re-serialised or touched.
//!
//! Which checkpoint tensor feeds which initializer is DISCOVERED, not assumed: the exporter
//! renames and transforms weights (Linear weights become transposed "onnx::MatMul_N", BatchNorm
//! is folded into the conv, F.normalize(protos).T and clamp(scale) are constant-folded). A plan
//! is built by matching every float initializer of the base graph against the base checkpoint
//! under a list of transforms; the plan is then applied to any checkpoint of the same model.
//!
//!   onnx-patch list   MODEL.onnx
//!   onnx-patch plan   id|det BASE.onnx BASE.pt PLAN.json
//!   onnx-patch apply  id|det BASE.onnx PLAN.json NEW.pt OUT.onnx
//!   onnx-patch run-id MODEL.onnx REF_SCORES.json        (ORT CPU on the 52 identity fixture crops)
//!   onnx-patch run-det MODEL.onnx REF_DET.json          (ORT CPU on fixture det inputs)
use anyhow::{Context, Result, bail};
use common::HostTensor;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::Path;

// ------------------------------------------------------------------ protobuf wire walking
fn varint(b: &[u8], p: &mut usize) -> Result<u64> {
    let mut v = 0u64;
    let mut s = 0;
    loop {
        let x = *b.get(*p).context("truncated varint")?;
        *p += 1;
        v |= ((x & 0x7f) as u64) << s;
        if x < 0x80 {
            return Ok(v);
        }
        s += 7;
        if s > 63 {
            bail!("varint too long");
        }
    }
}

/// (field, wire type, payload range) of every field of the message in b[start..end]
/// (field number, wire type, payload start, payload end, varint value)
type Field = (u64, u8, usize, usize, u64);

fn fields(b: &[u8], start: usize, end: usize) -> Result<Vec<Field>> {
    let mut p = start;
    let mut out = vec![];
    while p < end {
        let key = varint(b, &mut p)?;
        let (f, wt) = (key >> 3, (key & 7) as u8);
        match wt {
            0 => {
                let v = varint(b, &mut p)?;
                out.push((f, wt, p, p, v));
            }
            1 => {
                out.push((f, wt, p, p + 8, 0));
                p += 8;
            }
            2 => {
                let l = varint(b, &mut p)? as usize;
                out.push((f, wt, p, p + l, 0));
                p += l;
            }
            5 => {
                out.push((f, wt, p, p + 4, 0));
                p += 4;
            }
            _ => bail!("wire type {wt} at {p}"),
        }
    }
    if p != end {
        bail!("message overran its length");
    }
    Ok(out)
}

#[derive(Clone, Debug)]
pub struct Init {
    pub name: String,
    pub dims: Vec<usize>,
    pub dtype: i64, // 1 = float, 7 = int64, 10 = float16
    pub raw: (usize, usize),
}

pub fn initializers(b: &[u8]) -> Result<Vec<Init>> {
    let top = fields(b, 0, b.len())?;
    let (_, _, gs, ge, _) = *top
        .iter()
        .find(|f| f.0 == 7 && f.1 == 2)
        .context("no graph")?;
    let mut out = vec![];
    for (f, wt, s, e, _) in fields(b, gs, ge)? {
        if f != 5 || wt != 2 {
            continue;
        }
        let mut it = Init {
            name: String::new(),
            dims: vec![],
            dtype: 0,
            raw: (0, 0),
        };
        let mut has_raw = false;
        for (tf, twt, ts, te, tv) in fields(b, s, e)? {
            match (tf, twt) {
                (1, 0) => it.dims.push(tv as usize),
                (1, 2) => {
                    let mut p = ts;
                    while p < te {
                        it.dims.push(varint(b, &mut p)? as usize);
                    }
                }
                (2, 0) => it.dtype = tv as i64,
                (8, 2) => it.name = String::from_utf8_lossy(&b[ts..te]).into_owned(),
                (9, 2) => {
                    it.raw = (ts, te);
                    has_raw = true;
                }
                (13, _) | (14, _) => bail!("{}: external data is not handled", it.name),
                (4, _) => bail!("initializer uses float_data, not raw_data"),
                _ => {}
            }
        }
        if has_raw {
            out.push(it);
        }
    }
    Ok(out)
}

fn f32s(b: &[u8], r: (usize, usize)) -> Vec<f32> {
    b[r.0..r.1]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

// ------------------------------------------------------------------ transforms
/// How one initializer is computed from the checkpoint.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "op")]
pub enum Tf {
    Copy {
        src: String,
    },
    Transpose {
        src: String,
    },
    /// ultralytics fuse_conv_and_bn, weight: w * (gamma / sqrt(eps + var)) per out channel
    BnFuseW {
        conv: String,
        bn: String,
        eps: f32,
    },
    /// bias: beta - gamma * mean / sqrt(var + eps) (+ conv bias, here none)
    BnFuseB {
        bn: String,
        eps: f32,
    },
    /// F.normalize(protos, dim=-1).T
    NormT {
        src: String,
    },
    Clamp {
        src: String,
        lo: f32,
        hi: f32,
    },
    /// a checkpoint scalar (the calibration temperature T)
    Scalar {
        key: String,
    },
}

pub struct Ck {
    pub t: BTreeMap<String, HostTensor>,
    pub scalars: BTreeMap<String, f64>,
}

/// A checkpoint: a torch.save .pt (the state dict under "state_dict" / "model"), or a
/// .safetensors whose metadata carries the scalars (T, threshold, ...).
pub fn load_ck(kind: &str, p: &Path) -> Result<Ck> {
    if p.extension().is_some_and(|e| e == "safetensors") {
        let (t, meta) = common::read_safetensors(p)?;
        let scalars = meta
            .iter()
            .filter_map(|(k, v)| Some((k.clone(), v.parse().ok()?)))
            .collect();
        return Ok(Ck { t, scalars });
    }
    let key = if kind == "id" { "state_dict" } else { "model" };
    Ok(Ck {
        t: common::read_pt(p, Some(key))?,
        scalars: common::read_pt_scalars(p)?,
    })
}

fn get<'a>(ck: &'a Ck, k: &str) -> Result<&'a HostTensor> {
    ck.t.get(k)
        .with_context(|| format!("checkpoint has no {k}"))
}

fn eval(tf: &Tf, ck: &Ck) -> Result<Vec<f32>> {
    Ok(match tf {
        Tf::Copy { src } => get(ck, src)?.data.clone(),
        Tf::Transpose { src } => {
            let t = get(ck, src)?;
            let (r, c) = (t.shape[0], t.shape[1]);
            let mut o = vec![0f32; r * c];
            for i in 0..r {
                for j in 0..c {
                    o[j * r + i] = t.data[i * c + j];
                }
            }
            o
        }
        Tf::BnFuseW { conv, bn, eps } => {
            let w = get(ck, &format!("{conv}.weight"))?;
            let g = get(ck, &format!("{bn}.weight"))?;
            let v = get(ck, &format!("{bn}.running_var"))?;
            let oc = w.shape[0];
            let per = w.data.len() / oc;
            let mut o = w.data.clone();
            for c in 0..oc {
                let s = g.data[c] / (eps + v.data[c]).sqrt();
                for x in &mut o[c * per..(c + 1) * per] {
                    *x *= s;
                }
            }
            o
        }
        Tf::BnFuseB { bn, eps } => {
            let g = get(ck, &format!("{bn}.weight"))?;
            let b = get(ck, &format!("{bn}.bias"))?;
            let m = get(ck, &format!("{bn}.running_mean"))?;
            let v = get(ck, &format!("{bn}.running_var"))?;
            (0..g.data.len())
                .map(|c| 0.0 + (b.data[c] - g.data[c] * m.data[c] / (v.data[c] + eps).sqrt()))
                .collect()
        }
        Tf::NormT { src } => {
            let t = get(ck, src)?;
            let (r, c) = (t.shape[0], t.shape[1]);
            let mut o = vec![0f32; r * c];
            for i in 0..r {
                let row = &t.data[i * c..(i + 1) * c];
                let n = row.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-12);
                for j in 0..c {
                    o[j * r + i] = row[j] / n;
                }
            }
            o
        }
        Tf::Clamp { src, lo, hi } => get(ck, src)?
            .data
            .iter()
            .map(|x| x.clamp(*lo, *hi))
            .collect(),
        Tf::Scalar { key } => vec![
            *ck.scalars
                .get(key)
                .with_context(|| format!("no scalar {key}"))? as f32,
        ],
    })
}

fn candidates(kind: &str, ck: &Ck) -> Vec<Tf> {
    let mut c = vec![];
    for (k, t) in &ck.t {
        // BatchNorm step counters are no weights: det_v2's are 1, the value of the graph's
        // Range step constant, which a Copy from them would then overwrite
        if k.ends_with("num_batches_tracked") {
            continue;
        }
        c.push(Tf::Copy { src: k.clone() });
        if t.shape.len() == 2 {
            c.push(Tf::Transpose { src: k.clone() });
        }
    }
    if kind == "id" {
        c.push(Tf::NormT {
            src: "protos".into(),
        });
        c.push(Tf::Clamp {
            src: "scale".into(),
            lo: 1.0,
            hi: 40.0,
        });
        c.push(Tf::Scalar { key: "T".into() });
    } else {
        for k in ck.t.keys() {
            if let Some(m) = k.strip_suffix(".bn.running_var") {
                c.push(Tf::BnFuseW {
                    conv: format!("{m}.conv"),
                    bn: format!("{m}.bn"),
                    eps: 1e-3,
                });
                c.push(Tf::BnFuseB {
                    bn: format!("{m}.bn"),
                    eps: 1e-3,
                });
            }
        }
    }
    c
}

fn shape_of(tf: &Tf, ck: &Ck) -> Option<Vec<usize>> {
    let s = |k: &str| ck.t.get(k).map(|t| t.shape.clone());
    match tf {
        Tf::Copy { src } => s(src),
        Tf::Transpose { src } | Tf::NormT { src } => s(src).map(|v| vec![v[1], v[0]]),
        Tf::BnFuseW { conv, .. } => s(&format!("{conv}.weight")),
        Tf::BnFuseB { bn, .. } => s(&format!("{bn}.weight")),
        Tf::Clamp { src, .. } => s(src),
        Tf::Scalar { .. } => Some(vec![]),
    }
}

fn numel(s: &[usize]) -> usize {
    s.iter().product::<usize>()
}

pub fn plan(kind: &str, base: &Path, ckp: &Path, out: &Path) -> Result<serde_json::Value> {
    let b = std::fs::read(base)?;
    let ck = load_ck(kind, ckp)?;
    let inits = initializers(&b)?;
    let cands = candidates(kind, &ck);
    let mut plan = BTreeMap::new();
    let mut report = vec![];
    let (mut exact, mut close, mut constants) = (0, 0, 0);
    let mut used = std::collections::BTreeSet::new();
    for it in inits.iter().filter(|i| i.dtype == 1) {
        let v = f32s(&b, it.raw);
        let mut best: Option<(f64, &Tf)> = None;
        for tf in &cands {
            let Some(sh) = shape_of(tf, &ck) else {
                continue;
            };
            if numel(&sh) != v.len() || (sh != it.dims && !(sh.is_empty() && it.dims.is_empty())) {
                continue;
            }
            let Ok(w) = eval(tf, &ck) else { continue };
            let scale = v.iter().fold(0f32, |a, x| a.max(x.abs())).max(1e-30) as f64;
            let d = w
                .iter()
                .zip(&v)
                .map(|(a, b)| (a - b).abs() as f64)
                .fold(0.0, f64::max)
                / scale;
            // a 2-element tensor equal by accident (e.g. two scalars of the same value) is ambiguous:
            // prefer exact name matches, then smaller error
            let named = matches!(tf, Tf::Copy { src } if it.name.ends_with(src.as_str()));
            let d = if named { d * 0.5 } else { d };
            if best.is_none_or(|(bd, _)| d < bd) {
                best = Some((d, tf));
            }
        }
        match best {
            Some((d, tf)) if d <= 1e-6 => {
                if d == 0.0 {
                    exact += 1
                } else {
                    close += 1
                }
                used.insert(format!("{tf:?}"));
                report
                    .push(json!({"init": it.name, "dims": it.dims, "from": tf, "rel_max_diff": d}));
                plan.insert(it.name.clone(), tf.clone());
            }
            _ => {
                constants += 1;
                report.push(
                    json!({"init": it.name, "dims": it.dims, "from": "constant (left as is)",
                    "best_rel_diff": best.map(|b| b.0), "numel": v.len()}),
                );
            }
        }
    }
    // checkpoint tensors that feed nothing: frozen buffers like BN num_batches_tracked, anchors, or
    // weights the exporter folded somewhere this plan does not know about
    let unused: Vec<&String> =
        ck.t.keys()
            .filter(|k| {
                !used.iter().any(|u| {
                    u.contains(&format!("\"{k}\""))
                        || u.contains(&format!(
                            "\"{}\"",
                            k.rsplit_once('.').map(|x| x.0).unwrap_or(k)
                        ))
                })
            })
            .collect();
    std::fs::write(
        out,
        serde_json::to_string_pretty(
            &json!({"kind": kind, "base": base, "checkpoint": ckp, "plan": plan}),
        )?,
    )?;
    Ok(
        json!({"float_initializers": inits.iter().filter(|i| i.dtype == 1).count(), "mapped_bit_exact": exact,
        "mapped_within_1e-6": close, "left_as_constants": constants,
        "constants": report.iter().filter(|r| r["from"] == "constant (left as is)").collect::<Vec<_>>(),
        "non_exact": report.iter().filter(|r| r["rel_max_diff"].as_f64().is_some_and(|d| d > 0.0)).collect::<Vec<_>>(),
        "checkpoint_tensors_unused_sample": unused.iter().take(12).collect::<Vec<_>>(), "n_checkpoint_tensors_unused": unused.len()}),
    )
}

/// The plan file written by [`plan`].
pub fn read_plan(planp: &Path) -> Result<BTreeMap<String, Tf>> {
    let pj: serde_json::Value = serde_json::from_slice(
        &std::fs::read(planp).with_context(|| format!("reading {}", planp.display()))?,
    )?;
    Ok(serde_json::from_value(pj["plan"].clone())?)
}

/// Overwrite the planned initializers of the graph bytes `b` in place; -> number patched.
pub fn patch_bytes(b: &mut [u8], plan: &BTreeMap<String, Tf>, ck: &Ck) -> Result<usize> {
    let inits = initializers(b)?;
    let mut n = 0;
    for it in &inits {
        let Some(tf) = plan.get(&it.name) else {
            continue;
        };
        let w = eval(tf, ck).with_context(|| it.name.clone())?;
        let width = match it.dtype {
            1 => 4,
            10 => 2,
            dtype => bail!(
                "{}: expected floating point initializer, got {dtype}",
                it.name
            ),
        };
        if w.len() * width != it.raw.1 - it.raw.0 {
            bail!(
                "{}: size changed ({} values vs {} bytes)",
                it.name,
                w.len(),
                it.raw.1 - it.raw.0
            );
        }
        let dst = &mut b[it.raw.0..it.raw.1];
        if it.dtype == 1 {
            for (slot, x) in dst.chunks_exact_mut(4).zip(w) {
                slot.copy_from_slice(&x.to_le_bytes());
            }
        } else {
            for (slot, x) in dst.chunks_exact_mut(2).zip(w) {
                // Match onnxruntime.transformers.float16's finite, nonzero range.
                let clipped = if x.is_finite() && x != 0.0 {
                    x.abs().clamp(5.96e-8, 65504.0).copysign(x)
                } else {
                    x
                };
                slot.copy_from_slice(&half::f16::from_f32(clipped).to_le_bytes());
            }
        }
        n += 1;
    }
    if n != plan.len() {
        bail!(
            "the plan names {} initializers, the graph had {n} of them",
            plan.len()
        );
    }
    Ok(n)
}

pub fn apply(
    kind: &str,
    base: &Path,
    planp: &Path,
    ckp: &Path,
    out: &Path,
) -> Result<serde_json::Value> {
    let mut b = std::fs::read(base)?;
    let orig = b.clone();
    let plan = read_plan(planp)?;
    let ck = load_ck(kind, ckp)?;
    let n = patch_bytes(&mut b, &plan, &ck)?;
    std::fs::write(out, &b)?;
    let diff_bytes = b.iter().zip(&orig).filter(|(x, y)| x != y).count();
    Ok(
        json!({"patched_initializers": n, "bytes": b.len(), "bytes_changed_vs_base": diff_bytes, "identical_to_base": diff_bytes == 0}),
    )
}
