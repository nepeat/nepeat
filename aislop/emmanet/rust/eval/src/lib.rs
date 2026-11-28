#![forbid(unsafe_code)]
//! emmanet evaluation in Rust: the identity, detector and end-to-end reports of
//! emmanet/evaluate.py and emmanet/eval_det.py, with all model execution on emmanet-rt
//! (ONNX Runtime). The metric code reproduces numpy/scikit-learn's definitions (see [`np`]);
//! [`causal`] holds evaluate.py's causal shortcut checks.

pub mod causal;
pub mod data;
pub mod det;
pub mod diff;
pub mod e2e;
pub mod id;
pub mod np;
pub mod pyfmt;
pub mod run;
