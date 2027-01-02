use super::{Home, files::filename, routes, uploads};
use crate::files::sha256;
use anyhow::{Context, Result, ensure};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, header},
};
use serde_json::Value;
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use tower::ServiceExt;

/// Sends files as the screens do, and each one only when the one before is read and tagged. `--emailed WHEN` is about the one
/// file behind it.
pub async fn file_in(files: &[&str]) -> Result<()> {
    send(Home::open().await?, files, Duration::from_secs(1)).await
}

pub(super) async fn send(mut home: Home, files: &[&str], pause: Duration) -> Result<()> {
    // Whoever can start this has the database already. It is asked in this process, so no port is open.
    home.local = true;
    let api = routes(home, Arc::new(Semaphore::new(uploads::AT_ONCE))).layer(axum::Extension(uploads::FileIn));
    let mut left = 0;
    let mut all = vec![];
    let mut given = files.iter();
    while let Some(&one) = given.next() {
        all.push(if one == "--emailed" {
            let when = given.next().context("--emailed without a day")?;
            (*given.next().context("--emailed without a file")?, Some(*when))
        } else {
            (one, None)
        });
    }
    let files = all;
    for (number, &(file, emailed)) in (1..).zip(&files) {
        // The log can be read by more people than the papers, so names stay out of it.
        let at = format!("{number}/{}", files.len());
        let content = tokio::fs::read(file)
            .await
            .with_context(|| format!("{at}: reading the file"))?;
        let hash = sha256(&content);
        let mut upload = answer(&api, form(file, emailed, &hash, &content)?).await?;
        while let Some("waiting" | "reading") = upload["state"].as_str() {
            tokio::time::sleep(pause).await;
            let job = upload["job"].as_str().context("an upload without a number")?;
            upload = answer(&api, Request::get(format!("/uploads/{job}")).body(Body::empty())?).await?;
        }
        let paper = upload["papers"][0]["id"].as_str().unwrap_or("-");
        let state = upload["state"].as_str().unwrap_or("refused");
        println!("{at} {hash} paper {paper} {state}");
        left += usize::from(state != "done");
    }
    ensure!(
        left == 0,
        "{left} of {} files are not in or cannot be read",
        files.len()
    );
    Ok(())
}

fn form(file: &str, emailed: Option<&str>, hash: &str, content: &[u8]) -> Result<Request<Body>> {
    let name = filename(
        Path::new(file)
            .file_name()
            .and_then(|n| n.to_str())
            .context("a file without a name")?,
    );
    // No file has its own hash in it, so that can stand between the parts.
    let emailed = emailed.map_or_else(String::new, |when| {
        format!("--{hash}\r\nContent-Disposition: form-data; name=\"emailed\"\r\n\r\n{when}\r\n")
    });
    let head =
        format!("{emailed}--{hash}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n");
    let body = [head.as_bytes(), content, format!("\r\n--{hash}--\r\n").as_bytes()].concat();
    Ok(Request::post("/uploads")
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={hash}"))
        .body(body.into())?)
}

/// A file that is refused is said so and left out. When papers itself is off, the rest has to wait.
async fn answer(api: &Router, request: Request<Body>) -> Result<Value> {
    let response = api.clone().oneshot(request).await?;
    let status = response.status();
    let answer: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await?)?;
    if let Some(error) = answer["error"].as_str().filter(|_| !status.is_success()) {
        ensure!(status.is_client_error(), "{error}");
        eprintln!("{error}");
    }
    Ok(answer)
}
