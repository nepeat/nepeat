//! ultralytics 8.4.51 v8DetectionLoss with its TaskAlignedAssigner (topk 10, alpha 0.5, beta 6),
//! CIoU box loss and DFL, gains box 7.5 / cls 0.5 / dfl 1.5. The ops and their order follow the
//! Python source so that torch's autocast gives every tensor the same dtype as in ultralytics
//! (fp16 anchors and decoded boxes, fp32 assigner metrics, targets rounded to fp16 for the BCE).
//! Two rewrites keep the values but drop the boolean-mask gathers (and their host syncs):
//! the per-pair metrics are computed for every (gt, anchor) pair and then masked with where(),
//! and the "one anchor, several gts" fix-up runs unconditionally (it is the identity when no
//! anchor has two gts).

use crate::model::{Head, REG_MAX, STRIDES, make_anchors};
use anyhow::Result;
use tch::{Kind, Tensor};

pub const TOPK: i64 = 10;
const ALPHA: f64 = 0.5;
const BETA: f64 = 6.0;
const EPS: f64 = 1e-9;
pub const GAIN: [f64; 3] = [7.5, 0.5, 1.5];

/// bbox_iou(box1, box2, xywh=False, CIoU=True): xyxy boxes on the last dim (broadcasting), the
/// result keeps a trailing dim of 1.
pub fn ciou(b1: &Tensor, b2: &Tensor) -> Result<Tensor> {
    let eps = 1e-7;
    let a = b1.f_chunk(4, -1)?;
    let b = b2.f_chunk(4, -1)?;
    let (b1x1, b1y1, b1x2, b1y2) = (&a[0], &a[1], &a[2], &a[3]);
    let (b2x1, b2y1, b2x2, b2y2) = (&b[0], &b[1], &b[2], &b[3]);
    let w1 = b1x2.f_sub(b1x1)?;
    let h1 = b1y2.f_sub(b1y1)?.f_add_scalar(eps)?;
    let w2 = b2x2.f_sub(b2x1)?;
    let h2 = b2y2.f_sub(b2y1)?.f_add_scalar(eps)?;
    let iw = b1x2
        .f_minimum(b2x2)?
        .f_sub(&b1x1.f_maximum(b2x1)?)?
        .f_clamp_min(0.0)?;
    let ih = b1y2
        .f_minimum(b2y2)?
        .f_sub(&b1y1.f_maximum(b2y1)?)?
        .f_clamp_min(0.0)?;
    let inter = iw.f_mul(&ih)?;
    let union = w1
        .f_mul(&h1)?
        .f_add(&w2.f_mul(&h2)?)?
        .f_sub(&inter)?
        .f_add_scalar(eps)?;
    let iou = inter.f_div(&union)?;
    let cw = b1x2.f_maximum(b2x2)?.f_sub(&b1x1.f_minimum(b2x1)?)?;
    let ch = b1y2.f_maximum(b2y2)?.f_sub(&b1y1.f_minimum(b2y1)?)?;
    let c2 = cw
        .f_pow_tensor_scalar(2)?
        .f_add(&ch.f_pow_tensor_scalar(2)?)?
        .f_add_scalar(eps)?;
    let dx = b2x1.f_add(b2x2)?.f_sub(b1x1)?.f_sub(b1x2)?;
    let dy = b2y1.f_add(b2y2)?.f_sub(b1y1)?.f_sub(b1y2)?;
    let rho2 = dx
        .f_pow_tensor_scalar(2)?
        .f_add(&dy.f_pow_tensor_scalar(2)?)?
        .f_div_scalar(4.0)?;
    let v = w2
        .f_div(&h2)?
        .f_atan()?
        .f_sub(&w1.f_div(&h1)?.f_atan()?)?
        .f_pow_tensor_scalar(2)?
        .f_mul_scalar(4.0 / (std::f64::consts::PI * std::f64::consts::PI))?;
    let alpha = {
        let _g = tch::no_grad_guard();
        v.f_div(&v.f_sub(&iou)?.f_add_scalar(1.0 + eps)?)?
    };
    Ok(iou.f_sub(&rho2.f_div(&c2)?.f_add(&v.f_mul(&alpha)?)?)?)
}

fn xyxy2xywh(x: &Tensor) -> Result<Tensor> {
    let c = x.f_unbind(-1)?;
    Ok(Tensor::f_stack(
        &[
            c[0].f_add(&c[2])?.f_div_scalar(2.0)?,
            c[1].f_add(&c[3])?.f_div_scalar(2.0)?,
            c[2].f_sub(&c[0])?,
            c[3].f_sub(&c[1])?,
        ],
        -1,
    )?)
}

fn xywh2xyxy(x: &Tensor) -> Result<Tensor> {
    let xy = x.f_narrow(-1, 0, 2)?;
    let wh = x.f_narrow(-1, 2, 2)?.f_div_scalar(2.0)?;
    Ok(Tensor::f_cat(&[xy.f_sub(&wh)?, xy.f_add(&wh)?], -1)?)
}

/// What the assigner hands the loss.
pub struct Assigned {
    pub target_labels: Tensor,
    pub target_bboxes: Tensor,
    pub target_scores: Tensor,
    pub fg_mask: Tensor,
    pub target_gt_idx: Tensor,
    /// intermediates (get_pos_mask's align metric and overlaps, the positive masks before and
    /// after the one-gt-per-anchor fix-up), kept for the golden checks
    pub align_metric: Option<Tensor>,
    pub overlaps: Option<Tensor>,
    pub mask_pos: Option<Tensor>,
    pub mask_pos_final: Option<Tensor>,
}

/// TaskAlignedAssigner.forward. pd_scores (b, A, nc) sigmoid scores, pd_bboxes (b, A, 4) xyxy
/// pixels, anc (A, 2) pixels, gt_labels (b, M, 1), gt_bboxes (b, M, 4) xyxy pixels, mask_gt
/// (b, M, 1) 0/1.
pub fn assign(
    pd_scores: &Tensor,
    pd_bboxes: &Tensor,
    anc: &Tensor,
    gt_labels: &Tensor,
    gt_bboxes: &Tensor,
    mask_gt: &Tensor,
) -> Result<Assigned> {
    let _g = tch::no_grad_guard();
    let (bs, na, nc) = pd_scores.size3()?;
    let m = gt_bboxes.size()[1];
    if m == 0 {
        let z = pd_scores.f_select(-1, 0)?.f_zeros_like()?;
        return Ok(Assigned {
            target_labels: z.f_full_like(nc as f64)?,
            target_bboxes: pd_bboxes.f_zeros_like()?,
            target_scores: pd_scores.f_zeros_like()?,
            fg_mask: z.f_to_kind(Kind::Bool)?,
            target_gt_idx: z,
            align_metric: None,
            overlaps: None,
            mask_pos: None,
            mask_pos_final: None,
        });
    }
    // select_candidates_in_gts: gt sides under the smallest stride count as the middle one
    let mut xywh = xyxy2xywh(gt_bboxes)?;
    let wh = xywh.f_narrow(-1, 2, 2)?;
    let small = wh.f_lt(STRIDES[0])?.f_mul(mask_gt)?.f_to_kind(Kind::Bool)?;
    let mid = Tensor::f_scalar_tensor(STRIDES[1], (xywh.kind(), xywh.device()))?;
    let wh = mid.f_where_self(&small, &wh)?;
    xywh = Tensor::f_cat(&[xywh.f_narrow(-1, 0, 2)?, wh], -1)?;
    let g = xywh2xyxy(&xywh)?;
    let lt_rb = g.f_view([-1, 1, 4])?.f_chunk(2, 2)?;
    let c = anc.f_unsqueeze(0)?;
    let deltas =
        Tensor::f_cat(&[c.f_sub(&lt_rb[0])?, lt_rb[1].f_sub(&c)?], 2)?.f_view([bs, m, na, -1])?;
    let mask_in_gts = deltas
        .f_amin([3i64].as_slice(), false)?
        .f_gt(EPS)?
        .f_to_kind(deltas.kind())?;
    // get_box_metrics on every (gt, anchor) pair, kept where the anchor is inside a real gt
    let mask = mask_in_gts.f_mul(mask_gt)?.f_to_kind(Kind::Bool)?;
    let lab = gt_labels.f_squeeze_dim(-1)?.f_to_kind(Kind::Int64)?;
    let scores = pd_scores.f_permute([0, 2, 1])?.f_gather(
        1,
        &lab.f_unsqueeze(-1)?.f_expand([bs, m, na], false)?,
        false,
    )?;
    let bbox_scores = scores.f_where_scalarother(&mask, 0.0)?;
    let iou = ciou(&gt_bboxes.f_unsqueeze(2)?, &pd_bboxes.f_unsqueeze(1)?)?
        .f_squeeze_dim(-1)?
        .f_clamp_min(0.0)?;
    let overlaps = iou
        .f_where_scalarother(&mask, 0.0)?
        .f_to_kind(pd_bboxes.kind())?;
    let bbox_scores = bbox_scores.f_to_kind(pd_scores.kind())?;
    let align = bbox_scores
        .f_pow_tensor_scalar(ALPHA)?
        .f_mul(&overlaps.f_pow_tensor_scalar(BETA)?)?;
    // select_topk_candidates
    let (_, mut idx) = align.f_topk(TOPK, -1, true, true)?;
    let topk_mask = mask_gt
        .f_expand([bs, m, TOPK], false)?
        .f_to_kind(Kind::Bool)?;
    let _ = idx.f_masked_fill_(&topk_mask.f_logical_not()?, 0)?;
    let mut count = Tensor::f_zeros(align.size(), (Kind::Int8, align.device()))?;
    let ones = Tensor::f_ones([bs, m, 1], (Kind::Int8, align.device()))?;
    for k in 0..TOPK {
        let _ = count.f_scatter_add_(-1, &idx.f_narrow(-1, k, 1)?, &ones)?;
    }
    let _ = count.f_masked_fill_(&count.f_gt(1)?, 0)?;
    let mask_topk = count.f_to_kind(align.kind())?;
    let mut mask_pos = mask_topk.f_mul(&mask_in_gts)?.f_mul(mask_gt)?;
    let mask_pos0 = mask_pos.shallow_clone();
    // select_highest_overlaps
    let fg = mask_pos.f_sum_dim_intlist([-2i64].as_slice(), false, None::<Kind>)?;
    let multi = fg.f_unsqueeze(1)?.f_gt(1)?.f_expand([bs, m, na], false)?;
    let best = overlaps.f_argmax(1, false)?;
    let is_max = mask_pos
        .f_zeros_like()?
        .f_scatter_value(1, &best.f_unsqueeze(1)?, 1.0)?;
    mask_pos = is_max
        .f_where_self(&multi, &mask_pos)?
        .f_to_kind(Kind::Float)?;
    let fg_mask = mask_pos.f_sum_dim_intlist([-2i64].as_slice(), false, None::<Kind>)?;
    let target_gt_idx = mask_pos.f_argmax(-2, false)?;
    // get_targets
    let bind = Tensor::f_arange(bs, (Kind::Int64, gt_labels.device()))?.f_unsqueeze(-1)?;
    let flat = target_gt_idx.f_add(&bind.f_mul_scalar(m)?)?;
    let target_labels = gt_labels
        .f_to_kind(Kind::Int64)?
        .f_flatten(0, -1)?
        .f_index(&[Some(&flat)])?
        .f_clamp_min(0)?;
    let target_bboxes = gt_bboxes.f_view([-1, 4])?.f_index(&[Some(&flat)])?;
    let ts = Tensor::f_zeros([bs, na, nc], (Kind::Int64, gt_labels.device()))?.f_scatter_value(
        2,
        &target_labels.f_unsqueeze(-1)?,
        1,
    )?;
    let fgm = fg_mask.f_unsqueeze(-1)?.f_repeat([1, 1, nc])?.f_gt(0)?;
    let ts = ts.f_where_scalarother(&fgm, 0)?;
    // normalise by the best metric / best IoU of each gt
    let align_metric = align.shallow_clone();
    let align = align.f_mul(&mask_pos)?;
    let pos_align = align.f_amax([-1i64].as_slice(), true)?;
    let pos_ov = overlaps
        .f_mul(&mask_pos)?
        .f_amax([-1i64].as_slice(), true)?;
    let norm = align
        .f_mul(&pos_ov)?
        .f_div(&pos_align.f_add_scalar(EPS)?)?
        .f_amax([-2i64].as_slice(), false)?
        .f_unsqueeze(-1)?;
    Ok(Assigned {
        target_labels,
        target_bboxes,
        target_scores: ts.f_mul(&norm)?,
        fg_mask: fg_mask.f_to_kind(Kind::Bool)?,
        target_gt_idx,
        align_metric: Some(align_metric),
        overlaps: Some(overlaps),
        mask_pos: Some(mask_pos0),
        mask_pos_final: Some(mask_pos),
    })
}

/// Ground truth of a batch: for each image its (class, cx, cy, w, h) rows, normalised xywh.
pub type Labels = [Vec<[f32; 5]>];

/// (b, M, 5) padded host tensor of class + normalised xywh (v8DetectionLoss.preprocess input).
pub fn pad_labels(labels: &Labels) -> Result<Tensor> {
    let bs = labels.len();
    let m = labels.iter().map(Vec::len).max().unwrap_or(0);
    let mut v = vec![0f32; bs * m * 5];
    for (i, l) in labels.iter().enumerate() {
        for (j, r) in l.iter().enumerate() {
            v[(i * m + j) * 5..(i * m + j + 1) * 5].copy_from_slice(r);
        }
    }
    Ok(Tensor::f_from_slice(&v)?.f_reshape([bs as i64, m as i64, 5])?)
}

/// DFLoss: distribution focal loss of (n, 16) logits against (n, 4) clamped distances.
fn dfl(pred: &Tensor, target: &Tensor) -> Result<Tensor> {
    let t = target.f_clamp(0.0, (REG_MAX - 1) as f64 - 0.01)?;
    let tl = t.f_to_kind(Kind::Int64)?;
    let tr = tl.f_add_scalar(1)?;
    let wl = tr.f_sub(&t)?;
    let wr = wl.f_neg()?.f_add_scalar(1.0)?;
    let ce = |y: &Tensor| -> Result<Tensor> {
        Ok(pred
            .f_cross_entropy_loss(
                &y.f_view([-1])?,
                None::<Tensor>,
                tch::Reduction::None,
                -100,
                0.0,
            )?
            .f_view_as(y)?)
    };
    Ok(ce(&tl)?
        .f_mul(&wl)?
        .f_add(&ce(&tr)?.f_mul(&wr)?)?
        .f_mean_dim([-1i64].as_slice(), true, None::<Kind>)?)
}

/// The assigner's inputs as the loss built them (for the golden checks).
pub struct AssignIn {
    pub pd_scores: Tensor,
    pub pd_bboxes: Tensor,
    pub anc_points: Tensor,
    pub gt_labels: Tensor,
    pub gt_bboxes: Tensor,
    pub mask_gt: Tensor,
}

pub struct LossOut {
    /// sum of the weighted items times the batch size (what ultralytics backpropagates)
    pub total: Tensor,
    /// box, cls, dfl with their gains, detached
    pub items: Tensor,
    pub target_scores_sum: Tensor,
    pub fg_count: Tensor,
    pub input: AssignIn,
    pub assigned: Assigned,
}

/// v8DetectionLoss.loss. gt: pad_labels on the head's device.
pub fn detection_loss(h: &Head, gt: &Tensor) -> Result<LossOut> {
    let pred_distri = h.boxes.f_permute([0, 2, 1])?.f_contiguous()?;
    let pred_scores = h.scores.f_permute([0, 2, 1])?.f_contiguous()?;
    let (anc, stride) = make_anchors(&h.feats, 0.5)?;
    let dtype = pred_scores.kind();
    let (bs, na, _) = pred_scores.size3()?;
    let (_, _, fh, fw) = h.feats[0].size4()?;
    let dev = pred_scores.device();
    let imgsz = Tensor::f_from_slice(&[fh as f32, fw as f32])?
        .f_to_device(dev)?
        .f_to_kind(dtype)?
        .f_mul_scalar(STRIDES[0])?;
    let m = gt.size()[1];
    let lab = gt.f_narrow(-1, 0, 1)?;
    let scale = imgsz.f_index_select(
        0,
        &Tensor::f_from_slice(&[1i64, 0, 1, 0])?.f_to_device(dev)?,
    )?;
    let gtb = xywh2xyxy(&gt.f_narrow(-1, 1, 4)?.f_mul(&scale)?.f_to_kind(gt.kind())?)?;
    let mask_gt = gtb
        .f_sum_dim_intlist([2i64].as_slice(), true, None::<Kind>)?
        .f_gt(0.0)?
        .f_to_kind(gtb.kind())?;
    // bbox_decode: DFL expectation, then distances around the anchors
    let proj = Tensor::f_arange(REG_MAX, (Kind::Float, dev))?.f_to_kind(pred_distri.kind())?;
    let dist = pred_distri
        .f_view([bs, na, 4, REG_MAX])?
        .f_softmax(3, None::<Kind>)?
        .f_matmul(&proj)?;
    let lt_rb = dist.f_chunk(2, -1)?;
    let pred_bboxes = Tensor::f_cat(&[anc.f_sub(&lt_rb[0])?, anc.f_add(&lt_rb[1])?], -1)?;
    let input = AssignIn {
        pd_scores: pred_scores.f_detach()?.f_sigmoid()?,
        pd_bboxes: pred_bboxes
            .f_detach()?
            .f_mul(&stride)?
            .f_to_kind(gtb.kind())?,
        anc_points: anc.f_mul(&stride)?,
        gt_labels: lab,
        gt_bboxes: gtb,
        mask_gt,
    };
    let a = assign(
        &input.pd_scores,
        &input.pd_bboxes,
        &input.anc_points,
        &input.gt_labels,
        &input.gt_bboxes,
        &input.mask_gt,
    )?;
    let _ = m;
    let tss = a.target_scores.f_sum(Kind::Float)?.f_clamp_min(1.0)?;
    let bce = pred_scores.f_binary_cross_entropy_with_logits(
        &a.target_scores.f_to_kind(dtype)?,
        None::<Tensor>,
        None::<Tensor>,
        tch::Reduction::None,
    )?;
    let l_cls = bce.f_sum(bce.kind())?.f_div(&tss)?;
    // BboxLoss on the foreground anchors
    let fg = &a.fg_mask;
    let weight = a
        .target_scores
        .f_sum_dim_intlist([-1i64].as_slice(), false, None::<Kind>)?
        .f_index(&[Some(fg)])?
        .f_unsqueeze(-1)?;
    let tb = a.target_bboxes.f_div(&stride)?;
    let iou = ciou(
        &pred_bboxes.f_index(&[Some(fg)])?,
        &tb.f_index(&[Some(fg)])?,
    )?;
    let l_box = iou
        .f_neg()?
        .f_add_scalar(1.0)?
        .f_mul(&weight)?
        .f_sum(Kind::Float)?
        .f_div(&tss)?;
    let x1y1x2y2 = tb.f_chunk(2, -1)?;
    let ltrb = Tensor::f_cat(&[anc.f_sub(&x1y1x2y2[0])?, x1y1x2y2[1].f_sub(&anc)?], -1)?
        .f_clamp(0.0, (REG_MAX - 1) as f64 - 0.01)?;
    let l_dfl = dfl(
        &pred_distri.f_index(&[Some(fg)])?.f_view([-1, REG_MAX])?,
        &ltrb.f_index(&[Some(fg)])?,
    )?
    .f_mul(&weight)?
    .f_sum(Kind::Float)?
    .f_div(&tss)?;
    let gain = Tensor::f_from_slice(&GAIN)?
        .f_to_kind(Kind::Float)?
        .f_to_device(dev)?;
    let items = Tensor::f_stack(
        &[
            l_box.f_to_kind(Kind::Float)?,
            l_cls.f_to_kind(Kind::Float)?,
            l_dfl.f_to_kind(Kind::Float)?,
        ],
        0,
    )?
    .f_mul(&gain)?;
    let total = items.f_sum(Kind::Float)?.f_mul_scalar(bs as f64)?;
    Ok(LossOut {
        total,
        items: items.f_detach()?,
        target_scores_sum: tss,
        fg_count: a.fg_mask.f_sum(Kind::Int64)?,
        input,
        assigned: a,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tch::Device;

    fn t(v: &[f32], s: &[i64]) -> Tensor {
        Tensor::from_slice(v).reshape(s)
    }

    #[test]
    fn ciou_cases() -> Result<()> {
        // identical boxes: 1 (up to the eps terms)
        let a = t(&[10.0, 10.0, 50.0, 30.0], &[1, 4]);
        let v = ciou(&a, &a)?.double_value(&[0, 0]);
        assert!((v - 1.0).abs() < 1e-6, "{v}");
        // same aspect, shifted by half a width: IoU 1/3, centre term d^2/c^2 = 20^2/(60^2+20^2)
        let b = t(&[30.0, 10.0, 70.0, 30.0], &[1, 4]);
        let v = ciou(&a, &b)?.double_value(&[0, 0]);
        let want = 1.0 / 3.0 - 400.0 / (3600.0 + 400.0);
        assert!((v - want).abs() < 1e-5, "{v} vs {want}");
        Ok(())
    }

    #[test]
    fn dfl_integer_target_is_cross_entropy() -> Result<()> {
        // logits favouring bin 3; target 3.0 -> all weight on bin 3
        let mut l = vec![0f32; 16];
        l[3] = 2.0;
        let p = t(&l, &[1, 16]).repeat([4, 1]);
        let y = t(&[3.0, 3.0, 3.0, 3.0], &[1, 4]);
        let got = dfl(&p, &y)?.double_value(&[0, 0]);
        let lse = (2f64.exp() + 15.0).ln();
        assert!((got - (lse - 2.0)).abs() < 1e-6, "{got}");
        Ok(())
    }

    /// One 64x48 px gt at the centre of a 640 input; the predictions are its box everywhere.
    #[test]
    fn assigner_one_box() -> Result<()> {
        let feats: Vec<Tensor> = [80, 40, 20]
            .iter()
            .map(|&s| Tensor::zeros([1, 1, s, s], (Kind::Float, Device::Cpu)))
            .collect();
        let (anc, st) = make_anchors(&feats, 0.5)?;
        let na = anc.size()[0];
        let gtb = t(&[288.0, 296.0, 352.0, 344.0], &[1, 1, 4]);
        let pd = gtb
            .reshape([1, 1, 4])
            .expand([1, na, 4], false)
            .contiguous();
        let sc = Tensor::full([1, na, 2], 0.5, (Kind::Float, Device::Cpu));
        let a = assign(
            &sc,
            &pd,
            &(&anc * &st),
            &t(&[1.0], &[1, 1, 1]),
            &gtb,
            &t(&[1.0], &[1, 1, 1]),
        )?;
        let nfg = a.fg_mask.sum(Kind::Int64).int64_value(&[]);
        assert_eq!(nfg, TOPK, "every in-box anchor ties, topk keeps 10");
        // positives are inside the box and get the cat class
        let idx = a.fg_mask.view([-1]).nonzero().view([-1]);
        let pts = (&anc * &st).index_select(0, &idx);
        let xs = Vec::<f32>::try_from(pts.select(1, 0))?;
        let ys = Vec::<f32>::try_from(pts.select(1, 1))?;
        assert!(
            xs.iter().all(|&x| x > 288.0 && x < 352.0)
                && ys.iter().all(|&y| y > 296.0 && y < 344.0)
        );
        let cls = a.target_scores.index_select(1, &idx).sum_dim_intlist(
            [0i64, 1].as_slice(),
            false,
            None::<Kind>,
        );
        let c = Vec::<f32>::try_from(cls)?;
        assert_eq!(c[0], 0.0);
        // perfect boxes: normalised alignment = IoU = 1 for the best anchor
        assert!((c[1] as f64 - TOPK as f64).abs() < 1e-3, "{c:?}");
        Ok(())
    }

    /// A 4 px wide gt is widened to the 16 px middle stride before the in-box test.
    #[test]
    fn small_gt_side_widened() -> Result<()> {
        // anchors at x 300, 307, 309 on the gt's row, nine more far away
        let mut v = vec![300.0, 300.0, 307.0, 300.0, 309.0, 300.0];
        for i in 0..9 {
            v.extend([100.0 + 10.0 * i as f32, 100.0]);
        }
        let anc = t(&v, &[12, 2]);
        let gtb = t(&[298.0, 290.0, 302.0, 310.0], &[1, 1, 4]);
        let pd = gtb.expand([1, 12, 4], false).contiguous();
        let sc = Tensor::full([1, 12, 2], 0.5, (Kind::Float, Device::Cpu));
        let a = assign(
            &sc,
            &pd,
            &anc,
            &t(&[0.0], &[1, 1, 1]),
            &gtb,
            &t(&[1.0], &[1, 1, 1]),
        )?;
        let fg = Vec::<bool>::try_from(a.fg_mask.view([-1]))?;
        assert_eq!(
            &fg[..3],
            &[true, true, false],
            "x 307 is inside 300 +- 8, 309 is not"
        );
        assert!(!fg[3..].iter().any(|&f| f));
        Ok(())
    }

    #[test]
    fn empty_targets_give_cls_loss_only() -> Result<()> {
        let feats: Vec<Tensor> = [8, 4, 2]
            .iter()
            .map(|&s| Tensor::zeros([2, 1, s, s], (Kind::Float, Device::Cpu)))
            .collect();
        let na = 64 + 16 + 4;
        let h = Head {
            boxes: Tensor::zeros([2, 64, na], (Kind::Float, Device::Cpu)),
            scores: Tensor::zeros([2, 2, na], (Kind::Float, Device::Cpu)),
            feats,
        };
        let gt = pad_labels(&[vec![], vec![]])?;
        let o = detection_loss(&h, &gt)?;
        let (total, it) = (o.total, Vec::<f32>::try_from(o.items)?);
        // BCE(0, 0) = ln 2 per element, 2*84*2 elements, / max(0, 1), * 0.5
        let want = (2 * na * 2) as f64 * std::f64::consts::LN_2 * 0.5;
        assert_eq!((it[0], it[2]), (0.0, 0.0));
        assert!((it[1] as f64 - want).abs() < 1e-2, "{it:?} vs {want}");
        assert!((total.double_value(&[]) - 2.0 * want).abs() < 1e-1);
        Ok(())
    }
}
