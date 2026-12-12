//! Frames in and out through ffmpeg child processes (raw RGB over pipes).

use crate::image::Rgb;
use anyhow::{Context, Result, bail, ensure};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

#[derive(Clone, Copy, Debug)]
pub struct Info {
    pub width: usize,
    pub height: usize,
    /// what cv2.CAP_PROP_FPS reports (spec tracker.fps_source): the stream's avg_frame_rate,
    /// else r_frame_rate, else 25
    pub fps: f64,
}

fn rate(s: &str) -> Option<f64> {
    let (n, d) = s.split_once('/')?;
    let (n, d): (f64, f64) = (n.trim().parse().ok()?, d.trim().parse().ok()?);
    (n > 0.0 && d > 0.0).then_some(n / d)
}

pub fn probe(path: &Path) -> Result<Info> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,r_frame_rate,avg_frame_rate",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .context("running ffprobe")?;
    ensure!(
        out.status.success(),
        "ffprobe {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let v: serde_json::Value =
        serde_json::from_slice(&out.stdout).context("parsing ffprobe output")?;
    let s = &v["streams"][0];
    let width = s["width"].as_u64().context("ffprobe: no video width")? as usize;
    let height = s["height"].as_u64().context("ffprobe: no video height")? as usize;
    let r = s["r_frame_rate"].as_str().and_then(rate);
    let avg = s["avg_frame_rate"].as_str().and_then(rate);
    let fps = avg.or(r).unwrap_or(25.0);
    Ok(Info { width, height, fps })
}

/// The first video stream's mean frame rate from its packets' presentation times, counting
/// the frames from `start` seconds on (packets the demuxer discards, e.g. before an mp4 edit
/// list, do not count). Unlike avg_frame_rate this is right for footage that drops frames on a
/// fixed grid: an MPEG-TS of such a camera says 24 where it has 20 frames a second. None for
/// fewer than two frames.
pub fn measured_rate(path: &Path, start: f64) -> Result<Option<f64>> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "packet=pts_time,flags",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .output()
        .context("running ffprobe")?;
    ensure!(
        out.status.success(),
        "ffprobe {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let mut t: Vec<f64> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (pts, flags) = l.split_once(',')?;
            if flags.contains('D') {
                return None;
            }
            pts.trim().parse::<f64>().ok()
        })
        .collect();
    t.sort_by(f64::total_cmp);
    let Some(&first) = t.first() else {
        return Ok(None);
    };
    let kept: Vec<f64> = t
        .into_iter()
        .filter(|&v| v >= first + start - 1e-3)
        .collect();
    Ok(match kept.as_slice() {
        [a, .., b] if b > a => Some((kept.len() - 1) as f64 / (b - a)),
        _ => None,
    })
}

/// Every decoded frame of the first video stream, in decode order (no frame-rate conversion).
pub struct Decoder {
    child: Child,
    out: ChildStdout,
    pub info: Info,
}

impl Decoder {
    pub fn open(path: &Path) -> Result<Self> {
        Self::open_at(path, 0.0)
    }

    /// The frames from `start` seconds after the first one on. Output seeking (everything
    /// decoded, earlier frames dropped): the same frames as an output `-ss` on the segments
    /// gives, where input seeking in an MPEG-TS can land half a second late.
    pub fn open_at(path: &Path, start: f64) -> Result<Self> {
        Self::open_window(path, start, probe(path)?, None)
    }

    pub(crate) fn open_window(
        path: &Path,
        start: f64,
        info: Info,
        fps: Option<u32>,
    ) -> Result<Self> {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-nostdin", "-v", "error"]);
        if fps.is_some() {
            cmd.args(["-threads", "2", "-filter_threads", "2"]);
        }
        cmd.arg("-i").arg(path);
        if let Some(fps) = fps {
            // Anchor sampling to the first kept frame, including for off-grid clip starts.
            cmd.arg("-vf").arg(format!(
                "trim=start={start:.3},setpts=PTS-STARTPTS,fps={fps}:round=up"
            ));
        } else if start > 0.0 {
            cmd.arg("-ss").arg(format!("{start:.3}"));
        }
        if fps.is_some() {
            cmd.args(["-threads", "2"]);
        }
        let mut child = cmd
            .args([
                "-map",
                "0:v:0",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .context("starting ffmpeg (decode)")?;
        let out = child.stdout.take().context("ffmpeg stdout")?;
        // Raw frames exceed the default Linux pipe size. The kernel may cap this hint.
        #[cfg(target_os = "linux")]
        let _ = rustix::pipe::fcntl_setpipe_size(&out, 1024 * 1024);
        Ok(Decoder { child, out, info })
    }

    /// The next frame, None at the end of the stream.
    pub fn next_frame(&mut self) -> Result<Option<Rgb>> {
        let n = self.info.width * self.info.height * 3;
        let mut buf = vec![0u8; n];
        let mut got = 0;
        while got < n {
            match self.out.read(&mut buf[got..]) {
                Ok(0) => break,
                Ok(k) => got += k,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e).context("reading decoded frames"),
            }
        }
        if got == 0 {
            let status = self.child.wait().context("waiting for ffmpeg (decode)")?;
            ensure!(status.success(), "ffmpeg decode failed ({status})");
            return Ok(None);
        }
        ensure!(got == n, "truncated frame from ffmpeg ({got} of {n} bytes)");
        Ok(Some(Rgb::new(self.info.width, self.info.height, buf)?))
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// infer.py's encoder: rawvideo -> libx264 veryfast crf 23 yuv420p at the source frame rate.
pub struct Encoder {
    child: Child,
    stdin: Option<ChildStdin>,
}

impl Encoder {
    pub fn create(path: &Path, width: usize, height: usize, fps: f64) -> Result<Self> {
        Self::for_window(path, width, height, fps, false)
    }

    pub(crate) fn for_window(
        path: &Path,
        width: usize,
        height: usize,
        fps: f64,
        sampled: bool,
    ) -> Result<Self> {
        let mut cmd = Command::new("ffmpeg");
        let preset = if sampled { "ultrafast" } else { "veryfast" };
        // The sampled intermediate shares the CPU with parallel WebP pieces.
        if sampled {
            cmd.args(["-threads", "2", "-filter_threads", "2"]);
        }
        cmd.args([
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
        ])
        .arg(format!("{width}x{height}"))
        .arg("-r")
        .arg(format!("{fps:.4}"))
        .args([
            "-i", "-", "-c:v", "libx264", "-preset", preset, "-crf", "23", "-pix_fmt", "yuv420p",
        ]);
        if sampled {
            cmd.args(["-threads", "2"]);
        }
        let mut child = cmd
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .context("starting ffmpeg (encode)")?;
        let stdin = child.stdin.take().context("ffmpeg stdin")?;
        #[cfg(target_os = "linux")]
        let _ = rustix::pipe::fcntl_setpipe_size(&stdin, 1024 * 1024);
        Ok(Encoder {
            child,
            stdin: Some(stdin),
        })
    }

    pub fn write(&mut self, frame: &Rgb) -> Result<()> {
        match self.stdin.as_mut() {
            Some(s) => s.write_all(&frame.data).context("writing frames to ffmpeg"),
            None => bail!("encoder already finished"),
        }
    }

    pub fn finish(mut self) -> Result<()> {
        drop(self.stdin.take());
        let status = self.child.wait().context("waiting for ffmpeg (encode)")?;
        ensure!(status.success(), "ffmpeg encode failed ({status})");
        Ok(())
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        if self.stdin.is_some() {
            drop(self.stdin.take());
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
