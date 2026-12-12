use super::{Clip, encoded_debug_webp};
use anyhow::{Result, ensure};
use std::path::Path;

fn have_ffmpeg() -> Result<bool> {
    if std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_err()
    {
        ensure!(
            std::env::var("EMMA_TEST_FFMPEG").as_deref() != Ok("require"),
            "FFmpeg is required"
        );
        eprintln!("SKIP synthetic debug animation: no ffmpeg");
        return Ok(false);
    }
    Ok(true)
}

#[tokio::test]
async fn native_debug_webp_keeps_camera_frames_above_plain_cap() -> Result<()> {
    use crate::clip::{Source, encode_debug};
    if !have_ffmpeg()? {
        return Ok(());
    }
    let clip = Clip {
        scratch: tempfile::tempdir()?,
        offset: 0.,
        available_ms: 2000,
    };
    let status = std::process::Command::new("ffmpeg")
        .current_dir(clip.scratch.path())
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=160x90:r=60:d=2",
            "debug.mp4",
        ])
        .status()?;
    ensure!(status.success(), "creating full-rate debug input");
    let (bytes, _) = encode_debug(
        &clip,
        Source::Debug { start: 0. },
        10_000_000,
        75,
        2000,
        None,
        &tokio::sync::Semaphore::new(1),
    )
    .await?;
    let mut webp = image_webp::WebPDecoder::new(std::io::Cursor::new(bytes))?;
    assert_eq!(webp.num_frames(), 120);
    let mut pixels = vec![0; webp.output_buffer_size().unwrap()];
    let mut duration = 0;
    for _ in 0..120 {
        let delay = webp.read_frame(&mut pixels)?;
        assert!((16..=17).contains(&delay), "{delay} ms");
        duration += delay;
    }
    assert_eq!(duration, 2000);
    Ok(())
}

#[tokio::test]
async fn tight_budget_keeps_all_sampled_frames() -> Result<()> {
    use crate::clip::{Source, encode_debug, joined_len, pieces};
    if !have_ffmpeg()? {
        return Ok(());
    }
    let clip = Clip {
        scratch: tempfile::tempdir()?,
        offset: 0.,
        available_ms: 2000,
    };
    let dir = clip.scratch.path();
    let status = std::process::Command::new("ffmpeg")
        .current_dir(dir)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=1600x900:r=12:d=2",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "ultrafast",
            "debug.mp4",
        ])
        .status()?;
    ensure!(status.success(), "creating sampled debug input");
    let source = Source::SampledDebug { fps: 12 };
    let limit = joined_len(&pieces(dir, source, 0., 2, (Some(12), 640, 360), 75).await?);
    let (bytes, ms) = encode_debug(
        &clip,
        source,
        limit,
        75,
        2000,
        None,
        &tokio::sync::Semaphore::new(1),
    )
    .await?;
    assert!(bytes.len() as u64 <= limit);
    let mut webp = image_webp::WebPDecoder::new(std::io::Cursor::new(bytes))?;
    assert_eq!(webp.dimensions(), (640, 360));
    assert_eq!(webp.num_frames(), 24);
    let mut pixels = vec![0; webp.output_buffer_size().unwrap()];
    let mut duration = 0;
    for _ in 0..webp.num_frames() {
        let delay = webp.read_frame(&mut pixels)?;
        assert!((83..=84).contains(&delay));
        duration += i64::from(delay);
    }
    assert_eq!((duration, ms), (2000, 2000));
    Ok(())
}

#[tokio::test]
async fn moving_cats_keep_their_visible_captions_in_the_webp() -> Result<()> {
    use emmanet_rt::{detect::Det, draw, image::Rgb, pipeline::draw_frame, spec::Spec, video};
    if !have_ffmpeg()? {
        return Ok(());
    }
    let spec = Spec::from_value(
        Path::new("."),
        &serde_json::from_str(include_str!("../../../tests/fixtures/drawing-spec.json"))?,
    )?;
    let clip = Clip {
        scratch: tempfile::tempdir()?,
        offset: 0.,
        available_ms: 7000,
    };
    let mut encoder = video::Encoder::create(&clip.scratch.path().join("debug.mp4"), 720, 240, 4.)?;
    let bounds = |x: usize| [x as f64, 72., (x + 55) as f64, 125.];
    let cats = |k: usize| {
        [
            (20 + 3 * k, "emma", 0.94, 0.96, 0.88, 17),
            (470 - k, "cat", 0.20, 0.24, 0.71, 3),
        ]
    };
    for k in 0..28 {
        let mut frame = Rgb::filled(720, 240, 155);
        let mut detections = cats(k).map(|(x, label, raw_score, smooth, conf, id)| Det {
            raw: bounds(x),
            xyxy: bounds(x),
            class: 0,
            conf,
            emma_score: Some(raw_score),
            emma_score_smoothed: Some(smooth),
            label: label.into(),
            track_id: Some(id),
        });
        if k % 2 == 1 {
            detections.reverse();
        }
        draw_frame(&spec, &mut frame, &detections, None);
        encoder.write(&frame)?;
    }
    encoder.finish()?;
    let mut webp = encoded_debug_webp(&clip).await?;
    assert_eq!((webp.dimensions(), webp.num_frames()), ((720, 240), 28));
    let channels = if webp.has_alpha() { 4 } else { 3 };
    let mut pixels = vec![0; webp.output_buffer_size().unwrap()];
    for k in 0..28 {
        assert_eq!(webp.read_frame(&mut pixels)?, 250);
        // Paint independent literal captions. Compare ink in narrow strips so
        // losing even the trailing track number cannot hide in a large region.
        for (x, literal, colour) in [
            (20 + 3 * k, "emma 96% (0.88) #17", [60, 220, 80]),
            (470 - k, "cat 24% (0.71) #3", [235, 60, 60]),
        ] {
            let mut expected = Rgb::filled(720, 240, 155);
            draw::labelled_box(&mut expected, bounds(x), colour, literal, &spec.draw);
            let (_, scale, thickness) = draw::metrics(720, 240, &spec.draw);
            let ((width, _), _) = emmanet_rt::hershey::text_size(literal, scale, thickness);
            let right = (x + width as usize + spec.draw.label.box_right as usize).min(720);
            let mut track_number_ink = 0;
            for left in (x..right).step_by(12) {
                let (mut intersection, mut union, mut background, mut correct_colour) =
                    (0, 0, 0, 0);
                for y in 45..71 {
                    for col in left..(left + 12).min(right) {
                        let pixel = y * 720 + col;
                        let want = &expected.data[3 * pixel..3 * pixel + 3];
                        let got = &pixels[channels * pixel..channels * pixel + 3];
                        let ink = |p: &[u8]| {
                            3 * u16::from(p[0]) + 6 * u16::from(p[1]) + u16::from(p[2]) < 550
                        };
                        if col + 24 >= right && ink(want) && ink(got) {
                            track_number_ink += 1;
                        }
                        intersection += usize::from(ink(want) && ink(got));
                        union += usize::from(ink(want) || ink(got));
                        if want == colour {
                            background += 1;
                            correct_colour += usize::from(
                                got.iter().zip(colour).all(|(a, b)| a.abs_diff(b) < 55),
                            );
                        }
                    }
                }
                ensure!(
                    union < 8 || intersection as f64 / union as f64 >= 0.55,
                    "frame {k}: wrong text in {literal:?} at x={left} ({intersection}/{union} ink pixels)"
                );
                ensure!(
                    background < 16 || correct_colour * 2 >= background,
                    "frame {k}: wrong label colour for {literal:?} at x={left}"
                );
            }
            ensure!(
                track_number_ink >= 15,
                "frame {k}: track number missing from {literal:?}"
            );
        }
    }
    Ok(())
}
