//! OpenCV's FONT_HERSHEY_SIMPLEX, so labels have the same size and shape as `cv2.putText`.
//! Glyph strokes are the public-domain Hershey font data as OpenCV ships it
//! (modules/imgproc/src/hershey_fonts.cpp, the glyphs HersheySimplex maps ASCII 32..126 to).
//! Each glyph: two bytes of left/right bearing, then point pairs; a space lifts the pen.
//! Coordinates are byte - 'R'.

/// ASCII 32..=126 of FONT_HERSHEY_SIMPLEX.
const GLYPHS: [&str; 95] = [
    r#"JZ"#,
    r#"MWRFRT RYQZR[SZRY"#,
    r#"JZNFNM VFVM"#,
    r#"G]OFOb UFUb JQZQ JWZW"#,
    r#"H\PBP_ TBT_ YIWGTFPFMGKIKKLMMNOOUQWRXSYUYXWZT[P[MZKX"#,
    r#"F^[FYGVHSHPGNFLFJGIIIKKMMMOLPJPHNF [FI[ YTWTUUTWTYV[X[ZZ[X[VYT"#,
    r#"E_\O\N[MZMYNXPVUTXRZP[L[JZIYHWHUISJRQNRMSKSIRGPFNGMIMKNNPQUXWZY[[[\Z\Y"#,
    r#"NVRFRM"#,
    r#"KYVBTDRGPKOPOTPYR]T`Vb"#,
    r#"KYNBPDRGTKUPUTTYR]P`Nb"#,
    r#"JZRLRX MOWU WOMU"#,
    r#"E_RIR[ IR[R"#,
    r#"MWSZR[QZRYSZS\R^Q_"#,
    r#"E_IR[R"#,
    r#"MWRYQZR[SZRY"#,
    r#"G][BIb"#,
    r#"H\QFNGLJKOKRLWNZQ[S[VZXWYRYOXJVGSFQF"#,
    r#"H\NJPISFS["#,
    r#"H\LKLJMHNGPFTFVGWHXJXLWNUQK[Y["#,
    r#"H\MFXFRNUNWOXPYSYUXXVZS[P[MZLYKW"#,
    r#"H\UFKTZT UFU["#,
    r#"H\WFMFLOMNPMSMVNXPYSYUXXVZS[P[MZLYKW"#,
    r#"H\XIWGTFRFOGMJLOLTMXOZR[S[VZXXYUYTXQVOSNRNOOMQLT"#,
    r#"H\YFO[ KFYF"#,
    r#"H\PFMGLILKMMONSOVPXRYTYWXYWZT[P[MZLYKWKTLRNPQOUNWMXKXIWGTFPF"#,
    r#"H\XMWPURRSQSNRLPKMKLLINGQFRFUGWIXMXRWWUZR[P[MZLX"#,
    r#"MWRMQNROSNRM RYQZR[SZRY"#,
    r#"MWRMQNROSNRM SZR[QZRYSZS\R^Q_"#,
    r#"F^ZIJRZ["#,
    r#"E_IO[O IU[U"#,
    r#"F^JIZRJ["#,
    r#"I[LKLJMHNGPFTFVGWHXJXLWNVORQRT RYQZR[SZRY"#,
    r#"DaWNVLTKQKOLNMMOMRNTOUQVTVVUWS WKWSXUYV[V\U]S]O\L[JYHWGTFQFNGLHJJILHOHRIUJWLYNZQ[T[WZYY"#,
    r#"I[RFJ[ RFZ[ MTWT"#,
    r#"G\KFK[ KFTFWGXHYJYLXNWOTP KPTPWQXRYTYWXYWZT[K["#,
    r#"H]ZKYIWGUFQFOGMILKKNKSLVMXOZQ[U[WZYXZV"#,
    r#"G\KFK[ KFRFUGWIXKYNYSXVWXUZR[K["#,
    r#"H[LFL[ LFYF LPTP L[Y["#,
    r#"HZLFL[ LFYF LPTP"#,
    r#"H]ZKYIWGUFQFOGMILKKNKSLVMXOZQ[U[WZYXZVZS USZS"#,
    r#"G]KFK[ YFY[ KPYP"#,
    r#"NVRFR["#,
    r#"JZVFVVUYTZR[P[NZMYLVLT"#,
    r#"G\KFK[ YFKT POY["#,
    r#"HYLFL[ L[X["#,
    r#"F^JFJ[ JFR[ ZFR[ ZFZ["#,
    r#"G]KFK[ KFY[ YFY["#,
    r#"G]PFNGLIKKJNJSKVLXNZP[T[VZXXYVZSZNYKXIVGTFPF"#,
    r#"G\KFK[ KFTFWGXHYJYMXOWPTQKQ"#,
    r#"G]PFNGLIKKJNJSKVLXNZP[T[VZXXYVZSZNYKXIVGTFPF SWY]"#,
    r#"G\KFK[ KFTFWGXHYJYLXNWOTPKP RPY["#,
    r#"H\YIWGTFPFMGKIKKLMMNOOUQWRXSYUYXWZT[P[MZKX"#,
    r#"JZRFR[ KFYF"#,
    r#"G]KFKULXNZQ[S[VZXXYUYF"#,
    r#"I[JFR[ ZFR["#,
    r#"F^HFM[ RFM[ RFW[ \FW["#,
    r#"H\KFY[ YFK["#,
    r#"I[JFRPR[ ZFRP"#,
    r#"H\YFK[ KFYF K[Y["#,
    r#"KYOBOb OBVB ObVb"#,
    r#"G]IL[b"#,
    r#"KYUBUb NBUB NbUb"#,
    r#"G]JTROZT JTRPZT"#,
    r#"I[J[Z["#,
    r#"LXPFUL PFOGUL"#,
    r#"I\XMX[ XPVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"H[LFL[ LPNNPMSMUNWPXSXUWXUZS[P[NZLX"#,
    r#"I[XPVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"I\XFX[ XPVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"I[LSXSXQWOVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"MYWFUFSGRJR[ OMVM"#,
    r#"I\XMX]W`VaTbQbOa XPVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"I\MFM[ MQPNRMUMWNXQX["#,
    r#"NVQFRGSFREQF RMR["#,
    r#"MWRFSGTFSERF SMS^RaPbNb"#,
    r#"IZMFM[ WMMW QSX["#,
    r#"NVRFR["#,
    r#"CaGMG[ GQJNLMOMQNRQR[ RQUNWMZM\N]Q]["#,
    r#"I\MMM[ MQPNRMUMWNXQX["#,
    r#"I\QMONMPLSLUMXOZQ[T[VZXXYUYSXPVNTMQM"#,
    r#"H[LMLb LPNNPMSMUNWPXSXUWXUZS[P[NZLX"#,
    r#"I\XMXb XPVNTMQMONMPLSLUMXOZQ[T[VZXX"#,
    r#"KXOMO[ OSPPRNTMWM"#,
    r#"J[XPWNTMQMNNMPNRPSUTWUXWXXWZT[Q[NZMX"#,
    r#"MYRFRWSZU[W[ OMVM"#,
    r#"I\MMMWNZP[S[UZXW XMX["#,
    r#"JZLMR[ XMR["#,
    r#"G]JMN[ RMN[ RMV[ ZMV["#,
    r#"J[MMX[ XMM["#,
    r#"JZLMR[ XMR[P_NaLbKb"#,
    r#"J[XMM[ MMXM M[X["#,
    r#"KYTBQEPHPJQMSOSPORSTSUQWPZP\Q_Tb"#,
    r#"NVRBRb"#,
    r#"KYPBSETHTJSMQOQPURQTQUSWTZT\S_Pb"#,
    r#"F^IUISJPLONOPPTSVTXTZS[Q ISJQLPNPPQTTVUXUZT[Q[O"#,
];

// HersheySimplex[0] = 9 + 12*16: base line and cap line.
const BASE_LINE: i32 = 9;
const CAP_LINE: i32 = 12;

fn glyph(c: char) -> &'static str {
    let i = (c as u32).wrapping_sub(32) as usize;
    // putText draws '?' for characters outside the font
    GLYPHS
        .get(i)
        .copied()
        .unwrap_or(GLYPHS[('?' as usize) - 32])
}

fn coord(b: u8) -> i32 {
    b as i32 - b'R' as i32
}

/// `cv2.getTextSize`: ((width, height), baseline).
pub fn text_size(text: &str, scale: f64, thickness: i32) -> ((i32, i32), i32) {
    let height = ((CAP_LINE + BASE_LINE) as f64 * scale + ((thickness + 1) / 2) as f64)
        .round_ties_even() as i32;
    let mut view_x = 0.0;
    for c in text.chars() {
        let g = glyph(c).as_bytes();
        view_x += (coord(g[1]) - coord(g[0])) as f64 * scale;
    }
    let width = (view_x + thickness as f64).round_ties_even() as i32;
    let base = (BASE_LINE as f64 * scale + thickness as f64 * 0.5).round_ties_even() as i32;
    ((width, height), base)
}

/// The polylines `cv2.putText(img, text, org, FONT_HERSHEY_SIMPLEX, scale, ...)` strokes, in
/// pixel coordinates (OpenCV works in 16.16 fixed point; the same values as floats).
pub fn text_strokes(text: &str, org: (i32, i32), scale: f64) -> Vec<Vec<(f64, f64)>> {
    let one = 65536.0;
    let hscale = (scale * one).round_ties_even();
    let mut view_x = org.0 as f64 * one;
    let view_y = org.1 as f64 * one - BASE_LINE as f64 * hscale;
    let mut lines = vec![];
    for c in text.chars() {
        let g = glyph(c).as_bytes();
        let (left, right) = (coord(g[0]), coord(g[1]));
        view_x -= left as f64 * hscale;
        let mut pts = vec![];
        let mut i = 2;
        while i <= g.len() {
            if i == g.len() || g[i] == b' ' {
                if pts.len() > 1 {
                    lines.push(std::mem::take(&mut pts));
                }
                pts.clear();
                i += 1;
                continue;
            }
            let (px, py) = (coord(g[i]), coord(g[i + 1]));
            pts.push((
                (px as f64 * hscale + view_x) / one,
                (py as f64 * hscale + view_y) / one,
            ));
            i += 2;
        }
        view_x += right as f64 * hscale;
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_match_opencv() {
        // cv2.getTextSize("emma 97% (0.95) #2", FONT_HERSHEY_SIMPLEX, 1.2, 2) on OpenCV 4.13
        // (more cases in tests/golden_ops.rs)
        let ((_, h), base) = text_size("emma 97% (0.95) #2", 1.2, 2);
        assert_eq!((h, base), (26, 12));
        assert!(!text_strokes("a", (0, 0), 1.0).is_empty());
    }
}
