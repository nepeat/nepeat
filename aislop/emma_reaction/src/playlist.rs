//! The segment playlist the listener reads (`live.m3u8` in EMMA_BUFFER, see clip.rs): one
//! `#EXTINF` length and one `#EXT-X-PROGRAM-DATE-TIME` wall-clock start per closed segment.
use anyhow::{Context, Result};
use chrono::DateTime;

/// One closed segment and the wall-clock time of its first frame, already formatted.
pub struct Segment {
    pub name: String,
    pub seconds: f64,
    pub at: String,
}

pub fn render(segments: &[Segment]) -> String {
    let mut out = String::from("#EXTM3U\n");
    for s in segments {
        out.push_str(&format!(
            "#EXTINF:{:.6},\n#EXT-X-PROGRAM-DATE-TIME:{}\n{}\n",
            s.seconds, s.at, s.name
        ));
    }
    out
}

fn utc(us: i64) -> Result<DateTime<chrono::Utc>> {
    DateTime::from_timestamp_micros(us).context("time out of range")
}

/// `2026-11-27T03:10:00.250+00:00`: milliseconds, truncated (Python's
/// `isoformat(timespec='milliseconds')`).
pub fn stamp_ms(us: i64) -> Result<String> {
    Ok(utc(us)?.format("%Y-%m-%dT%H:%M:%S%.3f+00:00").to_string())
}

/// `2026-11-27T03:10:00.250+0000`: the same instant in the recorder's (FFmpeg's) offset style.
pub fn stamp_ms_plain(us: i64) -> Result<String> {
    Ok(utc(us)?.format("%Y-%m-%dT%H:%M:%S%.3f+0000").to_string())
}

/// Python's `isoformat()` of a UTC instant: microseconds only when there are any.
pub fn isoformat(us: i64) -> Result<String> {
    let t = utc(us)?;
    let fmt = if us.rem_euclid(1_000_000) == 0 {
        "%Y-%m-%dT%H:%M:%S+00:00"
    } else {
        "%Y-%m-%dT%H:%M:%S%.6f+00:00"
    };
    Ok(t.format(fmt).to_string())
}

/// A segment length in whole microseconds, rounded half to even like Python's timedelta.
pub fn micros(seconds: f64) -> i64 {
    (seconds * 1e6).round_ties_even() as i64
}

/// FFmpeg's own HLS playlist of a stream-copied export rebased onto the wall clock: the
/// first segment starts at `start_us`, each next one where the previous ended. Returns
/// the playlist, the number of segments and where the last one ends.
pub fn rebase(raw: &str, start_us: i64) -> Result<(String, usize, i64)> {
    let mut at = start_us;
    let mut length = None;
    let mut segments = vec![];
    for line in raw.lines() {
        if let Some(t) = line.strip_prefix("#EXTINF:") {
            let t = t.trim_end_matches(',');
            length = Some(
                t.parse::<f64>()
                    .with_context(|| format!("bad segment length {t:?}"))?,
            );
        } else if !line.is_empty() && !line.starts_with('#') {
            let seconds = length.context("segment without a length")?;
            segments.push(Segment {
                name: line.to_owned(),
                seconds,
                at: stamp_ms_plain(at)?,
            });
            at += micros(seconds);
        }
    }
    Ok((render(&segments), segments.len(), at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clip::coverage;

    #[test]
    fn stamps_match_python() {
        // dt.datetime.fromtimestamp(1764200401.234, utc).isoformat() and friends
        let us = 1_764_200_401_234_000;
        assert_eq!(isoformat(us).unwrap(), "2025-11-26T23:40:01.234000+00:00");
        assert_eq!(
            isoformat(us - 234_000).unwrap(),
            "2025-11-26T23:40:01+00:00"
        );
        assert_eq!(stamp_ms(us).unwrap(), "2025-11-26T23:40:01.234+00:00");
        assert_eq!(stamp_ms(us + 999).unwrap(), "2025-11-26T23:40:01.234+00:00");
        assert_eq!(stamp_ms_plain(us).unwrap(), "2025-11-26T23:40:01.234+0000");
    }

    #[test]
    fn rebase_counts_from_start_in_microseconds() {
        let raw = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:0\n\
            #EXTINF:2.002000,\n000000000.ts\n#EXTINF:1.999500,\n000000001.ts\n\
            #EXTINF:0.500250,\n000000002.ts\n#EXT-X-ENDLIST\n";
        let start = 1_764_213_000_000_000; // 2025-11-27T03:10:00Z
        let (playlist, count, end) = rebase(raw, start).unwrap();
        assert_eq!(count, 3);
        assert_eq!(end, start + 2_002_000 + 1_999_500 + 500_250);
        assert_eq!(
            playlist,
            "#EXTM3U\n\
             #EXTINF:2.002000,\n#EXT-X-PROGRAM-DATE-TIME:2025-11-27T03:10:00.000+0000\n000000000.ts\n\
             #EXTINF:1.999500,\n#EXT-X-PROGRAM-DATE-TIME:2025-11-27T03:10:02.002+0000\n000000001.ts\n\
             #EXTINF:0.500250,\n#EXT-X-PROGRAM-DATE-TIME:2025-11-27T03:10:04.001+0000\n000000002.ts\n"
        );
        assert_eq!(isoformat(end).unwrap(), "2025-11-27T03:10:04.501750+00:00");
        assert!(rebase("000000000.ts\n", start).is_err());
    }

    #[test]
    fn the_listener_reads_what_is_written() {
        // both stamp styles, read back by the clip selection the listener uses
        let ms = 1_764_213_000_000;
        let segments: Vec<Segment> = (0..4)
            .map(|i| Segment {
                name: format!("{i}.ts"),
                seconds: 2.0,
                at: if i % 2 == 0 {
                    stamp_ms(1000 * (ms + 2000 * i)).unwrap()
                } else {
                    stamp_ms_plain(1000 * (ms + 2000 * i)).unwrap()
                },
            })
            .collect();
        let playlist = render(&segments);
        let (names, offset, end) = coverage(&playlist, ms + 1500, ms + 7000).unwrap();
        assert_eq!(
            (names, offset, end),
            (vec!["0.ts", "1.ts", "2.ts", "3.ts"], 1.5, ms + 8000)
        );
    }
}
