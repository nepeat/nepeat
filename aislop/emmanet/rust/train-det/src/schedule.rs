//! The iteration schedule of ultralytics' trainer for det_v2's recipe: warm-up (linear LR from
//! warmup_bias_lr for biases / 0 for the rest, momentum 0.8 -> 0.937, gradient accumulation
//! 1 -> nbs / batch) over max(round(0.5 * nb), 100) iterations, then the cosine factor per epoch
//! (LambdaLR stepped at each epoch start), an optimizer step whenever ni - last_step >= accumulate,
//! mosaic off for the last close_mosaic epochs, EMA decay 0.9999 * (1 - exp(-updates / 2000)).

pub const LR0: f64 = 0.003;
pub const LRF: f64 = 0.05;
pub const MOMENTUM: f64 = 0.937;
pub const WEIGHT_DECAY: f64 = 0.0005;
const WARMUP_EPOCHS: f64 = 0.5;
const WARMUP_MOMENTUM: f64 = 0.8;
const WARMUP_BIAS_LR: f64 = 0.1;
pub const NBS: usize = 64;
pub const CLOSE_MOSAIC: usize = 2;

/// Python's round(): half to even.
pub fn py_round(x: f64) -> f64 {
    x.round_ties_even()
}

fn interp(x: f64, x1: f64, y0: f64, y1: f64) -> f64 {
    // np.interp on [0, x1]
    if x <= 0.0 {
        y0
    } else if x >= x1 {
        y1
    } else {
        y0 + (y1 - y0) * (x / x1)
    }
}

/// one_cycle(1, lrf, epochs)
pub fn lf(epoch: usize, epochs: usize) -> f64 {
    ((1.0 - (epoch as f64 * std::f64::consts::PI / epochs as f64).cos()) / 2.0).max(0.0)
        * (LRF - 1.0)
        + 1.0
}

/// Weight decay of group 0 (scaled by batch * accumulate / nbs: 1 at batch 16).
pub fn weight_decay(batch: usize) -> f64 {
    let acc = (py_round(NBS as f64 / batch as f64) as usize).max(1);
    WEIGHT_DECAY * (batch * acc) as f64 / NBS as f64
}

#[derive(Clone, Debug, PartialEq)]
pub struct Iter {
    pub epoch: usize,
    pub i: usize,
    pub ni: usize,
    pub accumulate: usize,
    pub step: bool,
    /// weight, bn, bias
    pub lr: [f64; 3],
    pub momentum: f64,
    pub mosaic: bool,
}

pub struct Schedule {
    pub nb: usize,
    pub nw: usize,
    pub epochs: usize,
    batch: usize,
    last_step: i64,
    accumulate: usize,
    lr: [f64; 3],
    momentum: f64,
}

impl Schedule {
    pub fn new(n_images: usize, batch: usize, epochs: usize) -> Schedule {
        let nb = n_images.div_ceil(batch);
        let nw = (py_round(WARMUP_EPOCHS * nb as f64) as usize).max(100);
        let acc = (py_round(NBS as f64 / batch as f64) as usize).max(1);
        Schedule {
            nb,
            nw,
            epochs,
            batch,
            last_step: -1,
            accumulate: acc,
            lr: [LR0; 3],
            momentum: MOMENTUM,
        }
    }

    /// The settings of iteration i of an epoch (call in order).
    pub fn at(&mut self, epoch: usize, i: usize) -> Iter {
        let ni = i + self.nb * epoch;
        if i == 0 {
            self.lr = [LR0 * lf(epoch, self.epochs); 3];
        }
        if ni <= self.nw {
            let x = ni as f64;
            let xw = self.nw as f64;
            self.accumulate =
                (py_round(interp(x, xw, 1.0, NBS as f64 / self.batch as f64)) as usize).max(1);
            let target = LR0 * lf(epoch, self.epochs);
            self.lr = [
                interp(x, xw, 0.0, target),
                interp(x, xw, 0.0, target),
                interp(x, xw, WARMUP_BIAS_LR, target),
            ];
            self.momentum = interp(x, xw, WARMUP_MOMENTUM, MOMENTUM);
        }
        let step = ni as i64 - self.last_step >= self.accumulate as i64;
        if step {
            self.last_step = ni as i64;
        }
        Iter {
            epoch,
            i,
            ni,
            accumulate: self.accumulate,
            step,
            lr: self.lr,
            momentum: self.momentum,
            mosaic: epoch + CLOSE_MOSAIC < self.epochs,
        }
    }
}

/// ModelEMA decay after the given number of updates.
pub fn ema_decay(updates: u64) -> f64 {
    0.9999 * (1.0 - (-(updates as f64) / 2000.0).exp())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn det_v2_numbers() {
        let s = Schedule::new(73454, 16, 5);
        assert_eq!((s.nb, s.nw), (4591, 2296));
        assert_eq!(weight_decay(16), 0.0005);
        assert!((LR0 * lf(1, 5) - 0.0027278492169843).abs() < 1e-15);
        assert!((ema_decay(1) - 0.000499825033328626).abs() < 1e-15);
    }

    #[test]
    fn steps_per_epoch() {
        let mut s = Schedule::new(73454, 16, 5);
        let per: Vec<usize> = (0..5)
            .map(|e| (0..s.nb).filter(|&i| s.at(e, i).step).count())
            .collect();
        assert_eq!(per, vec![1690, 1148, 1147, 1148, 1148]);
    }
}
