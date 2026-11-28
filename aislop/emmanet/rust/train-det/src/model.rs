//! YOLO11m as ultralytics 8.4.51 builds it (yolo11.yaml, scale m: C3k2 with c3k, SPPF with a
//! linear cv1, C2PSA, the v8 Detect head with DFL, reg_max 16), on tch. The network is built from
//! a state dict: every parameter and BatchNorm buffer is loaded by its ultralytics name with a
//! shape check, and every tensor of the checkpoint must be used.
//!
//! BatchNorm: eps 1e-3, momentum 0.03 (ultralytics initialize_weights; the pickled det_v1/v2 and
//! yolo11m modules all carry these). Mixed precision is torch's own CUDA autocast (fp16), entered
//! by the caller with tch::autocast, so every op gets the same cast policy as in Python.

use anyhow::{Context, Result, bail, ensure};
use common::HostTensor;
use std::collections::{BTreeMap, BTreeSet};
use tch::{Device, Kind, Tensor, nn};

pub const NC: i64 = 2;
pub const REG_MAX: i64 = 16;
pub const STRIDES: [f64; 3] = [8.0, 16.0, 32.0];
const BN_EPS: f64 = 1e-3;
const BN_MOMENTUM: f64 = 0.03;

/// Optimizer group of a parameter, ultralytics build_optimizer: 0 = weights with decay,
/// 1 = BatchNorm weights (no decay), 2 = biases (no decay).
pub fn group(name: &str) -> usize {
    if name.contains("bias") {
        2
    } else if name.ends_with(".bn.weight") {
        1
    } else {
        0
    }
}

/// Frozen by ultralytics' trainer whatever the freeze setting: the DFL projection.
pub fn frozen(name: &str) -> bool {
    name.contains(".dfl")
}

fn is_param(name: &str) -> bool {
    name.ends_with(".weight") || name.ends_with(".bias")
}

pub fn host_to(t: &HostTensor, dev: Device) -> Result<Tensor> {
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

/// Tensors by state-dict name; takes are recorded so unused checkpoint entries can be reported.
struct Bank {
    t: BTreeMap<String, Tensor>,
    used: BTreeSet<String>,
}

impl Bank {
    fn take(&mut self, k: &str, shape: &[i64]) -> Result<Tensor> {
        let t = self
            .t
            .get(k)
            .with_context(|| format!("checkpoint has no {k}"))?;
        ensure!(
            t.size() == shape,
            "{k}: checkpoint shape {:?}, YOLO11m wants {shape:?}",
            t.size()
        );
        self.used.insert(k.to_owned());
        Ok(t.shallow_clone())
    }
}

/// Conv2d (no bias) + BatchNorm2d + SiLU (or linear): ultralytics Conv.
pub struct Cbs {
    w: Tensor,
    g: Tensor,
    b: Tensor,
    rm: Tensor,
    rv: Tensor,
    stride: i64,
    pad: i64,
    groups: i64,
    act: bool,
}

/// Shape of a Conv: in, out, kernel, stride, depthwise (groups = channels), activation.
#[derive(Clone, Copy)]
struct Spec {
    c1: i64,
    c2: i64,
    k: i64,
    s: i64,
    dw: bool,
    act: bool,
}

const fn conv(c1: i64, c2: i64, k: i64, s: i64) -> Spec {
    Spec {
        c1,
        c2,
        k,
        s,
        dw: false,
        act: true,
    }
}

impl Cbs {
    fn load(bk: &mut Bank, p: &str, sp: Spec) -> Result<Cbs> {
        let groups = if sp.dw { sp.c1 } else { 1 };
        Ok(Cbs {
            w: bk.take(
                &format!("{p}.conv.weight"),
                &[sp.c2, sp.c1 / groups, sp.k, sp.k],
            )?,
            g: bk.take(&format!("{p}.bn.weight"), &[sp.c2])?,
            b: bk.take(&format!("{p}.bn.bias"), &[sp.c2])?,
            rm: bk.take(&format!("{p}.bn.running_mean"), &[sp.c2])?,
            rv: bk.take(&format!("{p}.bn.running_var"), &[sp.c2])?,
            stride: sp.s,
            pad: sp.k / 2,
            groups,
            act: sp.act,
        })
    }

    fn fwd(&self, x: &Tensor, train: bool) -> Result<Tensor> {
        let y = x.f_conv2d(
            &self.w,
            None::<Tensor>,
            [self.stride, self.stride],
            [self.pad, self.pad],
            [1, 1],
            self.groups,
        )?;
        let y = y.f_batch_norm(
            Some(&self.g),
            Some(&self.b),
            Some(&self.rm),
            Some(&self.rv),
            train,
            BN_MOMENTUM,
            BN_EPS,
            true,
        )?;
        Ok(if self.act { y.f_silu()? } else { y })
    }
}

/// Bottleneck(c, c, shortcut=True, k=(3, 3), e=1.0)
struct Bottleneck {
    cv1: Cbs,
    cv2: Cbs,
}

impl Bottleneck {
    fn load(bk: &mut Bank, p: &str, c: i64) -> Result<Self> {
        Ok(Bottleneck {
            cv1: Cbs::load(bk, &format!("{p}.cv1"), conv(c, c, 3, 1))?,
            cv2: Cbs::load(bk, &format!("{p}.cv2"), conv(c, c, 3, 1))?,
        })
    }
    fn fwd(&self, x: &Tensor, t: bool) -> Result<Tensor> {
        Ok(x.f_add(&self.cv2.fwd(&self.cv1.fwd(x, t)?, t)?)?)
    }
}

/// C3k2(c1, c2, n=1, c3k=True, e): C2f whose one block is C3k(c, c, 2) (two 3x3 bottlenecks).
struct C3k2 {
    cv1: Cbs,
    cv2: Cbs,
    k_cv1: Cbs,
    k_cv2: Cbs,
    k_cv3: Cbs,
    k_m: [Bottleneck; 2],
}

impl C3k2 {
    fn load(bk: &mut Bank, p: &str, c1: i64, c2: i64, e: f64) -> Result<Self> {
        let c = (c2 as f64 * e) as i64;
        let h = c / 2; // C3k's hidden channels (e = 0.5)
        let m = format!("{p}.m.0");
        Ok(C3k2 {
            cv1: Cbs::load(bk, &format!("{p}.cv1"), conv(c1, 2 * c, 1, 1))?,
            cv2: Cbs::load(bk, &format!("{p}.cv2"), conv(3 * c, c2, 1, 1))?,
            k_cv1: Cbs::load(bk, &format!("{m}.cv1"), conv(c, h, 1, 1))?,
            k_cv2: Cbs::load(bk, &format!("{m}.cv2"), conv(c, h, 1, 1))?,
            k_cv3: Cbs::load(bk, &format!("{m}.cv3"), conv(2 * h, c, 1, 1))?,
            k_m: [
                Bottleneck::load(bk, &format!("{m}.m.0"), h)?,
                Bottleneck::load(bk, &format!("{m}.m.1"), h)?,
            ],
        })
    }
    fn fwd(&self, x: &Tensor, t: bool) -> Result<Tensor> {
        let y = self.cv1.fwd(x, t)?.f_chunk(2, 1)?;
        let (a, b) = (&y[0], &y[1]);
        let mut k = self.k_cv1.fwd(b, t)?;
        for bt in &self.k_m {
            k = bt.fwd(&k, t)?;
        }
        let k = self
            .k_cv3
            .fwd(&Tensor::f_cat(&[k, self.k_cv2.fwd(b, t)?], 1)?, t)?;
        self.cv2.fwd(&Tensor::f_cat(&[a, b, &k], 1)?, t)
    }
}

/// SPPF(c1, c2, k=5, n=3): cv1 is linear in ultralytics 8.4.51.
struct Sppf {
    cv1: Cbs,
    cv2: Cbs,
}

impl Sppf {
    fn fwd(&self, x: &Tensor, t: bool) -> Result<Tensor> {
        let mut y = vec![self.cv1.fwd(x, t)?];
        for _ in 0..3 {
            let last = y.last().context("sppf")?;
            let m = last.f_max_pool2d([5, 5], [1, 1], [2, 2], [1, 1], false)?;
            y.push(m);
        }
        self.cv2.fwd(&Tensor::f_cat(&y, 1)?, t)
    }
}

/// C2PSA(512, 512, n=1): one PSABlock(256, attn_ratio 0.5, 4 heads) on half the channels.
struct C2psa {
    cv1: Cbs,
    cv2: Cbs,
    qkv: Cbs,
    proj: Cbs,
    pe: Cbs,
    ffn0: Cbs,
    ffn1: Cbs,
    c: i64,
}

const HEADS: i64 = 4;
const KEY_DIM: i64 = 32;
const HEAD_DIM: i64 = 64;

impl C2psa {
    fn load(bk: &mut Bank, p: &str, c1: i64) -> Result<Self> {
        let c = c1 / 2;
        let m = format!("{p}.m.0");
        let lin = |c1, c2, k| Spec {
            act: false,
            ..conv(c1, c2, k, 1)
        };
        Ok(C2psa {
            cv1: Cbs::load(bk, &format!("{p}.cv1"), conv(c1, 2 * c, 1, 1))?,
            cv2: Cbs::load(bk, &format!("{p}.cv2"), conv(2 * c, c1, 1, 1))?,
            qkv: Cbs::load(
                bk,
                &format!("{m}.attn.qkv"),
                lin(c, c + 2 * HEADS * KEY_DIM, 1),
            )?,
            proj: Cbs::load(bk, &format!("{m}.attn.proj"), lin(c, c, 1))?,
            pe: Cbs::load(
                bk,
                &format!("{m}.attn.pe"),
                Spec {
                    dw: true,
                    ..lin(c, c, 3)
                },
            )?,
            ffn0: Cbs::load(bk, &format!("{m}.ffn.0"), conv(c, 2 * c, 1, 1))?,
            ffn1: Cbs::load(bk, &format!("{m}.ffn.1"), lin(2 * c, c, 1))?,
            c,
        })
    }
    fn attn(&self, x: &Tensor, t: bool) -> Result<Tensor> {
        let (b, c, h, w) = x.size4()?;
        let n = h * w;
        let qkv = self
            .qkv
            .fwd(x, t)?
            .f_view([b, HEADS, 2 * KEY_DIM + HEAD_DIM, n])?;
        let s = qkv.f_split_with_sizes([KEY_DIM, KEY_DIM, HEAD_DIM], 2)?;
        let (q, k, v) = (&s[0], &s[1], &s[2]);
        let a = q
            .f_transpose(-2, -1)?
            .f_matmul(k)?
            .f_mul_scalar((KEY_DIM as f64).powf(-0.5))?
            .f_softmax(-1, None::<Kind>)?;
        let y = v
            .f_matmul(&a.f_transpose(-2, -1)?)?
            .f_view([b, c, h, w])?
            .f_add(&self.pe.fwd(&v.f_reshape([b, c, h, w])?, t)?)?;
        self.proj.fwd(&y, t)
    }
    fn fwd(&self, x: &Tensor, t: bool) -> Result<Tensor> {
        let s = self
            .cv1
            .fwd(x, t)?
            .f_split_with_sizes([self.c, self.c], 1)?;
        let (a, b) = (&s[0], &s[1]);
        let b = b.f_add(&self.attn(b, t)?)?;
        let b = b.f_add(&self.ffn1.fwd(&self.ffn0.fwd(&b, t)?, t)?)?;
        self.cv2.fwd(&Tensor::f_cat(&[a, &b], 1)?, t)
    }
}

/// Plain nn.Conv2d 1x1 with bias (the last layer of each head branch).
struct Conv2d {
    w: Tensor,
    b: Tensor,
}

impl Conv2d {
    fn load(bk: &mut Bank, p: &str, c1: i64, c2: i64) -> Result<Self> {
        Ok(Conv2d {
            w: bk.take(&format!("{p}.weight"), &[c2, c1, 1, 1])?,
            b: bk.take(&format!("{p}.bias"), &[c2])?,
        })
    }
    fn fwd(&self, x: &Tensor) -> Result<Tensor> {
        Ok(x.f_conv2d(&self.w, Some(&self.b), [1, 1], [0, 0], [1, 1], 1)?)
    }
}

type BoxBranch = (Cbs, Cbs, Conv2d);
type ClsBranch = (Cbs, Cbs, Cbs, Cbs, Conv2d);

/// Detect(nc=2, reg_max=16, ch=(256, 512, 512)), not legacy: cv2 = box branch, cv3 = class
/// branch with depthwise convs.
struct Detect {
    cv2: Vec<BoxBranch>,
    cv3: Vec<ClsBranch>,
    dfl: Tensor,
    nc: i64,
}

impl Detect {
    fn load(bk: &mut Bank, p: &str, ch: [i64; 3], nc: i64) -> Result<Self> {
        let c2 = 16.max(ch[0] / 4).max(REG_MAX * 4);
        let c3 = ch[0].max(nc.min(100));
        let mut cv2 = vec![];
        let mut cv3 = vec![];
        for (i, &x) in ch.iter().enumerate() {
            let q = format!("{p}.cv2.{i}");
            cv2.push((
                Cbs::load(bk, &format!("{q}.0"), conv(x, c2, 3, 1))?,
                Cbs::load(bk, &format!("{q}.1"), conv(c2, c2, 3, 1))?,
                Conv2d::load(bk, &format!("{q}.2"), c2, 4 * REG_MAX)?,
            ));
            let q = format!("{p}.cv3.{i}");
            cv3.push((
                Cbs::load(
                    bk,
                    &format!("{q}.0.0"),
                    Spec {
                        dw: true,
                        ..conv(x, x, 3, 1)
                    },
                )?,
                Cbs::load(bk, &format!("{q}.0.1"), conv(x, c3, 1, 1))?,
                Cbs::load(
                    bk,
                    &format!("{q}.1.0"),
                    Spec {
                        dw: true,
                        ..conv(c3, c3, 3, 1)
                    },
                )?,
                Cbs::load(bk, &format!("{q}.1.1"), conv(c3, c3, 1, 1))?,
                Conv2d::load(bk, &format!("{q}.2"), c3, nc)?,
            ));
        }
        Ok(Detect {
            cv2,
            cv3,
            dfl: bk.take(&format!("{p}.dfl.conv.weight"), &[1, REG_MAX, 1, 1])?,
            nc,
        })
    }
}

/// The raw head of a forward pass (ultralytics Detect.forward_head): boxes (b, 64, A) as DFL
/// logits, scores (b, 2, A) as class logits, and the three feature maps P3-P5.
pub struct Head {
    pub boxes: Tensor,
    pub scores: Tensor,
    pub feats: Vec<Tensor>,
}

struct Net {
    l0: Cbs,
    l1: Cbs,
    l2: C3k2,
    l3: Cbs,
    l4: C3k2,
    l5: Cbs,
    l6: C3k2,
    l7: Cbs,
    l8: C3k2,
    l9: Sppf,
    l10: C2psa,
    l13: C3k2,
    l16: C3k2,
    l17: Cbs,
    l19: C3k2,
    l20: Cbs,
    l22: C3k2,
    det: Detect,
}

pub struct Yolo {
    pub vs: nn::VarStore,
    /// every checkpoint tensor by name (parameters are the VarStore's variables)
    pub w: BTreeMap<String, Tensor>,
    pub dev: Device,
    net: Net,
}

fn up2(x: &Tensor) -> Result<Tensor> {
    let (_, _, h, w) = x.size4()?;
    Ok(x.f_upsample_nearest2d([h * 2, w * 2], Some(2.0), Some(2.0))?)
}

/// SPPF's cv1 is linear as 8.4.51 builds it (the trainer builds the net from the yaml and loads
/// the weights, also for yolo11m.pt, whose own pickled module still has a SiLU there).
fn build(b: &mut Bank, nc: i64) -> Result<Net> {
    let m = |i: usize| format!("model.{i}");
    Ok(Net {
        l0: Cbs::load(b, &m(0), conv(3, 64, 3, 2))?,
        l1: Cbs::load(b, &m(1), conv(64, 128, 3, 2))?,
        l2: C3k2::load(b, &m(2), 128, 256, 0.25)?,
        l3: Cbs::load(b, &m(3), conv(256, 256, 3, 2))?,
        l4: C3k2::load(b, &m(4), 256, 512, 0.25)?,
        l5: Cbs::load(b, &m(5), conv(512, 512, 3, 2))?,
        l6: C3k2::load(b, &m(6), 512, 512, 0.5)?,
        l7: Cbs::load(b, &m(7), conv(512, 512, 3, 2))?,
        l8: C3k2::load(b, &m(8), 512, 512, 0.5)?,
        l9: Sppf {
            cv1: Cbs::load(
                b,
                "model.9.cv1",
                Spec {
                    act: false,
                    ..conv(512, 256, 1, 1)
                },
            )?,
            cv2: Cbs::load(b, "model.9.cv2", conv(1024, 512, 1, 1))?,
        },
        l10: C2psa::load(b, &m(10), 512)?,
        l13: C3k2::load(b, &m(13), 1024, 512, 0.5)?,
        l16: C3k2::load(b, &m(16), 1024, 256, 0.5)?,
        l17: Cbs::load(b, &m(17), conv(256, 256, 3, 2))?,
        l19: C3k2::load(b, &m(19), 768, 512, 0.5)?,
        l20: Cbs::load(b, &m(20), conv(512, 512, 3, 2))?,
        l22: C3k2::load(b, &m(22), 1024, 512, 0.5)?,
        det: Detect::load(b, &m(23), [256, 512, 512], nc)?,
    })
}

impl Yolo {
    /// From an ultralytics state dict (keys "model.N...."): parameters become trainable
    /// variables in the optimizer groups of group(), buffers plain tensors.
    /// The number of classes comes from the checkpoint's class branch.
    pub fn from_state(state: &BTreeMap<String, HostTensor>, dev: Device) -> Result<Yolo> {
        let nc = state
            .get("model.23.cv3.0.2.bias")
            .context("checkpoint has no model.23.cv3.0.2.bias")?
            .shape[0] as i64;
        let vs = nn::VarStore::new(dev);
        let mut w = BTreeMap::new();
        for (k, v) in state {
            let t = host_to(v, dev).with_context(|| k.clone())?;
            let t = if is_param(k) {
                let var = vs
                    .root()
                    .set_group(group(k))
                    .f_var_copy(&k.replace('.', "_"), &t)?;
                if frozen(k) {
                    var.set_requires_grad(false)
                } else {
                    var
                }
            } else {
                t
            };
            w.insert(k.clone(), t);
        }
        let mut bk = Bank {
            t: w.iter()
                .map(|(k, v)| (k.clone(), v.shallow_clone()))
                .collect(),
            used: BTreeSet::new(),
        };
        let net = build(&mut bk, nc)?;
        let unused: Vec<&String> =
            bk.t.keys()
                .filter(|k| !bk.used.contains(*k) && !k.ends_with("num_batches_tracked"))
                .collect();
        if !unused.is_empty() {
            bail!("checkpoint tensors not used by YOLO11m: {unused:?}");
        }
        Ok(Yolo { vs, w, dev, net })
    }

    /// The raw head (train-mode output of ultralytics' Detect) and, when asked, the output of
    /// every layer by ultralytics index. t: BatchNorm in batch-statistics mode (running
    /// statistics updated in place).
    pub fn forward_taps(
        &self,
        x: &Tensor,
        t: bool,
        taps: bool,
    ) -> Result<(Head, Vec<(String, Tensor)>)> {
        let n = &self.net;
        let mut tap = vec![];
        let mut keep = |i: usize, x: &Tensor| {
            if taps {
                tap.push((format!("model.{i}"), x.shallow_clone()));
            }
        };
        let x = n.l0.fwd(x, t)?;
        keep(0, &x);
        let x = n.l1.fwd(&x, t)?;
        keep(1, &x);
        let x = n.l2.fwd(&x, t)?;
        keep(2, &x);
        let x = n.l3.fwd(&x, t)?;
        keep(3, &x);
        let p4 = n.l4.fwd(&x, t)?;
        keep(4, &p4);
        let x = n.l5.fwd(&p4, t)?;
        keep(5, &x);
        let p6 = n.l6.fwd(&x, t)?;
        keep(6, &p6);
        let x = n.l7.fwd(&p6, t)?;
        keep(7, &x);
        let x = n.l8.fwd(&x, t)?;
        keep(8, &x);
        let x = n.l9.fwd(&x, t)?;
        keep(9, &x);
        let p10 = n.l10.fwd(&x, t)?;
        keep(10, &p10);
        let p13 = n.l13.fwd(&Tensor::f_cat(&[up2(&p10)?, p6], 1)?, t)?;
        keep(13, &p13);
        let p16 = n.l16.fwd(&Tensor::f_cat(&[up2(&p13)?, p4], 1)?, t)?;
        keep(16, &p16);
        let x = n.l17.fwd(&p16, t)?;
        keep(17, &x);
        let p19 = n.l19.fwd(&Tensor::f_cat(&[x, p13], 1)?, t)?;
        keep(19, &p19);
        let x = n.l20.fwd(&p19, t)?;
        keep(20, &x);
        let p22 = n.l22.fwd(&Tensor::f_cat(&[x, p10], 1)?, t)?;
        keep(22, &p22);
        let feats = vec![p16, p19, p22];
        let bs = feats[0].size()[0];
        let mut boxes = vec![];
        let mut scores = vec![];
        for (i, f) in feats.iter().enumerate() {
            let (a, b, c) = &n.det.cv2[i];
            boxes.push(
                c.fwd(&b.fwd(&a.fwd(f, t)?, t)?)?
                    .f_view([bs, 4 * REG_MAX, -1])?,
            );
            let (d0, c0, d1, c1, o) = &n.det.cv3[i];
            let y = c1.fwd(&d1.fwd(&c0.fwd(&d0.fwd(f, t)?, t)?, t)?, t)?;
            scores.push(o.fwd(&y)?.f_view([bs, n.det.nc, -1])?);
        }
        let head = Head {
            boxes: Tensor::f_cat(&boxes, -1)?,
            scores: Tensor::f_cat(&scores, -1)?,
            feats,
        };
        Ok((head, tap))
    }

    pub fn forward(&self, x: &Tensor, t: bool) -> Result<Head> {
        Ok(self.forward_taps(x, t, false)?.0)
    }

    /// Eval-mode inference output (= det_v2.onnx output0): (b, 4 + nc, A) with xywh boxes in
    /// input pixels and sigmoid class scores (Detect._inference).
    pub fn infer(&self, h: &Head) -> Result<Tensor> {
        let (anchors, strides) = make_anchors(&h.feats, 0.5)?;
        let (b, _, a) = h.boxes.size3()?;
        let d = h
            .boxes
            .f_view([b, 4, REG_MAX, a])?
            .f_transpose(2, 1)?
            .f_softmax(1, None::<Kind>)?
            .f_conv2d(&self.net.det.dfl, None::<Tensor>, [1, 1], [0, 0], [1, 1], 1)?
            .f_view([b, 4, a])?;
        let anc = anchors.f_transpose(0, 1)?.f_unsqueeze(0)?;
        let lt_rb = d.f_chunk(2, 1)?;
        let x1y1 = anc.f_sub(&lt_rb[0])?;
        let x2y2 = anc.f_add(&lt_rb[1])?;
        let cxy = x1y1.f_add(&x2y2)?.f_div_scalar(2.0)?;
        let wh = x2y2.f_sub(&x1y1)?;
        let dbox = Tensor::f_cat(&[cxy, wh], 1)?.f_mul(&strides.f_transpose(0, 1)?)?;
        Ok(Tensor::f_cat(&[dbox, h.scores.f_sigmoid()?], 1)?)
    }

    /// Trainable parameters by name (the DFL projection excluded).
    pub fn params(&self) -> Vec<(String, Tensor)> {
        self.w
            .iter()
            .filter(|(k, _)| is_param(k) && !frozen(k))
            .map(|(k, v)| (k.clone(), v.shallow_clone()))
            .collect()
    }
}

/// ultralytics make_anchors: anchor centres (A, 2) in grid units and strides (A, 1), in the
/// dtype of the feature maps.
pub fn make_anchors(feats: &[Tensor], offset: f64) -> Result<(Tensor, Tensor)> {
    let mut pts = vec![];
    let mut st = vec![];
    for (f, &s) in feats.iter().zip(&STRIDES) {
        let (_, _, h, w) = f.size4()?;
        let opt = (f.kind(), f.device());
        let sx = Tensor::f_arange(w, opt)?.f_add_scalar(offset)?;
        let sy = Tensor::f_arange(h, opt)?.f_add_scalar(offset)?;
        let g = Tensor::f_meshgrid_indexing(&[sy, sx], "ij")?;
        pts.push(Tensor::f_stack(&[&g[1], &g[0]], -1)?.f_view([-1, 2])?);
        st.push(Tensor::f_full([h * w, 1], s, opt)?);
    }
    Ok((Tensor::f_cat(&pts, 0)?, Tensor::f_cat(&st, 0)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_follow_ultralytics() {
        assert_eq!(group("model.0.conv.weight"), 0);
        assert_eq!(group("model.0.bn.weight"), 1);
        assert_eq!(group("model.0.bn.bias"), 2);
        assert_eq!(group("model.23.cv2.0.2.bias"), 2);
        assert_eq!(group("model.23.cv2.0.2.weight"), 0);
        assert!(frozen("model.23.dfl.conv.weight"));
    }

    #[test]
    fn anchors_are_cell_centres() -> Result<()> {
        let f: Vec<Tensor> = [(4, 4), (2, 2), (1, 1)]
            .iter()
            .map(|&(h, w)| Tensor::zeros([1, 1, h, w], (Kind::Float, Device::Cpu)))
            .collect();
        let (a, s) = make_anchors(&f, 0.5)?;
        assert_eq!(a.size(), [21, 2]);
        let v = Vec::<f32>::try_from(a.f_view([-1])?)?;
        assert_eq!(&v[..6], &[0.5, 0.5, 1.5, 0.5, 2.5, 0.5]);
        assert_eq!(&v[8..10], &[0.5, 1.5]);
        let sv = Vec::<f32>::try_from(s.f_view([-1])?)?;
        assert_eq!((sv[0], sv[16], sv[20]), (8.0, 16.0, 32.0));
        Ok(())
    }
}
