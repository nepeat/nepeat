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

/// Every decoded frame of the first video stream, in decode order (no frame-rate conversion).
pub struct Decoder {
    child: Child,
    out: ChildStdout,
    pub info: Info,
}

impl Decoder {
    pub fn open(path: &Path) -> Result<Self> {
        let info = probe(path)?;
        let mut child = Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-i"])
            .arg(path)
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
        let mut child = Command::new("ffmpeg")
            .args([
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
                "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt",
                "yuv420p",
            ])
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .context("starting ffmpeg (encode)")?;
        let stdin = child.stdin.take();
        Ok(Encoder { child, stdin })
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
