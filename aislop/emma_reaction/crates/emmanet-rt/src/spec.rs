//! `spec.json`, written by the exporter (aislop/emmanet): every number the runtime uses.
//!
//! Structured fields are read by path. A few numbers were only stated in the spec's rule text
//! in spec 0.1.0; for those the value from that text is the fallback below, and every fallback
//! that is used is listed in `Spec::defaulted` (logged at load) so a spec change cannot be
//! silently ignored.

use crate::draw::Colour;
use anyhow::{Context, Result, bail};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Letterbox {
    pub width: usize,
    pub height: usize,
    /// Some(stride) = minimal rectangle (ultralytics auto=True)
    pub stride: Option<usize>,
    pub center: bool,
    pub scaleup: bool,
    pub pad: u8,
}

#[derive(Clone, Debug)]
pub struct Detector {
    pub onnx: PathBuf,
    /// the FP16 graph (what infer.py runs), when the spec lists one
    pub onnx_fp16: Option<PathBuf>,
    pub input: String,
    pub output: String,
    pub letterbox: Letterbox,
    pub conf: f32,
    pub iou: f32,
    pub max_nms: usize,
    pub max_det: usize,
    pub max_wh: f32,
    pub box_decimals: usize,
    pub conf_decimals: usize,
}

#[derive(Clone, Debug)]
pub struct Identity {
    pub onnx: PathBuf,
    /// the FP16 graph (FP32 inputs/outputs), when the spec lists one
    pub onnx_fp16: Option<PathBuf>,
    pub input: String,
    pub output: String,
    pub size: usize,
    pub pad: f64,
    pub square: bool,
    pub mean: [f32; 3],
    pub std: [f32; 3],
    pub threshold: f64,
    pub unsure: f64,
    /// Average a horizontal mirror score for crops this close to the Emma threshold.
    pub mirror_margin: Option<f64>,
    pub score_decimals: usize,
}

#[derive(Clone, Debug)]
pub struct Sam {
    pub encoder: PathBuf,
    /// the FP16 encoder graph (FP32 inputs/outputs), when the spec lists one
    pub encoder_fp16: Option<PathBuf>,
    pub decoder: PathBuf,
    pub letterbox: Letterbox,
    pub mean: [f32; 3],
    pub std: [f32; 3],
    pub point_labels: [f32; 2],
    pub score_min_exclusive: f32,
    pub mask_threshold: f32,
    pub low_res: usize,
    /// tensor names from the spec when it gives them (else taken from the graphs)
    pub names: Value,
}

#[derive(Clone, Debug)]
pub struct Tracker {
    /// Gate video labels on two adjacent passing observations of the same track.
    pub confirm_emma: bool,
    /// Use per-track acquisition and release for video identity.
    pub persist_emma: bool,
    pub iou_thr: f64,
    pub smooth: usize,
    pub max_age_min: usize,
    pub max_age_fps_factor: f64,
    pub decimals: usize,
}

#[derive(Clone, Debug)]
pub struct LabelPad {
    pub above: i32,
    pub need: i32,
    pub below: i32,
    pub box_right: i32,
    pub text_x: i32,
}

#[derive(Clone, Debug)]
pub struct Drawing {
    pub green: Colour,
    pub yellow: Colour,
    pub red: Colour,
    pub grey: Colour,
    pub text_colour: Colour,
    pub lw_min: i32,
    pub lw_div: f64,
    pub font_scale_min: f64,
    pub font_scale_div: f64,
    pub text_thickness_min: i32,
    pub text_thickness_div: i32,
    pub dash_per_lw: i32,
    pub gap_per_lw: i32,
    pub contour_min: i32,
    pub contour_div: f64,
    pub wash: f64,
    pub edge: f64,
    pub label: LabelPad,
}

#[derive(Clone, Debug)]
pub struct Spec {
    pub dir: PathBuf,
    pub version: String,
    pub classes: Vec<String>,
    pub cat_class: usize,
    pub det: Detector,
    pub id: Identity,
    pub sam: Sam,
    pub tracker: Tracker,
    pub draw: Drawing,
    /// fields the spec did not give, with the fallback used
    pub defaulted: Vec<String>,
}

struct Reader<'a> {
    root: &'a Value,
    defaulted: Vec<String>,
}

fn at<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(root, |v, k| match v {
        Value::Object(m) => m.get(k),
        Value::Array(a) => k.parse::<usize>().ok().and_then(|i| a.get(i)),
        _ => None,
    })
}

impl Reader<'_> {
    fn find(&self, paths: &[&str]) -> Option<&Value> {
        paths
            .iter()
            .find_map(|p| at(self.root, p).filter(|v| !v.is_null()))
    }
    fn f64(&self, paths: &[&str]) -> Result<f64> {
        self.find(paths)
            .and_then(Value::as_f64)
            .with_context(|| format!("spec.json: missing number {}", paths.join(" | ")))
    }
    fn f64_or(&mut self, paths: &[&str], fallback: f64) -> f64 {
        match self.find(paths).and_then(Value::as_f64) {
            Some(v) => v,
            None => {
                self.defaulted.push(format!("{} = {fallback}", paths[0]));
                fallback
            }
        }
    }
    fn bool_or(&mut self, paths: &[&str], fallback: bool) -> bool {
        match self.find(paths).and_then(Value::as_bool) {
            Some(v) => v,
            None => {
                self.defaulted.push(format!("{} = {fallback}", paths[0]));
                fallback
            }
        }
    }
    fn str(&self, paths: &[&str]) -> Result<String> {
        self.find(paths)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .with_context(|| format!("spec.json: missing string {}", paths.join(" | ")))
    }
    fn str_or(&mut self, paths: &[&str], fallback: &str) -> String {
        match self.find(paths).and_then(Value::as_str) {
            Some(v) => v.to_owned(),
            None => {
                self.defaulted.push(format!("{} = {fallback:?}", paths[0]));
                fallback.to_owned()
            }
        }
    }
    fn triple(&self, paths: &[&str]) -> Result<[f64; 3]> {
        let v = self
            .find(paths)
            .and_then(Value::as_array)
            .with_context(|| format!("spec.json: missing triple {}", paths.join(" | ")))?;
        let n: Vec<f64> = v.iter().filter_map(Value::as_f64).collect();
        match n.as_slice() {
            [a, b, c] => Ok([*a, *b, *c]),
            _ => bail!("spec.json: {} is not three numbers", paths[0]),
        }
    }
    fn triple_or(&mut self, paths: &[&str], fallback: [f64; 3]) -> Result<[f64; 3]> {
        if self.find(paths).is_some() {
            self.triple(paths)
        } else {
            self.defaulted.push(format!("{} = {fallback:?}", paths[0]));
            Ok(fallback)
        }
    }
    fn letterbox(
        &mut self,
        base: &str,
        size: f64,
        auto: bool,
        stride: f64,
        center: bool,
    ) -> Letterbox {
        let p = |k: &str| format!("{base}.{k}");
        let size = self
            .find(&[&p("size")])
            .and_then(Value::as_f64)
            .unwrap_or(size) as usize;
        let auto = self.bool_or(&[&p("auto")], auto);
        let stride = if auto {
            self.f64_or(&[&p("stride")], stride) as usize
        } else {
            0
        };
        Letterbox {
            width: size,
            height: size,
            stride: auto.then_some(stride.max(1)),
            center: self.bool_or(&[&p("center")], center),
            scaleup: self.bool_or(&[&p("scaleup")], true),
            pad: self.f64_or(&[&p("pad_value"), &p("padding_value")], 114.0) as u8,
        }
    }
}

fn bgr(c: [f64; 3]) -> Colour {
    [c[2] as u8, c[1] as u8, c[0] as u8]
}

fn f3(c: [f64; 3]) -> [f32; 3] {
    c.map(|v| v as f32)
}

impl Spec {
    /// Read `dir/spec.json`; model paths are resolved against `dir`.
    pub fn load(dir: &Path) -> Result<Spec> {
        let path = dir.join("spec.json");
        let text = std::fs::read_to_string(&path)
            .with_context(|| format!("reading {}", path.display()))?;
        let root: Value =
            serde_json::from_str(&text).with_context(|| format!("parsing {}", path.display()))?;
        Self::from_value(dir, &root)
    }

    pub fn from_value(dir: &Path, root: &Value) -> Result<Spec> {
        let mut r = Reader {
            root,
            defaulted: vec![],
        };
        let classes: Vec<String> = r
            .find(&["classes.names"])
            .and_then(Value::as_array)
            .context("spec.json: classes.names")?
            .iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect();
        let cat_class = r.f64(&["classes.cat_class_id"])? as usize;
        if cat_class >= classes.len() {
            bail!("spec.json: cat_class_id {cat_class} outside {classes:?}");
        }
        let imgsz = r.f64(&["detector.imgsz"])?;
        let det = Detector {
            onnx: dir.join(r.str(&["detector.onnx"])?),
            onnx_fp16: r
                .find(&["detector.onnx_fp16_alternative.file"])
                .and_then(Value::as_str)
                .map(|f| dir.join(f)),
            input: r.str(&["detector.input.name"])?,
            output: r.str(&["detector.output.name"])?,
            letterbox: {
                let mut lb = r.letterbox("detector.letterbox", imgsz, true, 32.0, true);
                // new_shape is (h, w) as in ultralytics; default square imgsz
                let shape = r
                    .find(&["detector.letterbox.new_shape"])
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_f64).collect::<Vec<_>>());
                let (h, w) = match shape.as_deref() {
                    Some([h, w]) => (*h, *w),
                    _ => (imgsz, imgsz),
                };
                lb.width = w as usize;
                lb.height = h as usize;
                lb
            },
            conf: r.f64(&["detector.postprocess.conf"])? as f32,
            iou: r.f64(&["detector.postprocess.nms.iou"])? as f32,
            max_nms: r.f64(&["detector.postprocess.nms.max_nms"])? as usize,
            max_det: r.f64(&["detector.postprocess.nms.max_det"])? as usize,
            max_wh: r.f64_or(&["detector.postprocess.nms.max_wh"], 7680.0) as f32,
            box_decimals: r.f64_or(&["detector.postprocess.box_decimals"], 1.0) as usize,
            conf_decimals: r.f64_or(&["detector.postprocess.conf_decimals"], 4.0) as usize,
        };
        let id = Identity {
            mirror_margin: match r.find(&["identity.mirror_margin"]) {
                None => None,
                Some(v) => Some(
                    v.as_f64()
                        .filter(|x| (0.0..=1.0).contains(x))
                        .context("identity.mirror_margin must be a number between 0 and 1")?,
                ),
            },
            onnx: dir.join(r.str(&["identity.onnx"])?),
            onnx_fp16: r
                .find(&["identity.onnx_fp16_alternative.file"])
                .and_then(Value::as_str)
                .map(|f| dir.join(f)),
            input: r.str(&["identity.input.name"])?,
            output: r.str(&["identity.output.name"])?,
            size: r.f64(&["identity.crop.resize.size", "identity.input.shape.2"])? as usize,
            pad: r.f64_or(&["identity.crop.pad"], 0.10),
            square: r.bool_or(&["identity.crop.square"], true),
            mean: f3(r.triple(&["identity.crop.normalise.mean"])?),
            std: f3(r.triple(&["identity.crop.normalise.std"])?),
            threshold: r.f64(&["identity.emma_threshold"])?,
            unsure: r.f64(&["identity.unsure_cut"])?,
            score_decimals: r.f64_or(&["identity.score_decimals"], 4.0) as usize,
        };
        let sam = Sam {
            encoder: dir.join(r.str(&["sam.onnx.encoder.file", "sam.onnx.encoder"])?),
            encoder_fp16: r
                .find(&["sam.onnx.encoder_fp16.file"])
                .and_then(Value::as_str)
                .map(|f| dir.join(f)),
            decoder: dir.join(r.str(&["sam.onnx.decoder.file", "sam.onnx.decoder"])?),
            letterbox: {
                let size = r.f64(&["sam.preprocess.size", "sam.preprocess.letterbox.size"])?;
                r.letterbox("sam.preprocess.letterbox", size, false, 32.0, false)
            },
            mean: f3(r.triple(&["sam.preprocess.normalise.mean"])?),
            std: f3(r.triple(&["sam.preprocess.normalise.std"])?),
            point_labels: {
                let l = r
                    .find(&["sam.prompt.point_labels"])
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_f64).collect::<Vec<_>>());
                match l.as_deref() {
                    Some([a, b]) => [*a as f32, *b as f32],
                    _ => {
                        r.defaulted.push("sam.prompt.point_labels = [2, 3]".into());
                        [2.0, 3.0]
                    }
                }
            },
            score_min_exclusive: r.f64_or(&["sam.postprocess.score_min_exclusive"], 0.25) as f32,
            mask_threshold: r.f64_or(&["sam.postprocess.mask_threshold"], 0.0) as f32,
            low_res: r.f64_or(&["sam.postprocess.low_res"], 256.0) as usize,
            names: at(root, "sam.onnx").cloned().unwrap_or(Value::Null),
        };
        let tracker = Tracker {
            confirm_emma: r
                .find(&["tracker.confirm_emma"])
                .map(|v| {
                    v.as_bool()
                        .context("tracker.confirm_emma must be a boolean")
                })
                .transpose()?
                .unwrap_or(false),
            persist_emma: r
                .find(&["tracker.persist_emma"])
                .map(|v| {
                    v.as_bool()
                        .context("tracker.persist_emma must be a boolean")
                })
                .transpose()?
                .unwrap_or(false),
            iou_thr: r.f64(&["tracker.iou_thr"])?,
            smooth: r.f64(&["tracker.smooth"])? as usize,
            max_age_min: r.f64_or(&["tracker.max_age_min"], 3.0) as usize,
            max_age_fps_factor: r.f64_or(&["tracker.max_age_fps_factor"], 1.0),
            decimals: r.f64_or(&["tracker.score_rounding", "tracker.decimals"], 4.0) as usize,
        };
        let draw = Drawing {
            green: bgr(r.triple(&["drawing.colours_bgr.green_emma"])?),
            yellow: bgr(r.triple(&["drawing.colours_bgr.yellow_unsure"])?),
            red: bgr(r.triple(&["drawing.colours_bgr.red_not_emma"])?),
            grey: bgr(r.triple(&["drawing.colours_bgr.grey_no_score"])?),
            text_colour: bgr(r.triple_or(&["drawing.text_colour_bgr"], [0.0, 0.0, 0.0])?),
            lw_min: r.f64_or(&["drawing.lw_min"], 2.0) as i32,
            lw_div: r.f64_or(&["drawing.lw_div"], 400.0),
            font_scale_min: r.f64_or(&["drawing.font_scale_min"], 0.5),
            font_scale_div: r.f64_or(&["drawing.font_scale_div"], 1600.0),
            text_thickness_min: r.f64_or(&["drawing.text_thickness_min"], 1.0) as i32,
            text_thickness_div: (r.f64_or(&["drawing.text_thickness_div"], 2.0) as i32).max(1),
            dash_per_lw: r.f64_or(&["drawing.dash_per_lw"], 6.0) as i32,
            gap_per_lw: r.f64_or(&["drawing.gap_per_lw"], 4.0) as i32,
            contour_min: r.f64_or(&["drawing.contour_min"], 2.0) as i32,
            contour_div: r.f64_or(&["drawing.contour_div"], 640.0),
            wash: r.f64(&["sam.paint.wash"])?,
            edge: r.f64(&["sam.paint.edge"])?,
            label: LabelPad {
                above: r.f64_or(&["drawing.label_pad.above"], 4.0) as i32,
                need: r.f64_or(&["drawing.label_pad.need"], 8.0) as i32,
                below: r.f64_or(&["drawing.label_pad.below"], 4.0) as i32,
                box_right: r.f64_or(&["drawing.label_pad.box_right"], 6.0) as i32,
                text_x: r.f64_or(&["drawing.label_pad.text_x"], 3.0) as i32,
            },
        };
        let version = r.str_or(&["spec_version"], "unknown");
        Ok(Spec {
            dir: dir.to_owned(),
            version,
            classes,
            cat_class,
            det,
            id,
            sam,
            tracker,
            draw,
            defaulted: r.defaulted,
        })
    }
}
