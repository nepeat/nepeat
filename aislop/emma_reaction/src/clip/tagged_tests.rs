//! Regression on the labeled 20 fps camera fixture, through the final animated WebP.
use super::{Clip, Shown, Source, encode_debug};
use anyhow::{Context, Result, ensure};
use emmanet_rt::{
    Choice, Models,
    engine::{Device, Options},
    pngio,
    track::iou,
};
use image_webp::WebPDecoder;
use serde::Deserialize;
use std::{
    io::Cursor,
    num::NonZeroU32,
    path::{Path, PathBuf},
};

async fn encoded_debug_webp(clip: &Clip) -> Result<WebPDecoder<Cursor<Vec<u8>>>> {
    let limit = 10 * 1024 * 1024;
    let (bytes, _) = encode_debug(
        clip,
        Source::SampledDebug { fps: 4 },
        limit,
        75,
        7000,
        None,
        &tokio::sync::Semaphore::new(1),
    )
    .await?;
    ensure!(
        bytes.len() as u64 <= limit,
        "tagged animation exceeds upload budget"
    );
    Ok(WebPDecoder::new(Cursor::new(bytes))?)
}

#[derive(Deserialize)]
struct ReferenceDetection {
    frame: usize,
    xyxy: [f64; 4],
    det_conf: f64,
    emma_score: f64,
    emma_score_smoothed: f64,
}

// At 2.0 s the camera is empty. Emma enters from the upper right, moves down the
// right edge, then leaves. Leave a sample on either side of entry/exit ungraded.
const FIRST: usize = 40;
const STRIDE: usize = 5;
const POSITIVE: std::ops::RangeInclusive<usize> = 65..=140;
fn empty_camera(frame: usize) -> bool {
    frame <= 50 || frame >= 155
}

fn green(pixel: &[u8]) -> bool {
    let [r, g, b] = [pixel[0], pixel[1], pixel[2]];
    r.abs_diff(60) <= 35 && g.abs_diff(220) <= 35 && b.abs_diff(80) <= 35
}

/// Compare a field of the delivered caption to the independent Python drawing.
/// Allow displacement from detector rounding, downscaling and lossy encoding.
fn caption_ink_iou(
    pixels: &[u8],
    width: usize,
    channels: usize,
    reference: &emmanet_rt::image::Rgb,
    columns: std::ops::Range<usize>,
    tag_origin: (i32, i32),
) -> f64 {
    // Fixture frame 85, left part of the caption at source (2146, 1), scaled by 3/4.
    let mut best = 0.0f64;
    for dy in -4..=4 {
        for dx in -4..=4 {
            let (mut intersection, mut union) = (0, 0);
            for y in 4..32 {
                for x in columns.clone() {
                    let expected = (y * 4 / 3 * reference.width + 2146 + x * 4 / 3) * 3;
                    let actual = (((tag_origin.1 + y as i32 + dy).max(0) as usize) * width
                        + (tag_origin.0 + x as i32 + dx) as usize)
                        * channels;
                    let ink = |p: &[u8]| p[..3].iter().all(|v| *v < 85);
                    let a = ink(&reference.data[expected..]);
                    let b = ink(&pixels[actual..]);
                    intersection += usize::from(a && b);
                    union += usize::from(a || b);
                }
            }
            best = best.max(intersection as f64 / union.max(1) as f64);
        }
    }
    best
}

type Observation = (Vec<emmanet_rt::detect::Det>, Option<Vec<Option<Vec<bool>>>>);

fn check_metadata(
    observations: &[Observation],
    reference: &[ReferenceDetection],
    fixture: &Path,
    spec: &emmanet_rt::spec::Spec,
) -> Result<()> {
    assert_eq!(observations.len(), 28);
    let mut track = None;
    for (k, (dets, masks)) in observations.iter().enumerate() {
        let frame = FIRST + STRIDE * k;
        let emmas: Vec<_> = dets
            .iter()
            .enumerate()
            .filter(|(_, d)| d.label == "emma")
            .collect();
        if empty_camera(frame) {
            assert!(
                emmas.is_empty(),
                "unexpected Emma tag on empty source frame {frame}"
            );
            for d in dets {
                for score in [d.emma_score, d.emma_score_smoothed].into_iter().flatten() {
                    assert!(
                        score < spec.id.threshold,
                        "unexpected Emma score {score} on empty frame {frame}"
                    );
                }
            }
        }
        if !POSITIVE.contains(&frame) {
            continue;
        }
        let expected = reference
            .iter()
            .find(|r| r.frame == frame)
            .context("missing Emma landmark")?;
        assert_eq!(
            emmas.len(),
            1,
            "expected one Emma at frame {frame}: {dets:?}"
        );
        let (i, d) = emmas[0];
        assert_eq!(
            d.class, spec.cat_class,
            "Emma metadata attached to a non-cat at frame {frame}"
        );
        assert!(
            iou(&d.xyxy, &expected.xyxy) >= 0.75,
            "misplaced Emma box at frame {frame}: {:?}",
            d.xyxy
        );
        for (name, value, want) in [
            ("confidence", Some(d.conf), expected.det_conf),
            ("identity", d.emma_score, expected.emma_score),
            (
                "smoothed identity",
                d.emma_score_smoothed,
                expected.emma_score_smoothed,
            ),
        ] {
            assert!(
                value.is_some_and(|v| (v - want).abs() <= 0.08),
                "frame {frame} {name}: got {value:?}, expected {want} ±0.08"
            );
        }
        let id = d.track_id.expect("Emma needs a track ID");
        assert_eq!(
            *track.get_or_insert(id),
            id,
            "Emma switched tracks at frame {frame}"
        );
        if matches!(frame, 85 | 115) {
            let (w, h, want) = pngio::read_gray(&fixture.join(format!("masks/{frame:04}_0.png")))?;
            let got = masks
                .as_deref()
                .and_then(|m| m[i].as_deref())
                .expect("Emma needs a mask");
            assert_eq!(got.len(), w * h);
            let (mut intersection, mut union) = (0usize, 0usize);
            for (&a, b) in got.iter().zip(want) {
                intersection += usize::from(a && b > 127);
                union += usize::from(a || b > 127);
            }
            assert!(
                union > 0 && intersection as f64 / union as f64 >= 0.75,
                "misplaced Emma mask at frame {frame}"
            );
        }
    }
    Ok(())
}

#[tokio::test]
async fn sampled_emma_tags_match_camera_reference() -> Result<()> {
    let default_models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../emmanet/data/onnx");
    let configured = std::env::var_os("EMMANET_ONNX_DIR");
    if configured.is_none() && !default_models.join("spec.json").is_file() {
        eprintln!("SKIP tagged camera replay: set EMMANET_ONNX_DIR to the model directory");
        return Ok(());
    }
    let models_dir = configured
        .map(PathBuf::from)
        .unwrap_or_else(|| default_models.clone());
    let fixture = default_models.join("fixtures/clip");
    let fixture = if models_dir.join("fixtures/clip").is_dir() {
        models_dir.join("fixtures/clip")
    } else {
        fixture
    };
    let reference: Vec<ReferenceDetection> =
        serde_json::from_str(include_str!("../../tests/fixtures/emma-walk.json"))?;
    let annotated = pngio::read_rgb(&fixture.join("f0085_annotated.png"))?;
    let device = if std::env::var_os("EMMANET_RT_CPU").is_some() {
        Device::Cpu
    } else {
        Device::Cuda(0)
    };
    let mut models = Models::load_for_camera(
        &models_dir,
        None,
        &Options {
            device,
            ..Default::default()
        },
        &Choice {
            sam: true,
            det_fp16: std::env::var("EMMANET_RT_DET").map_or(true, |v| v != "fp32"),
            id_fp16: std::env::var("EMMANET_RT_ID").is_ok_and(|v| v == "fp16"),
            sam_fp16: std::env::var("EMMANET_RT_SAM").is_ok_and(|v| v == "fp16"),
            trt_cache: std::env::var_os("EMMANET_RT_TRT_CACHE")
                .filter(|p| !p.is_empty())
                .map(PathBuf::from),
        },
        Some((2560, 1440)),
    )?;
    let clip = Clip {
        scratch: tempfile::tempdir()?,
        offset: 2.0,
        available_ms: 7000,
    };
    let shown = Shown::with_max_fps(&clip, NonZeroU32::new(4));
    shown.set(7000);
    let mut observations = Vec::new();
    let timings = models.annotate_window(
        &fixture.join("clip.mp4"),
        &clip.scratch.path().join("debug.mp4"),
        true,
        clip.offset,
        &*shown,
        |k, dets, masks| {
            // Keep full-size masks only at the two mask checkpoints.
            let masks = if matches!(FIRST + STRIDE * k, 85 | 115) {
                masks.map(|m| m.to_vec())
            } else {
                None
            };
            observations.push((dets.to_vec(), masks));
        },
    )?;
    assert_eq!(timings.frames, 28);
    assert_eq!(timings.sampled_fps, Some(4));
    check_metadata(&observations, &reference, &fixture, &models.spec)?;
    let mut webp = encoded_debug_webp(&clip).await?;
    assert_eq!(webp.dimensions(), (1920, 1080));
    assert_eq!(webp.num_frames(), 28);
    let channels = if webp.has_alpha() { 4 } else { 3 };
    let mut pixels = vec![0; webp.output_buffer_size().context("WebP canvas size")?];
    for (k, (dets, _)) in observations.iter().enumerate() {
        let frame = FIRST + STRIDE * k;
        assert_eq!(
            webp.read_frame(&mut pixels)?,
            250,
            "incorrect display time at frame {frame}"
        );
        if empty_camera(frame) {
            // Ignore the progress bar at the bottom of the debug animation.
            let stray = pixels[..1920 * 950 * channels]
                .chunks_exact(channels)
                .step_by(4)
                .filter(|p| green(p))
                .count();
            ensure!(
                stray < 160,
                "unexpected green Emma overlay on empty frame {frame}: {stray} pixels"
            );
        } else if POSITIVE.contains(&frame) {
            let [x, y, _, _] = reference
                .iter()
                .find(|r| r.frame == frame)
                .context("missing Emma landmark")?
                .xyxy;
            // The banner meets the upper left of the box, above or below if near the top.
            let x = (x * 0.75) as usize;
            let y = (y * 0.75) as usize;
            let mut count = 0;
            for row in y.saturating_sub(45)..(y + 48).min(1080) {
                let start = (row * 1920 + x.saturating_sub(6)) * channels;
                let end = (row * 1920 + (x + 100).min(1920)) * channels;
                count += pixels[start..end]
                    .chunks_exact(channels)
                    .filter(|p| green(p))
                    .count();
            }
            ensure!(
                count > 600,
                "missing rendered Emma tag near ({x},{y}) at frame {frame}: {count} green pixels"
            );
        }
        if frame == 85 {
            let tag = dets
                .iter()
                .find(|d| d.label == "emma")
                .context("frame 85 Emma tag")?;
            let origin = (
                (tag.xyxy[0] * 0.75).round() as i32,
                ((tag.xyxy[1] - 1.5) * 0.75).round() as i32,
            );
            // "emma", the % symbol, and the start of "(0.xx)" are visible on
            // this frame. The last digits can legitimately differ by model.
            for (field, columns) in [
                ("emma", 1..119),
                ("identity percent", 187..216),
                ("confidence", 235..276),
            ] {
                let overlap = caption_ink_iou(&pixels, 1920, channels, &annotated, columns, origin);
                eprintln!("frame 85 {field} ink IoU {overlap:.3}");
                ensure!(
                    overlap >= 0.45,
                    "frame 85 rendered {field} differs: ink IoU {overlap:.3}"
                );
            }
        }
    }
    Ok(())
}

mod synthetic;
