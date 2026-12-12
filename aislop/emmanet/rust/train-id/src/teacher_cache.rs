//! Cache one frozen-backbone cosine per crop. The trainable head, seed, and soft targets
//! do not participate in this pass. The key covers the ordered inputs and execution setup.
use crate::{data::Row, train::Opts};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
};

fn file_hash(path: &Path) -> Result<[u8; 32]> {
    let mut file = fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut digest = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    Ok(digest.finalize().into())
}

pub fn path(root: &Path, opts: &Opts, rows: &[&Row]) -> Result<PathBuf> {
    let mut key = Sha256::new();
    // Changes to the teacher pass, labels, preprocessing, or libtorch build invalidate it.
    for bytes in [
        include_bytes!("train.rs").as_slice(),
        include_bytes!("model.rs"),
        include_bytes!("img.rs"),
        include_bytes!("data.rs"),
        include_bytes!("../../dataset/src/lib.rs"),
        include_bytes!("../../Cargo.lock"),
        include_bytes!("../../../../emma_reaction/crates/emmanet-rt/src/image.rs"),
    ] {
        key.update(Sha256::digest(bytes));
    }
    let gpu = Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,compute_cap,driver_version",
            "--format=csv,noheader",
        ])
        .output()?;
    ensure!(
        gpu.status.success() && !gpu.stdout.is_empty(),
        "GPU identification unavailable"
    );
    key.update(gpu.stdout);
    key.update(tch::utils::version_cudnn().to_le_bytes());
    key.update(tch::utils::version_cudart().to_le_bytes());
    for var in [
        "CUDA_VISIBLE_DEVICES",
        "NVIDIA_TF32_OVERRIDE",
        "CUBLAS_WORKSPACE_CONFIG",
    ] {
        key.update(Sha256::digest(
            std::env::var(var).unwrap_or_default().as_bytes(),
        ));
    }
    key.update(file_hash(&opts.pretrained)?);
    key.update(file_hash(&opts.crops)?);
    let hashes: Vec<[u8; 32]> = rows
        .par_iter()
        .map(|r| file_hash(&root.join(&r.path)))
        .collect::<Result<_>>()?;
    for h in hashes {
        key.update(h);
    }
    let hex: String = key.finalize().iter().map(|v| format!("{v:02x}")).collect();
    Ok(root.join("cache/id_teacher").join(format!("{hex}.bin")))
}

pub fn load(path: &Path, count: usize) -> Option<Vec<f32>> {
    let bytes = fs::read(path).ok()?;
    let (tag, data) = bytes.split_at_checked(32)?;
    if data.len() != count.checked_mul(4)? || tag != &Sha256::digest(data)[..] {
        return None;
    }
    let scores: Vec<_> = data
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect();
    scores.iter().all(|v| v.is_finite()).then_some(scores)
}

pub fn store(path: &Path, scores: &[f32]) -> Result<()> {
    let dir = path.parent().context("teacher cache directory")?;
    fs::create_dir_all(dir)?;
    let bytes: Vec<_> = scores.iter().flat_map(|x| x.to_le_bytes()).collect();
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&Sha256::digest(&bytes))?;
    temp.write_all(&bytes)?;
    temp.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_corrupt_and_incomplete_scores() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("cosines.bin");
        let scores = [0.15, -0.75, 0.5];
        store(&path, &scores)?;
        assert_eq!(load(&path, 3).as_deref(), Some(scores.as_slice()));
        assert!(load(&path, 2).is_none());
        let mut bytes = fs::read(&path)?;
        bytes[32] ^= 1;
        fs::write(&path, bytes)?;
        assert!(load(&path, 3).is_none());
        Ok(())
    }
}
