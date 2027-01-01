use super::{GONE, Home, Result, UNAVAILABLE};
use crate::reader::{Geometry, Rendered};
use axum::{
    Json,
    body::Bytes,
    extract::{Extension, Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use base64::{Engine, prelude::BASE64_STANDARD as STANDARD};
use futures_util::TryStreamExt;
use page_reader::{Line, Page};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use sign_in::SignedIn;

pub(super) fn filename(name: &str) -> String {
    let name: String = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | ':' | ';' | '\u{202a}'..='\u{202e}'))
        .take(180)
        .collect();
    let name = name.trim_matches([' ', '.']);
    if name.is_empty() { "paper".into() } else { name.into() }
}

pub(super) async fn original(
    State(home): State<Home>,
    Path(id): Path<i64>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Response> {
    let file = sqlx::query_as(
        "SELECT p.sha256,h.name,h.media_type FROM home_papers h JOIN papers p ON p.id=h.paper_id
         WHERE h.id=$1 AND h.home=$2 AND (h.state='active' OR EXISTS (
             SELECT FROM visible_pages v WHERE v.source_id=h.id AND v.home=h.home))",
    )
    .bind(id)
    .bind(&home.name)
    .fetch_optional(&home.pool)
    .await?
    .ok_or(GONE)?;
    download(&home, file, signed).await
}

pub(super) async fn photo(
    State(home): State<Home>,
    Path((id, number)): Path<(i64, i32)>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Response> {
    let file =
        sqlx::query_as("SELECT sha256,name,media_type FROM visible_photos WHERE id=$1 AND number=$2 AND home=$3")
            .bind(id)
            .bind(number)
            .bind(&home.name)
            .fetch_optional(&home.pool)
            .await?
            .ok_or(GONE)?;
    download(&home, file, signed).await
}

async fn download(
    home: &Home,
    (hash, name, media): (String, String, String),
    signed: Option<Extension<SignedIn>>,
) -> Result<Response> {
    let content = home.files.original(&hash).await.map_err(|_| UNAVAILABLE)?.ok_or(GONE)?;
    check_session(signed).await?;
    let name = filename(&name);
    let fallback: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || ".-_ ".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded = utf8_percent_encode(&name, NON_ALPHANUMERIC);
    let disposition = format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}");
    let media = match media.as_str() {
        "application/pdf" | "image/jpeg" | "image/png" | "image/webp" => media,
        _ => "application/octet-stream".into(),
    };
    Ok((
        [
            (header::CONTENT_TYPE, media),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        content,
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Size {
    Thumb,
    Full,
}

#[derive(Deserialize)]
pub(super) struct Picture {
    size: Size,
    #[serde(default)]
    original: bool,
    /// `false` gives only the lines of a layout.
    image: Option<bool>,
}

#[derive(Serialize)]
pub(super) struct Layout {
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    /// Absent while the page is not read.
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<Vec<Line>>,
    /// What Sonnet read on the page, when it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    sonnet: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Contents {
    #[serde(default)]
    text: bool,
}

#[derive(Serialize)]
pub(super) struct Contained {
    /// Width by height.
    ratio: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sonnet: Option<String>,
}

/// What is needed to lay out and search a whole paper before its pages are loaded. Null is a page without a reading.
pub(super) async fn pages(
    State(home): State<Home>,
    Path(id): Path<i64>,
    Query(Contents { text }): Query<Contents>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Json<Vec<Option<Contained>>>> {
    let layout = if text {
        "p.layout"
    } else {
        "p.layout - 'lines' || '{\"lines\":[]}'"
    };
    let query = format!(
        "SELECT {layout},s.text FROM visible_pages v LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         LEFT JOIN reread_text s ON $3 AND s.filing_id=v.id AND s.number=v.number
         WHERE v.id=$1 AND v.home=$2 ORDER BY v.number",
    );
    let contained = |sqlx::types::Json(page): sqlx::types::Json<Page>, sonnet| Contained {
        ratio: f64::from(page.width) / f64::from(page.height),
        lines: text.then(|| placed(page.lines).into_iter().map(|line| line.text).collect()),
        sonnet,
    };
    // The places are many times longer than the text, so they are not in memory for the whole paper.
    let pages: Vec<_> = sqlx::query_as(sqlx::AssertSqlSafe(query))
        .bind(id)
        .bind(&home.name)
        .bind(text)
        .fetch(&home.pool)
        .map_ok(|(page, sonnet): (Option<sqlx::types::Json<Page>>, Option<String>)| {
            page.map(|page| contained(page, sonnet))
        })
        .try_collect()
        .await?;
    check_session(signed).await?;
    if pages.is_empty() {
        return Err(GONE);
    }
    Ok(Json(pages))
}

/// The lines with a place on the page. A PDF can have text outside of it, which no picture shows.
fn placed(lines: Vec<Line>) -> Vec<Line> {
    let whole = |mut line: Line| {
        for part in line.quad.iter_mut().flatten() {
            *part = part.clamp(0.0, 1.0);
        }
        let letters = line.text.chars().count();
        let is_right = line.edges.len() == letters + 1
            && line.edges.iter().all(|x| (0.0..=1.0).contains(x))
            && line.edges.is_sorted()
            && line.edges.last() == Some(&1.0);
        if !is_right {
            line.edges = (0..=letters).map(|i| i as f32 / letters.max(1) as f32).collect();
        }
        line
    };
    let is_placed = |line: &Line| {
        let [a, b, c, d] = line.quad;
        !line.text.is_empty() && (c[0] - a[0]) * (d[1] - b[1]) > (c[1] - a[1]) * (d[0] - b[0])
    };
    lines.into_iter().map(whole).filter(is_placed).collect()
}

#[derive(sqlx::FromRow)]
struct Source {
    hash: String,
    photo: Option<String>,
    source_page: i32,
    version: String,
    layout: Option<sqlx::types::Json<Page>>,
    sonnet: Option<String>,
}

async fn page_query(home: &Home) -> Result<sqlx::Transaction<'static, sqlx::Postgres>> {
    let mut tx = home.pool.begin().await?;
    sqlx::query("SET LOCAL jit = off").execute(&mut *tx).await?;
    Ok(tx)
}

pub(super) async fn layout(
    State(home): State<Home>,
    Path((id, number)): Path<(i64, i32)>,
    Query(query): Query<Picture>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Json<Layout>> {
    let mut tx = page_query(&home).await?;
    let source: Source = sqlx::query_as(
        "SELECT f.sha256 AS hash,photo.sha256 AS photo,v.source_page,r.version,p.layout,s.text AS sonnet
         FROM visible_pages v JOIN readings r ON r.id=v.reading JOIN papers f ON f.id=r.paper_id
         LEFT JOIN visible_photos photo ON $4 AND photo.home=v.home AND photo.id=v.id AND photo.number=$2 AND photo.page=v.number
         LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         LEFT JOIN reread_text s ON NOT $4 AND s.filing_id=v.id AND s.number=v.number
         WHERE v.id=$1 AND v.home=$3 AND CASE WHEN $4 THEN photo.number ELSE v.number END=$2",
    )
    .bind(id)
    .bind(number)
    .bind(&home.name)
    .bind(query.original)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(GONE)?;
    tx.commit().await?;
    // Nothing while the page is not read, or when reading it failed.
    let found = source.layout.map(|layout| layout.0);
    let found = found.filter(|page| page.number == source.source_page as u32);
    if query.image == Some(false) {
        // The lines of an original photo are not kept, and reading it again takes seconds.
        if query.original {
            return Err(super::INVALID);
        }
        check_session(signed).await?;
        let mut lines = placed(found.ok_or(UNAVAILABLE)?.lines);
        lines.iter_mut().for_each(shorten);
        return Ok(Json(Layout {
            image: None,
            lines: Some(lines),
            sonnet: source.sonnet,
        }));
    }
    let (hash, page) = match source.photo {
        Some(hash) => (hash, 1),
        None => (source.hash, source.source_page as u32),
    };
    let thumb = matches!(query.size, Size::Thumb);
    let drawn = home
        .files
        .layout(
            &hash,
            page,
            thumb,
            query.original,
            found
                .as_ref()
                .and_then(|p| p.scan.as_deref())
                .unwrap_or(&source.version),
        )
        .await;
    let (image, lines) = match drawn {
        Ok(Rendered { image, geometry, .. }) => match geometry {
            Geometry::Stored => (image, found.map(|page| page.lines)),
            Geometry::Original(lines) => (image, Some(lines)),
        },
        // An original photo is read for its places, which can fail where its picture does not. With text known to be
        // on it, it does not come without them.
        Err(_) if query.original && found.is_none_or(|page| page.lines.is_empty()) => {
            let image = picture(&home, id, number, thumb, true).await?;
            (STANDARD.encode(image), None)
        }
        Err(_) => return Err(UNAVAILABLE),
    };
    check_session(signed).await?;
    if image.is_empty() {
        return Err(UNAVAILABLE);
    }
    Ok(Json(Layout {
        image: Some(image),
        lines: lines.map(placed),
        sonnet: source.sonnet,
    }))
}

/// To a tenth of a thousandth of the page, which nobody can see, for half of the bytes.
fn shorten(line: &mut Line) {
    for part in line.quad.iter_mut().flatten().chain(&mut line.edges) {
        *part = (*part * 1e4).round() / 1e4;
    }
}

pub(super) async fn page(
    State(home): State<Home>,
    Path((id, number)): Path<(i64, i32)>,
    Query(query): Query<Picture>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Response> {
    let bytes = picture(&home, id, number, matches!(query.size, Size::Thumb), query.original).await?;
    check_session(signed).await?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], bytes).into_response())
}

async fn check_session(signed: Option<Extension<SignedIn>>) -> Result<()> {
    if let Some(Extension(signed)) = signed
        && !signed.is_active().await?
    {
        return Err(super::Failure(
            axum::http::StatusCode::UNAUTHORIZED,
            "Sign in to see papers",
        ));
    }
    Ok(())
}

pub(super) async fn picture(home: &Home, id: i64, number: i32, thumb: bool, original: bool) -> Result<Bytes> {
    if original
        && let Some(hash) =
            sqlx::query_scalar::<_, String>("SELECT sha256 FROM visible_photos WHERE id=$1 AND number=$2 AND home=$3")
                .bind(id)
                .bind(number)
                .bind(&home.name)
                .fetch_optional(&home.pool)
                .await?
    {
        return home.files.picture(&hash, 1, thumb, "1").await.map_err(|_| UNAVAILABLE);
    }
    // What was read before there were scans has its places on the photo.
    let mut tx = page_query(home).await?;
    let (hash, source, version): (String, i32, String) = sqlx::query_as(
        "SELECT f.sha256,v.source_page,CASE WHEN $4 THEN '1' WHEN r.reader='pp-ocrv6-small' THEN coalesce(p.layout->>'scan',r.version) ELSE '' END
         FROM visible_pages v JOIN readings r ON r.id=v.reading JOIN papers f ON f.id=r.paper_id
         LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE v.id=$1 AND v.number=$2 AND v.home=$3",
    )
    .bind(id)
    .bind(number)
    .bind(&home.name)
    .bind(original)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(GONE)?;
    tx.commit().await?;
    home.files
        .picture(&hash, source as u32, thumb, &version)
        .await
        .map_err(|_| UNAVAILABLE)
}
