//! Makes a searchable PDF. The original page stays as it is and gets its text as an invisible layer.
//!
//! The layer needs no font file: a Type 3 font with one empty glyph is enough, and its Unicode map says which
//! letter each code stands for. That works for every script and adds a few kilobytes.

use anyhow::{Context, Result, bail, ensure};
use image::{ExtendedColorType, ImageDecoder, ImageFormat, metadata::Orientation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use std::{
    collections::{BTreeMap, HashMap},
    fmt::Write,
    io::Cursor,
};

/// One line of text and where it stands.
pub struct Line<'a> {
    pub text: &'a str,
    /// Four corners in reading direction, as parts of the upright page's width and height.
    pub quad: [[f32; 2]; 4],
    /// Where each letter begins along the line, from 0 to 1, and where the last one ends.
    pub edges: &'a [f32],
}

/// The long side of a picture's page: that of a sheet of A4, in points.
const LONG_SIDE: f32 = 842.0;

/// `pages` has the lines of each page that needs a layer, by page number from 1.
pub fn searchable(original: &[u8], pages: &BTreeMap<u32, Vec<Line<'_>>>) -> Result<Vec<u8>> {
    let mut pdf = match image::guess_format(original) {
        Ok(format) => from_picture(original, format)?,
        Err(_) => Document::load_mem(original).context("opening the PDF")?,
    };
    ensure!(!pdf.is_encrypted(), "the PDF is locked with a password");
    let ids = pdf.get_pages();
    let mut font = Font::default();
    let mut layers = vec![];
    for (number, lines) in pages {
        let id = *ids
            .get(number)
            .with_context(|| format!("the PDF has no page {number}"))?;
        layers.push((id, layer(lines, upright(&pdf, id)?, &mut font)));
    }
    let fonts = font.add_to(&mut pdf);
    for (id, layer) in layers {
        add_fonts(&mut pdf, id, &fonts)?;
        add_layer(&mut pdf, id, layer)?;
    }
    let mut out = vec![];
    pdf.save_to(&mut out)?;
    Ok(out)
}

/// A map from the upright page, measured in parts from its top left corner, to the page's own points: x and y of the
/// corner, of the step along the width, and of the step down the height.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Upright {
    corner: [f32; 2],
    across: [f32; 2],
    down: [f32; 2],
}

impl Upright {
    fn point(&self, [x, y]: [f32; 2]) -> [f32; 2] {
        [0, 1].map(|i| self.corner[i] + x * self.across[i] + y * self.down[i])
    }
}

fn upright(pdf: &Document, page: ObjectId) -> Result<Upright> {
    let area = inherited(pdf, page, b"CropBox").or_else(|| inherited(pdf, page, b"MediaBox"));
    let area = area.context("the page has no size")?.as_array()?;
    let mut side = [0.0; 4];
    ensure!(area.len() == 4, "the page has no size");
    for (side, x) in side.iter_mut().zip(area) {
        *side = pdf.dereference(x)?.1.as_float()?;
    }
    let (left, right) = (side[0].min(side[2]), side[0].max(side[2]));
    let (bottom, top) = (side[1].min(side[3]), side[1].max(side[3]));
    let (width, height) = (right - left, top - bottom);
    let turn = inherited(pdf, page, b"Rotate")
        .and_then(|x| x.as_i64().ok())
        .unwrap_or(0)
        .rem_euclid(360);
    Ok(match turn {
        90 => Upright {
            corner: [left, bottom],
            across: [0.0, height],
            down: [width, 0.0],
        },
        180 => Upright {
            corner: [right, bottom],
            across: [-width, 0.0],
            down: [0.0, height],
        },
        270 => Upright {
            corner: [right, top],
            across: [0.0, -height],
            down: [-width, 0.0],
        },
        _ => Upright {
            corner: [left, top],
            across: [width, 0.0],
            down: [0.0, -height],
        },
    })
}

fn inherited<'a>(pdf: &'a Document, page: ObjectId, name: &[u8]) -> Option<&'a Object> {
    let mut id = page;
    for _ in 0..64 {
        let node = pdf.get_dictionary(id).ok()?;
        if let Ok(found) = node.get(name) {
            return Some(pdf.dereference(found).ok()?.1);
        }
        id = node.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

/// Codes for the letters that occur, 256 in each font.
#[derive(Default)]
struct Font {
    codes: HashMap<char, usize>,
    letters: Vec<char>,
}

impl Font {
    fn code(&mut self, c: char) -> usize {
        *self.codes.entry(c).or_insert_with(|| {
            self.letters.push(c);
            self.letters.len() - 1
        })
    }

    fn add_to(&self, pdf: &mut Document) -> Vec<(String, ObjectId)> {
        if self.letters.is_empty() {
            return vec![];
        }
        let empty = pdf.add_object(Stream::new(Dictionary::new(), b"1000 0 0 0 0 0 d1".to_vec()));
        self.letters
            .chunks(256)
            .enumerate()
            .map(|(n, letters)| {
                let mut names: Vec<Object> = vec![0.into()];
                names.extend(letters.iter().map(|_| Object::from("e")));
                let map = pdf.add_object(Stream::new(Dictionary::new(), unicode_map(letters).into_bytes()));
                let font = pdf.add_object(dictionary! {
                    "Type" => "Font",
                    "Subtype" => "Type3",
                    "FontBBox" => vec![0.into(), 0.into(), 1000.into(), 1000.into()],
                    "FontMatrix" => vec![0.001.into(), 0.into(), 0.into(), 0.001.into(), 0.into(), 0.into()],
                    "CharProcs" => dictionary! { "e" => empty },
                    "Encoding" => dictionary! { "Type" => "Encoding", "Differences" => names },
                    "FirstChar" => 0,
                    "LastChar" => letters.len() as i64 - 1,
                    "Widths" => vec![Object::from(1000); letters.len()],
                    "Resources" => Dictionary::new(),
                    "ToUnicode" => map,
                });
                (format!("PapersText{n}"), font)
            })
            .collect()
    }
}

fn unicode_map(letters: &[char]) -> String {
    let mut map = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /PapersText def\n/CMapType 2 def\n\
         1 begincodespacerange\n<00> <FF>\nendcodespacerange\n",
    );
    for (n, some) in letters.chunks(100).enumerate() {
        let _ = writeln!(map, "{} beginbfchar", some.len());
        for (i, c) in some.iter().enumerate() {
            let units: String = c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("{u:04X}")).collect();
            let _ = writeln!(map, "<{:02X}> <{units}>", n * 100 + i);
        }
        map.push_str("endbfchar\n");
    }
    map.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    map
}

fn layer(lines: &[Line<'_>], page: Upright, font: &mut Font) -> String {
    let mut out = String::from("BT\n3 Tr\n");
    for line in lines {
        let [top_left, top_right, bottom_right, bottom_left] = line.quad.map(|p| page.point(p));
        let between = |a: [f32; 2], b: [f32; 2], t: f32| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        for (word, start, end) in words(line.text, line.edges) {
            let (from, to) = (
                between(bottom_left, bottom_right, start),
                between(bottom_left, bottom_right, end),
            );
            let above = between(top_left, top_right, start);
            // A trailing space keeps words apart for programs that do not look at the gap.
            let count = word.chars().count() as f32;
            let matrix = [
                (to[0] - from[0]) / count,
                (to[1] - from[1]) / count,
                above[0] - from[0],
                above[1] - from[1],
                from[0],
                from[1],
            ];
            if matrix.iter().any(|x| !x.is_finite()) || matrix[0] * matrix[3] == matrix[1] * matrix[2] {
                continue;
            }
            for x in matrix {
                let _ = write!(out, "{x:.3} ");
            }
            out.push_str("Tm\n");
            let mut current = usize::MAX;
            for c in word.chars().chain([' ']) {
                let code = font.code(c);
                if code / 256 != current {
                    if current != usize::MAX {
                        out.push_str("> Tj\n");
                    }
                    current = code / 256;
                    let _ = write!(out, "/PapersText{current} 1 Tf\n<");
                }
                let _ = write!(out, "{:02X}", code % 256);
            }
            out.push_str("> Tj\n");
        }
    }
    out.push_str("ET\n");
    out
}

/// The words of a line with where they begin and end. Without the right number of edges, letters are taken as equally wide.
fn words<'a>(text: &'a str, edges: &[f32]) -> Vec<(&'a str, f32, f32)> {
    let count = text.chars().count();
    let edge = |i: usize| {
        if edges.len() == count + 1 {
            edges[i]
        } else {
            i as f32 / count.max(1) as f32
        }
    };
    let mut words = vec![];
    let mut start = None;
    for (i, (at, c)) in text.char_indices().chain([(text.len(), ' ')]).enumerate() {
        match (start, c.is_whitespace()) {
            (None, false) => start = Some((i, at)),
            (Some((first, from)), true) => {
                words.push((&text[from..at], edge(first), edge(i)));
                start = None;
            }
            _ => {}
        }
    }
    words
}

fn add_fonts(pdf: &mut Document, page: ObjectId, fonts: &[(String, ObjectId)]) -> Result<()> {
    // The page may share its resources with others or have them from its parent, so it gets a copy of its own.
    let mut resources = match inherited(pdf, page, b"Resources") {
        Some(found) => found.as_dict()?.clone(),
        None => Dictionary::new(),
    };
    let mut named = match resources.get(b"Font") {
        Ok(found) => pdf.dereference(found)?.1.as_dict()?.clone(),
        Err(_) => Dictionary::new(),
    };
    for (name, font) in fonts {
        named.set(name.as_bytes().to_vec(), *font);
    }
    resources.set("Font", named);
    pdf.get_dictionary_mut(page)?.set("Resources", resources);
    Ok(())
}

fn add_layer(pdf: &mut Document, page: ObjectId, layer: String) -> Result<()> {
    let before = pdf.get_page_contents(page);
    let save = pdf.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec()));
    // The page's own drawing may leave its coordinates changed.
    let restore = pdf.add_object(Stream::new(Dictionary::new(), format!("\nQ\n{layer}").into_bytes()));
    let contents: Vec<Object> = [save]
        .into_iter()
        .chain(before)
        .chain([restore])
        .map(Object::from)
        .collect();
    pdf.get_dictionary_mut(page)?.set("Contents", contents);
    Ok(())
}

fn from_picture(file: &[u8], format: ImageFormat) -> Result<Document> {
    let mut decoder = image::ImageReader::with_format(Cursor::new(file), format).into_decoder()?;
    let turn = decoder.orientation()?;
    let (width, height) = decoder.dimensions();
    let kept = match (format, decoder.original_color_type()) {
        (ImageFormat::Jpeg, ExtendedColorType::L8) => Some("DeviceGray"),
        (ImageFormat::Jpeg, ExtendedColorType::Rgb8) => Some("DeviceRGB"),
        (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP, _) => None,
        _ => bail!("cannot make a PDF of a picture of this kind"),
    };
    // A JPEG goes into the PDF as it is. Everything else is written again without loss.
    let mut picture = match kept {
        Some(colors) => Stream::new(
            dictionary! { "ColorSpace" => colors, "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
            file.to_vec(),
        ),
        None => {
            let pixels = image::DynamicImage::from_decoder(decoder)?.into_rgba8();
            let on_paper = |x: u8, alpha: u8| (u16::from(x) * u16::from(alpha) / 255 + 255 - u16::from(alpha)) as u8;
            let pixels = pixels
                .pixels()
                .flat_map(|p| [0, 1, 2].map(|i| on_paper(p[i], p[3])))
                .collect();
            let mut stream = Stream::new(
                dictionary! { "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 },
                pixels,
            );
            stream.compress()?;
            stream
        }
    };
    picture.allows_compression = false;
    for (name, value) in [
        ("Type", "XObject".into()),
        ("Subtype", "Image".into()),
        ("Width", width.into()),
        ("Height", height.into()),
    ] {
        picture.dict.set::<_, Object>(name, value);
    }
    let on_side = matches!(
        turn,
        Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH
    );
    let (width, height) = if on_side { (height, width) } else { (width, height) };
    let scale = LONG_SIDE / width.max(height) as f32;
    let (w, h) = (width as f32 * scale, height as f32 * scale);
    let place = match turn {
        Orientation::NoTransforms => [w, 0.0, 0.0, h, 0.0, 0.0],
        Orientation::FlipHorizontal => [-w, 0.0, 0.0, h, w, 0.0],
        Orientation::Rotate180 => [-w, 0.0, 0.0, -h, w, h],
        Orientation::FlipVertical => [w, 0.0, 0.0, -h, 0.0, h],
        Orientation::Rotate90 => [0.0, -h, w, 0.0, 0.0, h],
        Orientation::Rotate270 => [0.0, h, -w, 0.0, w, 0.0],
        Orientation::Rotate90FlipH => [0.0, -h, -w, 0.0, w, h],
        Orientation::Rotate270FlipH => [0.0, h, w, 0.0, 0.0, 0.0],
    };
    let mut pdf = Document::with_version("1.7");
    let pages = pdf.new_object_id();
    let picture = pdf.add_object(picture);
    let draw = format!("q {} cm /Picture Do Q\n", place.map(|x| format!("{x:.3}")).join(" "));
    let contents = pdf.add_object(Stream::new(Dictionary::new(), draw.into_bytes()));
    let page = pdf.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages,
        "MediaBox" => vec![0.into(), 0.into(), w.into(), h.into()],
        "Resources" => dictionary! { "XObject" => dictionary! { "Picture" => picture } },
        "Contents" => contents,
    });
    pdf.set_object(
        pages,
        dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
    );
    let catalog = pdf.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    pdf.trailer.set("Root", catalog);
    Ok(pdf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_take_their_place_from_the_letters() {
        assert_eq!(
            words("a bc", &[0.0, 0.2, 0.5, 0.7, 1.0]),
            [("a", 0.0, 0.2), ("bc", 0.5, 1.0)]
        );
        assert_eq!(words("a bc", &[]), [("a", 0.0, 0.25), ("bc", 0.5, 1.0)]);
        assert_eq!(words("  ", &[]), []);
    }

    #[test]
    fn a_letter_outside_the_first_plane_takes_two_units() {
        assert!(unicode_map(&['a', '𠮷']).contains("<00> <0061>\n<01> <D842DFB7>"));
    }

    #[test]
    fn a_turned_page_is_measured_from_its_upright_corner() {
        let mut pdf = Document::with_version("1.7");
        let page = pdf
            .add_object(dictionary! { "MediaBox" => vec![0.into(), 0.into(), 600.into(), 800.into()], "Rotate" => 90 });
        // The upright page is 800 wide and 600 high, and its top left corner is the bottom left one of the sheet.
        let upright = upright(&pdf, page).unwrap();
        assert_eq!(upright.point([0.0, 0.0]), [0.0, 0.0]);
        assert_eq!(upright.point([1.0, 0.0]), [0.0, 800.0]);
        assert_eq!(upright.point([0.0, 1.0]), [600.0, 0.0]);
    }
}
