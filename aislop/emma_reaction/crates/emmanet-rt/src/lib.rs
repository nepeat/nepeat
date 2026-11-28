#![forbid(unsafe_code)]
//! emmanet inference on ONNX Runtime: the per-event path of the live debug feed.
//! Every number the pipeline needs comes from the exporter's `spec.json` (see [`spec`]).

pub mod detect;
pub mod draw;
pub mod engine;
pub mod hershey;
pub mod identity;
pub mod image;
pub mod pipeline;
pub mod pngio;
pub mod sam;
pub mod spec;
pub mod track;
pub mod video;

pub use pipeline::{Choice, Models, Timings};
