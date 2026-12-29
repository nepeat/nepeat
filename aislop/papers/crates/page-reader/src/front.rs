//! U²-Net, the small one: sees what lies in front of something else in a picture, here the paper on a table.

use anyhow::{Context, Result, ensure};
use image::{GrayImage, Luma, RgbImage, imageops};
use oar_ocr::core::inference::initialize_ort_environment;
use ort::{session::Session, value::TensorRef};
use std::{path::Path, sync::Mutex};

const SIDE: u32 = 320;

pub(crate) struct Front(Mutex<Session>);

impl Front {
    pub(crate) fn open(model: &Path, threads: usize) -> Result<Self> {
        let session = Session::builder(&initialize_ort_environment()?)?
            .with_intra_threads(threads)
            .map_err(ort::Error::<()>::from)?
            .with_config_entry("session.intra_op.allow_spinning", "0")
            .map_err(ort::Error::<()>::from)?
            .commit_from_file(model)
            .with_context(|| format!("loading {}", model.display()))?;
        Ok(Self(Mutex::new(session)))
    }

    /// From 0 to 255, how much each point belongs to it. A part that it sees only upside down counts too: it sometimes
    /// takes a part of a folded paper for the whole.
    pub(crate) fn see(&self, photo: &RgbImage) -> Result<GrayImage> {
        let mut small = imageops::resize(photo, SIDE, SIDE, imageops::FilterType::Lanczos3);
        let mut found = self.look(&small)?;
        imageops::flip_vertical_in_place(&mut small);
        for (p, q) in found
            .pixels_mut()
            .zip(imageops::flip_vertical(&self.look(&small)?).pixels())
        {
            p[0] = p[0].max(q[0]);
        }
        Ok(found)
    }

    fn look(&self, small: &RgbImage) -> Result<GrayImage> {
        let most = f32::from(small.as_raw().iter().copied().max().unwrap_or(0).max(1));
        let input: Vec<f32> = [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)]
            .into_iter()
            .enumerate()
            .flat_map(|(c, (mean, spread))| small.pixels().map(move |p| (f32::from(p[c]) / most - mean) / spread))
            .collect();
        let side = SIDE as usize;
        let input = TensorRef::from_array_view(([1, 3, side, side], input.as_slice()))?;
        let mut session = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let found = session.run(ort::inputs![input])?;
        let (_, found) = found[0].try_extract_tensor::<f32>()?;
        ensure!(found.len() == side * side, "an answer of another size");
        let (least, most) = found
            .iter()
            .fold((f32::MAX, f32::MIN), |(a, b), &x| (a.min(x), b.max(x)));
        let scale = 255. / (most - least).max(1e-6);
        Ok(GrayImage::from_fn(SIDE, SIDE, |x, y| {
            Luma([((found[(y * SIDE + x) as usize] - least) * scale) as u8])
        }))
    }
}
