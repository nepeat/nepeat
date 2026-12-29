mod paperless;
mod reader;
mod records;
mod tagger;
mod wire;

use anyhow::{Context, Result, bail};
use axum::Router;
use std::{collections::BTreeMap, env, path::Path};

const HELP: &str = "papers SERVICE or COMMAND

Services, each listening on PAPERS_LISTEN:
  reader                   file in, text and places out
  tagger                   text in, guesses out
  records                  keeps everything and talks to Paperless

Commands on the records, with DATABASE_URL:
  again reading|tagging    read or tag all papers again, after an improvement
  measure                  how often each version guessed what a person said

Command on one file:
  read FILE [OUT.pdf]      show the text and the guesses, and write the searchable PDF";

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["reader"] => reader::run().await,
        ["tagger"] => tagger::run().await,
        ["records"] => records::run().await,
        ["again", what @ ("reading" | "tagging")] => records::again(what).await,
        ["measure"] => records::measure().await,
        ["read", file] => read(file, None),
        ["read", file, out] => read(file, Some(out)),
        _ => bail!("{HELP}"),
    }
}

/// A setting that has to be there.
fn setting(name: &str) -> Result<String> {
    env::var(name)
        .ok()
        .filter(|x| !x.is_empty())
        .with_context(|| format!("{name} is not set"))
}

async fn serve(app: Router) -> Result<()> {
    let listen = env::var("PAPERS_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let socket = tokio::net::TcpListener::bind(&listen)
        .await
        .with_context(|| format!("listening on {listen}"))?;
    println!("listening on {listen}");
    let mut stop = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    axum::serve(socket, app)
        .with_graceful_shutdown(async move {
            tokio::select! { _ = stop.recv() => (), _ = tokio::signal::ctrl_c() => () }
        })
        .await?;
    Ok(())
}

fn read(file: &str, out: Option<&str>) -> Result<()> {
    let file = std::fs::read(Path::new(file)).with_context(|| format!("reading {file}"))?;
    let reader = reader::open()?;
    let look = reader.look(&file)?;
    let pages = reader.read(&file, 1..=look.pages)?;
    let paper = wire::ToTag {
        pages: pages.iter().take(records::TAGGED_PAGES as usize).cloned().collect(),
        total: look.pages,
        arrived: chrono::Local::now().date_naive(),
    };
    let text: BTreeMap<u32, String> = pages.iter().map(|p| (p.number, records::text(p))).collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "look": look, "text": text, "guesses": tagger::answer(&paper).guesses,
        }))?
    );
    if let Some(out) = out {
        std::fs::write(out, records::searchable(&file, &pages)?).with_context(|| format!("writing {out}"))?;
    }
    Ok(())
}
