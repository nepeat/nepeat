mod api;
mod date;
mod files;
mod reader;
mod records;
mod retention;
mod tagger;
mod wire;

use anyhow::{Context, Result, bail, ensure};
use axum::Router;
use std::{collections::BTreeMap, env, net::SocketAddr, path::Path};

const HELP: &str = "papers SERVICE or COMMAND

Services, each listening on PAPERS_LISTEN:
  reader                   file in, text and places out
  tagger                   text in, guesses out
  records                  takes papers in, has them read and tagged, and keeps everything
  api                      serves the household screens

Commands on the records, with DATABASE_URL:
  purge                    preview expired filings and shared originals (read only, includes titles)
  again reading|tagging    read or tag all papers again, after an improvement
  again tagging PAPER      tag one paper again, by the number in its address
  again numbers [--apply]  count or save bill and receipt numbers from existing readings
  again second [--unsure] [--apply PREVIEW]  estimate or queue independent text readings
  again second import FILE [--apply TOKEN]  preview or import offline readings (- for stdin)
  again names [--apply]    preview or join senders, makers and models that differ only in punctuation or case
  again names join FIELD FROM TO [--apply]  the same for one name that only looks alike
  again garbled [PAPER...]  list papers whose text makes no sense and what a new reading gives, or read these again
                           (requires reader and file settings)
  again tiles [--apply PAPER...]  preview or re-read scans mistaken for text pages (requires reader and file settings)
  again photos             recover grouped photos and re-read pre-scan photos (requires reader and file settings)
  again scans PAPER... [--apply | --undo]
                           preview or replace selected photo scans, or restore their previous readings
  measure                  how often each version guessed what a person said
  sign-out                 signs everybody out everywhere and ends all connections, for example after a phone was lost

Commands with the settings of the api:
  correct PAPER amount|kind VALUE [--apply PREVIEW]  preview or save one correction (shows old and new values)
  correct --inspect-batch           check originals and bill lines (JSON array of paper numbers on stdin)
  correct --inspect-page PAPER PAGE  write a private page JPEG to redirected stdout
  correct --batch [--apply PREVIEW]  correct fields or reverse refund lines together (JSON on stdin)
  correct --undo-batch PREVIEW       undo those corrections together
  correct --emailed [--apply PREVIEW]  fill in when emails were sent (JSON on stdin)
  correct --undo-emailed BATCH       take those days out again
  file-in [--emailed WHEN] FILE...  sends files one by one, each when the one before is read and tagged
                           (WHEN is a day or a time with its zone, for the one file behind it)
  delete SHA256... [--apply PREVIEW]  preview or move selected single-upload papers to Deleted

Command with the settings of the tagger, on invented papers:
  compare-names FILE [ANSWERS]  asks Claude with and without known names and counts, or counts answers from before

Command on one file:
  read FILE                show the text and the guesses";

#[tokio::main]
async fn main() -> Result<()> {
    // The message of a panic can hold what stands in a paper.
    std::panic::set_hook(Box::new(|panic| match panic.location() {
        Some(at) => eprintln!("panicked at {at}"),
        None => eprintln!("panicked"),
    }));
    let args: Vec<String> = env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["reader"] => reader::run().await,
        [reader::PROCESS] => reader::process(),
        [reader::PROCESS, "pdf"] => reader::pdf_process(),
        ["tagger"] => tagger::run().await,
        ["records"] => records::run().await,
        ["purge"] => retention::preview().await,
        ["api"] => api::run().await,
        ["again", "numbers"] | ["again", "numbers", "--apply"] => records::numbers(args.len() == 3).await,
        ["again", "second", ref rest @ ..] => records::second::again(rest).await,
        ["again", "names"] | ["again", "names", "--apply"] => records::names(None, args.len() == 3).await,
        ["again", "names", "join", field, from, to] => records::names(Some((field, from, to)), false).await,
        ["again", "names", "join", field, from, to, "--apply"] => records::names(Some((field, from, to)), true).await,
        ["again", "tiles"] => records::tiles::run(&[]).await,
        ["again", "tiles", "--apply", ref papers @ ..] if !papers.is_empty() => records::tiles::run(papers).await,
        ["again", "garbled", ref papers @ ..] => {
            let papers = papers
                .iter()
                .map(|id| id.parse().with_context(|| format!("{id} is no paper")));
            records::garbled(&papers.collect::<Result<Vec<i64>>>()?).await
        }
        ["again", "scans", ref papers @ ..] => records::scans::run(papers).await,
        ["again", what @ ("reading" | "tagging" | "photos")] => records::again(what).await,
        ["again", "tagging", paper] => records::tag_again(paper.parse().context("PAPER is a number")?).await,
        ["measure"] => records::measure().await,
        ["compare-names", file] => tagger::compare_names(Path::new(file), None).await,
        ["compare-names", file, answers] => tagger::compare_names(Path::new(file), Some(Path::new(answers))).await,
        ["sign-out"] => api::sign_out().await,
        ["correct", ref args @ ..] => api::correct(args).await,
        ["file-in", ref files @ ..] if !files.is_empty() => api::file_in(files).await,
        ["delete", ref args @ ..] => api::delete(args).await,
        ["read", file] => read(file),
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

fn home_name() -> String {
    env::var("PAPERS_HOME").unwrap_or_else(|_| "home".into())
}

/// The currency at home. "$" is US dollars there unless a paper says something else.
fn home_currency() -> Result<String> {
    let currency = setting("HOME_CURRENCY").unwrap_or_else(|_| wire::dollars());
    ensure!(
        currency.len() == 3 && currency.bytes().all(|b| b.is_ascii_uppercase()),
        "HOME_CURRENCY is a code such as USD, and not {currency:?}"
    );
    Ok(currency)
}

async fn serve(app: Router) -> Result<()> {
    let listen = env::var("PAPERS_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let socket = tokio::net::TcpListener::bind(&listen)
        .await
        .with_context(|| format!("listening on {listen}"))?;
    println!("listening on {listen}");
    let mut stop = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    axum::serve(socket, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async move {
            tokio::select! { _ = stop.recv() => (), _ = tokio::signal::ctrl_c() => () }
        })
        .await?;
    Ok(())
}

fn read(file: &str) -> Result<()> {
    let file = std::fs::read(Path::new(file)).with_context(|| format!("reading {file}"))?;
    let reader = reader::open()?;
    let look = reader.look(&file)?;
    let pages = reader.read_scans(&file, 1..=look.pages)?;
    let paper = wire::ToTag {
        known: vec![],
        pages: pages.iter().take(records::TAGGED_PAGES as usize).cloned().collect(),
        total: look.pages,
        arrived: chrono::Local::now().date_naive(),
        home_currency: home_currency()?,
        again: false,
        images: vec![],
    };
    let tagged = tagger::answer(&paper);
    let text: BTreeMap<u32, String> = pages.iter().map(|p| (p.number, records::text(p))).collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "look": look, "text": text, "guesses": tagged.guesses, "bill": tagged.bill,
        }))?
    );
    Ok(())
}
