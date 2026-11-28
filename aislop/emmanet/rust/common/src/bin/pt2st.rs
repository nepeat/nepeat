//! pt2st: a PyTorch checkpoint (torch.save zip) -> safetensors (f32), in Rust, no Python.
//!   pt2st IN.pt OUT.safetensors [--key state_dict] [--list]
//! The checkpoint's top-level float scalars (T, threshold, ...) go into the metadata.
use anyhow::Result;
use std::path::PathBuf;

fn main() -> Result<()> {
    let a: Vec<String> = std::env::args().collect();
    let inp = PathBuf::from(&a[1]);
    let key = a
        .iter()
        .position(|s| s == "--key")
        .map(|i| a[i + 1].clone());
    let list = a.iter().any(|s| s == "--list");
    let t0 = std::time::Instant::now();
    let ts = common::read_pt(&inp, key.as_deref())?;
    let n: usize = ts.values().map(|t| t.data.len()).sum();
    eprintln!(
        "{}: {} tensors, {} values in {:.2}s",
        inp.display(),
        ts.len(),
        n,
        t0.elapsed().as_secs_f64()
    );
    if list {
        for (k, t) in &ts {
            println!("{k} {:?}", t.shape);
        }
    }
    if a.len() > 2 && !a[2].starts_with("--") {
        let meta = common::read_pt_scalars(&inp)?
            .into_iter()
            .map(|(k, v)| (k, format!("{v}")))
            .collect();
        common::write_safetensors(&PathBuf::from(&a[2]), &ts, meta)?;
        eprintln!("wrote {}", a[2]);
    }
    Ok(())
}
