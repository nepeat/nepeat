//! train_id.IdentityModel on tch: timm's DINOv2 ViT-B/14 (224 px, CLS token) + MLP head ->
//! L2-normalised 256-d embedding, score logit = clamp(scale, 1, 40) * max_k cos(emb, proto_k) + bias.
//!
//! "mixed" reproduces torch.autocast(bfloat16) by explicit casts: convolutions, linears and
//! attention and the embedding-prototype cosine in bf16; layer norms, the residual stream
//! (bf16 * fp32 layer scale promotes to fp32), the normalisations and scale/bias in fp32.

use anyhow::{Context, Result, bail};
use common::HostTensor;
use std::collections::BTreeMap;
use std::path::Path;
use tch::{Device, Kind, Tensor, nn};

pub const DEPTH: usize = 12;
pub const UNFREEZE: usize = 4;
const DIM: i64 = 768;
const HEADS: i64 = 12;
const GRID: i64 = 16;
const TOKENS: i64 = GRID * GRID + 1;
const HID: i64 = 512;
const EMB: i64 = 256;
pub const N_PROTO: i64 = 4;
const BF16: Kind = Kind::BFloat16;

/// Optimizer group of a state-dict key: 0 = tuned backbone (last 4 blocks + final norm),
/// 1 = head (MLP, prototypes, scale, bias); None = frozen.
pub fn group(name: &str) -> Option<usize> {
    if name.starts_with("head.") || matches!(name, "protos" | "scale" | "bias") {
        return Some(1);
    }
    if name.starts_with("backbone.norm.") {
        return Some(0);
    }
    let i: usize = name
        .strip_prefix("backbone.blocks.")?
        .split('.')
        .next()?
        .parse()
        .ok()?;
    (i >= DEPTH - UNFREEZE).then_some(0)
}

pub struct Model {
    pub vs: nn::VarStore,
    /// every tensor by state-dict key (the trainable ones are the VarStore's variables)
    w: BTreeMap<String, Tensor>,
    /// bf16 copies of the frozen conv / linear weights and biases
    half: BTreeMap<String, Tensor>,
    pub dev: Device,
}

fn host_to(t: &HostTensor, dev: Device) -> Result<Tensor> {
    let s: Vec<i64> = t.shape.iter().map(|&v| v as i64).collect();
    Ok(Tensor::f_from_slice(&t.data)?
        .f_reshape(s)?
        .f_to_device(dev)?)
}

pub fn to_host(t: &Tensor) -> Result<HostTensor> {
    let shape: Vec<usize> = t.size().iter().map(|&v| v as usize).collect();
    let flat = t
        .f_detach()?
        .f_to_device(Device::Cpu)?
        .f_to_kind(Kind::Float)?
        .f_contiguous()?
        .f_reshape([-1])?;
    Ok(HostTensor {
        shape,
        data: Vec::<f32>::try_from(&flat)?,
    })
}

/// timm resample_abs_pos_embed: the 37x37 grid of the 518 px pretraining to 16x16 (bicubic,
/// antialiased, align_corners False), the CLS position kept.
fn resample_pos(pe: &HostTensor) -> Result<HostTensor> {
    let t = host_to(pe, Device::Cpu)?;
    let n = t.size()[1] - 1;
    let old = (n as f64).sqrt() as i64;
    if old * old != n {
        bail!("pos_embed has {n} patch positions, not a square grid");
    }
    if old == GRID {
        return Ok(pe.clone());
    }
    let cls = t.f_narrow(1, 0, 1)?;
    let grid = t
        .f_narrow(1, 1, n)?
        .f_reshape([1, old, old, DIM])?
        .f_permute([0, 3, 1, 2])?;
    let g = grid.f_internal_upsample_bicubic2d_aa([GRID, GRID], false, None, None)?;
    let g = g
        .f_permute([0, 2, 3, 1])?
        .f_reshape([1, GRID * GRID, DIM])?;
    to_host(&Tensor::f_cat(&[cls, g], 1)?)
}

/// nn.Linear's default init: U(-1/sqrt(fan_in), 1/sqrt(fan_in)) for weight and bias.
fn linear_init(out: i64, inp: i64) -> Result<(HostTensor, HostTensor)> {
    let b = 1.0 / (inp as f64).sqrt();
    let u = |s: Vec<i64>| -> Result<HostTensor> {
        to_host(
            &(Tensor::f_rand(s, (Kind::Float, Device::Cpu))?
                .f_mul_scalar(2.0 * b)?
                .f_sub_scalar(b)?),
        )
    };
    Ok((u(vec![out, inp])?, u(vec![out])?))
}

impl Model {
    /// A model from a full state dict (backbone.*, head.*, protos, scale, bias[, temperature]).
    pub fn from_state(state: &BTreeMap<String, HostTensor>, dev: Device) -> Result<Model> {
        let vs = nn::VarStore::new(dev);
        let mut w = BTreeMap::new();
        for (k, v) in state {
            if k == "temperature" {
                continue;
            }
            let t = host_to(v, dev).with_context(|| k.clone())?;
            let t = match group(k) {
                Some(g) => vs
                    .root()
                    .set_group(g)
                    .f_var_copy(&k.replace('.', "_"), &t)?,
                None => t,
            };
            w.insert(k.clone(), t);
        }
        for i in 0..DEPTH {
            for p in [
                "norm1",
                "attn.qkv",
                "attn.proj",
                "ls1",
                "norm2",
                "mlp.fc1",
                "mlp.fc2",
                "ls2",
            ] {
                let k = format!(
                    "backbone.blocks.{i}.{p}.{}",
                    if p.starts_with("ls") {
                        "gamma"
                    } else {
                        "weight"
                    }
                );
                if !w.contains_key(&k) {
                    bail!("state dict has no {k}");
                }
            }
        }
        let mut half = BTreeMap::new();
        let _g = tch::no_grad_guard();
        for (k, t) in &w {
            let lin = k.contains(".attn.")
                || k.contains(".mlp.")
                || k.starts_with("backbone.patch_embed.");
            if lin && group(k).is_none() {
                half.insert(k.clone(), t.f_to_kind(BF16)?);
            }
        }
        Ok(Model { vs, w, half, dev })
    }

    /// The pretrained DINOv2 (timm's model.safetensors: backbone keys without prefix, 518 px
    /// position grid) + a freshly initialised head (torch's default init, seeded by the caller).
    pub fn pretrained(path: &Path, dev: Device) -> Result<Model> {
        let (t, _) = common::read_safetensors(path)?;
        let mut state = BTreeMap::new();
        for (k, v) in t {
            if k == "mask_token" {
                continue;
            }
            let v = if k == "pos_embed" {
                resample_pos(&v)?
            } else {
                v
            };
            state.insert(format!("backbone.{k}"), v);
        }
        let (w0, b0) = linear_init(HID, DIM)?;
        let (w2, b2) = linear_init(EMB, HID)?;
        state.insert("head.0.weight".into(), w0);
        state.insert("head.0.bias".into(), b0);
        state.insert("head.2.weight".into(), w2);
        state.insert("head.2.bias".into(), b2);
        state.insert(
            "protos".into(),
            to_host(
                &Tensor::f_randn([N_PROTO, EMB], (Kind::Float, Device::Cpu))?.f_mul_scalar(0.02)?,
            )?,
        );
        state.insert(
            "scale".into(),
            HostTensor {
                shape: vec![],
                data: vec![10.0],
            },
        );
        state.insert(
            "bias".into(),
            HostTensor {
                shape: vec![],
                data: vec![-5.0],
            },
        );
        Self::from_state(&state, dev)
    }

    fn t(&self, k: &str) -> Result<&Tensor> {
        self.w.get(k).with_context(|| format!("no tensor {k}"))
    }

    /// weight / bias for a matmul in the compute dtype
    fn wk(&self, k: &str, mixed: bool) -> Result<Tensor> {
        if !mixed {
            return Ok(self.t(k)?.shallow_clone());
        }
        match self.half.get(k) {
            Some(h) => Ok(h.shallow_clone()),
            None => Ok(self.t(k)?.f_to_kind(BF16)?),
        }
    }

    fn lin(&self, x: &Tensor, p: &str, mixed: bool) -> Result<Tensor> {
        let x = if mixed {
            x.f_to_kind(BF16)?
        } else {
            x.shallow_clone()
        };
        Ok(x.f_linear(
            &self.wk(&format!("{p}.weight"), mixed)?,
            Some(&self.wk(&format!("{p}.bias"), mixed)?),
        )?)
    }

    fn ln(&self, x: &Tensor, p: &str) -> Result<Tensor> {
        let w = self.t(&format!("{p}.weight"))?;
        let b = self.t(&format!("{p}.bias"))?;
        Ok(x.f_to_kind(Kind::Float)?
            .f_layer_norm([DIM], Some(w), Some(b), 1e-6, true)?)
    }

    /// Pooled backbone features (final norm, CLS token), fp32 [N, 768].
    pub fn features(&self, x: &Tensor, mixed: bool) -> Result<Tensor> {
        let n = x.size()[0];
        let xin = if mixed {
            x.f_to_kind(BF16)?
        } else {
            x.shallow_clone()
        };
        let p = xin.f_conv2d(
            &self.wk("backbone.patch_embed.proj.weight", mixed)?,
            Some(&self.wk("backbone.patch_embed.proj.bias", mixed)?),
            [14, 14],
            [0, 0],
            [1, 1],
            1,
        )?;
        // cat promotes the bf16 patches to the fp32 class token's dtype, as under autocast
        let p = p.f_flatten(2, 3)?.f_transpose(1, 2)?;
        let cls = self.t("backbone.cls_token")?.f_expand([n, 1, DIM], false)?;
        let mut h = Tensor::f_cat(&[cls, p], 1)?.f_add(self.t("backbone.pos_embed")?)?;
        for i in 0..DEPTH {
            let b = format!("backbone.blocks.{i}");
            let a = self.ln(&h, &format!("{b}.norm1"))?;
            let qkv = self
                .lin(&a, &format!("{b}.attn.qkv"), mixed)?
                .f_reshape([n, TOKENS, 3, HEADS, DIM / HEADS])?
                .f_permute([2, 0, 3, 1, 4])?;
            let (q, k, v) = (
                qkv.f_select(0, 0)?,
                qkv.f_select(0, 1)?,
                qkv.f_select(0, 2)?,
            );
            let a = Tensor::f_scaled_dot_product_attention(
                &q,
                &k,
                &v,
                None::<Tensor>,
                0.0,
                false,
                None,
                false,
            )?;
            let a = a.f_transpose(1, 2)?.f_reshape([n, TOKENS, DIM])?;
            // bf16 branch * fp32 layer scale: computed and returned in fp32 (type promotion)
            let a = self.lin(&a, &format!("{b}.attn.proj"), mixed)?;
            h = h.f_add(&a.f_mul(self.t(&format!("{b}.ls1.gamma"))?)?)?;
            let m = self.ln(&h, &format!("{b}.norm2"))?;
            let m = self
                .lin(&m, &format!("{b}.mlp.fc1"), mixed)?
                .f_gelu("none")?;
            let m = self.lin(&m, &format!("{b}.mlp.fc2"), mixed)?;
            h = h.f_add(&m.f_mul(self.t(&format!("{b}.ls2.gamma"))?)?)?;
        }
        Ok(self.ln(&h, "backbone.norm")?.f_select(1, 0)?)
    }

    /// F.normalize(x, dim=-1)
    fn normalize(x: &Tensor) -> Result<Tensor> {
        Ok(x.f_div(&x.f_norm_scalaropt_dim(2, [-1], true)?.f_clamp_min(1e-12)?)?)
    }

    /// L2-normalised frozen-backbone features (the soft-target teacher), fp32 [N, 768].
    pub fn teacher(&self, x: &Tensor, mixed: bool) -> Result<Tensor> {
        Self::normalize(&self.features(x, mixed)?)
    }

    /// L2-normalised head embedding, fp32 [N, 256].
    pub fn embed(&self, x: &Tensor, mixed: bool) -> Result<Tensor> {
        let f = self.features(x, mixed)?;
        let e = self
            .lin(
                &self.lin(&f, "head.0", mixed)?.f_gelu("none")?,
                "head.2",
                mixed,
            )?
            .f_to_kind(Kind::Float)?;
        Self::normalize(&e)
    }

    /// score logit [N] (fp32)
    pub fn forward(&self, x: &Tensor, mixed: bool) -> Result<Tensor> {
        let e = self.embed(x, mixed)?;
        let pn = Self::normalize(self.t("protos")?)?.f_tr()?;
        // autocast runs this matmul in bf16 too: the cosine is a bf16 value under mixed
        let sim = if mixed {
            e.f_to_kind(BF16)?.f_matmul(&pn.f_to_kind(BF16)?)?
        } else {
            e.f_matmul(&pn)?
        };
        let (c, _) = sim.f_max_dim(-1, false)?;
        Ok(self
            .t("scale")?
            .f_clamp(1.0, 40.0)?
            .f_mul(&c.f_to_kind(Kind::Float)?)?
            .f_add(self.t("bias")?)?)
    }

    pub fn set_protos(&mut self, p: &Tensor) -> Result<()> {
        let mut v = self.t("protos")?.shallow_clone();
        tch::no_grad(|| v.f_copy_(p))?;
        Ok(())
    }

    pub fn scalar(&self, k: &str) -> Result<f64> {
        Ok(self.t(k)?.f_double_value(&[])?)
    }

    /// Copies of the trainable tensors (the frozen ones never change).
    pub fn snapshot(&self) -> Result<Vec<(String, Tensor)>> {
        let _g = tch::no_grad_guard();
        self.w
            .iter()
            .filter(|(k, _)| group(k).is_some())
            .map(|(k, t)| Ok((k.clone(), t.f_detach()?.copy())))
            .collect()
    }

    pub fn restore(&mut self, snap: &[(String, Tensor)]) -> Result<()> {
        let _g = tch::no_grad_guard();
        for (k, s) in snap {
            let mut v = self.t(k)?.shallow_clone();
            v.f_copy_(s)?;
        }
        Ok(())
    }

    /// The state dict (f32, on the host), with the calibration temperature as "temperature".
    pub fn state(&self, temperature: f64) -> Result<BTreeMap<String, HostTensor>> {
        let mut out = BTreeMap::new();
        for (k, t) in &self.w {
            out.insert(k.clone(), to_host(t)?);
        }
        out.insert(
            "temperature".into(),
            HostTensor {
                shape: vec![],
                data: vec![temperature as f32],
            },
        );
        Ok(out)
    }

    pub fn n_trainable(&self) -> usize {
        self.w
            .iter()
            .filter(|(k, _)| group(k).is_some())
            .map(|(_, t)| t.numel())
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_match_train_id() {
        assert_eq!(group("head.0.weight"), Some(1));
        assert_eq!(group("protos"), Some(1));
        assert_eq!(group("scale"), Some(1));
        assert_eq!(group("bias"), Some(1));
        assert_eq!(group("backbone.norm.weight"), Some(0));
        assert_eq!(group("backbone.blocks.8.attn.qkv.weight"), Some(0));
        assert_eq!(group("backbone.blocks.11.ls2.gamma"), Some(0));
        assert_eq!(group("backbone.blocks.7.mlp.fc1.bias"), None);
        assert_eq!(group("backbone.pos_embed"), None);
        assert_eq!(group("backbone.patch_embed.proj.weight"), None);
        assert_eq!(group("temperature"), None);
    }
}
