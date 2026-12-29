//! Stands in for Google while developing: `cargo run --package sign-in --example stand_in`. It asks for no password.

use sign_in::stand_in::{CLIENT_ID, CLIENT_SECRET, Google};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let google = Google::start("127.0.0.1:17083", &["demo@example.com", "stranger@example.com"]).await?;
    println!(
        "OIDC_ISSUER={}\nOIDC_CLIENT_ID={CLIENT_ID}\nOIDC_CLIENT_SECRET={CLIENT_SECRET}",
        google.issuer()
    );
    println!("SIGN_IN_EMAILS=demo@example.com");
    tokio::signal::ctrl_c().await
}
