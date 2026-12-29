use super::{Failure, GONE, Home, INVALID, Result, UNAVAILABLE, catalog, files::filename};
use axum::{
    Json,
    extract::{Multipart, Path, State, multipart::MultipartError},
    http::StatusCode,
};
use serde_json::{Value, json};

struct File {
    name: String,
    media: String,
    content: axum::body::Bytes,
}

fn multipart_error(e: MultipartError) -> Failure {
    Failure(e.status(), "Could not read the upload")
}

fn assemble(mut files: Vec<File>) -> anyhow::Result<File> {
    if files.len() == 1 {
        return Ok(files.remove(0));
    }
    let pictures: Vec<&[u8]> = files.iter().map(|f| f.content.as_ref()).collect();
    Ok(File {
        name: "scan.pdf".into(),
        media: "application/pdf".into(),
        content: super::photos::from_pictures(&pictures)?.into(),
    })
}

pub(super) async fn upload(State(home): State<Home>, mut form: Multipart) -> Result<(StatusCode, Json<Value>)> {
    let mut files = vec![];
    let mut starts: Option<Vec<usize>> = None;
    while let Some(part) = form.next_field().await.map_err(multipart_error)? {
        if part.name() == Some("starts") && starts.is_none() && part.file_name().is_none() {
            starts = Some(serde_json::from_slice(&part.bytes().await.map_err(multipart_error)?).map_err(|_| INVALID)?);
            continue;
        }
        if part.name() != Some("file") {
            return Err(INVALID);
        }
        let name = filename(part.file_name().ok_or(INVALID)?);
        let media = part.content_type().unwrap_or_default().to_owned();
        let content = part.bytes().await.map_err(multipart_error)?;
        match media.as_str() {
            "application/pdf" if content.starts_with(b"%PDF-") => (),
            "image/jpeg" if content.starts_with(&[0xff, 0xd8, 0xff]) => (),
            "image/png" if content.starts_with(b"\x89PNG\r\n\x1a\n") => (),
            _ => {
                return Err(Failure(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "Expected a PDF, PNG or JPEG",
                ));
            }
        };
        files.push(File { name, media, content });
    }
    let starts = starts.unwrap_or_default();
    if files.is_empty()
        || starts.windows(2).any(|w| w[0] >= w[1])
        || starts.iter().any(|i| !(2..=files.len()).contains(i))
    {
        return Err(INVALID);
    }
    let mut groups: Vec<Vec<File>> = vec![];
    for (i, file) in files.into_iter().enumerate() {
        if file.media == "application/pdf"
            || starts.binary_search(&(i + 1)).is_ok()
            || groups.last().is_none_or(|g| g[0].media == "application/pdf")
        {
            groups.push(vec![]);
        }
        groups.last_mut().unwrap().push(file);
    }
    let mut uploaded = vec![];
    for group in groups {
        let file = tokio::task::spawn_blocking(move || assemble(group))
            .await
            .map_err(|_| UNAVAILABLE)?;
        let item = match file {
            Ok(file) => home
                .files
                .put(file.content)
                .await
                .ok()
                .map(|hash| (hash, file.name, file.media)),
            Err(_) => None,
        };
        uploaded.push((uploaded.len(), item));
    }
    uploaded.sort_by(|a, b| a.1.as_ref().map(|v| &v.0).cmp(&b.1.as_ref().map(|v| &v.0)));
    let mut tx = home.pool.begin().await?;
    let job: String = sqlx::query_scalar("INSERT INTO uploads(home) VALUES($1) RETURNING job")
        .bind(&home.name)
        .fetch_one(&mut *tx)
        .await?;
    for (i, item) in uploaded {
        let filing = if let Some((hash, name, media)) = item {
            let paper:i64 = sqlx::query_scalar(
                "INSERT INTO papers(sha256) VALUES($1) ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256 RETURNING id"
            ).bind(hash).fetch_one(&mut *tx).await?;
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES($1,$2,$3,$4)
                 ON CONFLICT(home,paper_id) DO UPDATE SET home=excluded.home RETURNING id",
            )
            .bind(&home.name)
            .bind(paper)
            .bind(name)
            .bind(media)
            .fetch_one(&mut *tx)
            .await?;
            job_queue::Queue::add_in(&mut tx, crate::records::PAPER, &paper.to_string()).await?;
            Some(id)
        } else {
            None
        };
        sqlx::query("INSERT INTO upload_parts(job,position,filing_id) VALUES($1,$2,$3)")
            .bind(&job)
            .bind(i as i32)
            .bind(filing)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, status(State(home), Path(job)).await?))
}

pub(super) async fn status(State(home): State<Home>, Path(job): Path<String>) -> Result<Json<Value>> {
    let parts: Vec<(Option<i64>,bool,bool)> = sqlx::query_as(
        "SELECT h.id, h.id IS NULL OR EXISTS (SELECT FROM jobs WHERE kind IN ('paper','long') AND key=h.paper_id::text AND given_up),
            EXISTS(SELECT FROM jobs WHERE kind IN ('paper','long') AND key=h.paper_id::text AND taken_until IS NOT NULL)
         FROM uploads u JOIN upload_parts part USING(job) LEFT JOIN home_papers h ON part.filing_id=h.id AND h.home=u.home
         WHERE job=$1 AND u.home=$2 ORDER BY position"
    ).bind(&job).bind(&home.name).fetch_all(&home.pool).await?;
    if parts.is_empty() {
        return Err(GONE);
    }
    let ids: Vec<_> = parts.iter().filter_map(|p| p.0).collect();
    let cards = catalog::cards(&home, &ids, false).await?;
    let mut papers = vec![];
    let mut pending = false;
    for (id, failed, _) in &parts {
        let id = id.unwrap_or_default().to_string();
        if let Some(card) = cards.iter().find(|c| c["id"] == id) {
            pending |= !failed && card["ready"] != card["pages"];
            papers.push(card);
        } else if !failed {
            pending = true;
        }
    }
    let state = if pending {
        if !papers.is_empty() || parts.iter().any(|p| p.2) {
            "reading"
        } else {
            "waiting"
        }
    } else if parts.iter().any(|p| p.1) {
        "failed"
    } else {
        "done"
    };
    let mut result = json!({"job":job,"state":state,"papers":papers});
    if state == "failed" {
        result["error"] = json!("Some files could not be filed");
    }
    Ok(Json(result))
}
