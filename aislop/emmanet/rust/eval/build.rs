#![forbid(unsafe_code)]
//! Embed libturbojpeg's directory as an rpath, so the binary runs outside the dev shell
//! (turbojpeg-sys links it through pkg-config but sets no rpath).

fn main() {
    println!("cargo:rerun-if-env-changed=PKG_CONFIG_PATH");
    let out = std::process::Command::new("pkg-config")
        .args(["--variable=libdir", "libturbojpeg"])
        .output();
    if let Ok(o) = out
        && o.status.success()
    {
        let dir = String::from_utf8_lossy(&o.stdout).trim().to_owned();
        if !dir.is_empty() {
            println!("cargo:rustc-link-arg=-Wl,-rpath,{dir}");
        }
    }
}
