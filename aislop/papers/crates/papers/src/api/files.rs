use super::{GONE, Home, Result, UNAVAILABLE};
use crate::reader::{Geometry, Rendered};
use axum::{
    Json,
    body::Bytes,
    extract::{Extension, Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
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
    lines: Vec<Line>,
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
        "SELECT {layout} FROM visible_pages v LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE v.id=$1 AND v.home=$2 ORDER BY v.number LIMIT $3 OFFSET $4",
    );
    let contained = |sqlx::types::Json(page): sqlx::types::Json<Page>| Contained {
        ratio: f64::from(page.width) / f64::from(page.height),
        lines: text.then(|| match shown(page) {
            lines if lines.iter().all(usable) => lines.into_iter().map(|line| line.text).collect(),
            _ => vec![],
        }),
    };
    // The places are many times longer than the text, so they are not in memory for the whole paper.
    const AT_ONCE: usize = 100;
    let mut pages = vec![];
    loop {
        let next: Vec<Option<sqlx::types::Json<Page>>> = sqlx::query_scalar(sqlx::AssertSqlSafe(query.clone()))
            .bind(id)
            .bind(&home.name)
            .bind(AT_ONCE as i64)
            .bind(pages.len() as i64)
            .fetch_all(&home.pool)
            .await?;
        let is_last = next.len() < AT_ONCE;
        pages.extend(next.into_iter().map(|page| page.map(contained)));
        if is_last {
            break;
        }
    }
    check_session(signed).await?;
    if pages.is_empty() {
        return Err(GONE);
    }
    Ok(Json(pages))
}

/// A PDF can have text outside of its page, which no picture shows.
fn shown(page: Page) -> Vec<Line> {
    let is_text = page.source == page_reader::Source::Text;
    let is_shown = |line: &Line| !is_text || !is_outside(line);
    page.lines.into_iter().filter(is_shown).collect()
}

#[derive(sqlx::FromRow)]
struct Source {
    hash: String,
    photo: Option<String>,
    source_page: i32,
    version: String,
    layout: Option<sqlx::types::Json<Page>>,
}

pub(super) async fn layout(
    State(home): State<Home>,
    Path((id, number)): Path<(i64, i32)>,
    Query(query): Query<Picture>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Json<Layout>> {
    let source: Source = sqlx::query_as(
        "SELECT f.sha256 AS hash,photo.sha256 AS photo,v.source_page,r.version,p.layout
         FROM visible_pages v JOIN readings r ON r.id=v.reading JOIN papers f ON f.id=r.paper_id
         LEFT JOIN visible_photos photo ON $4 AND photo.home=v.home AND photo.id=v.id AND photo.number=$2 AND photo.page=v.number
         LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE v.id=$1 AND v.home=$3 AND CASE WHEN $4 THEN photo.number ELSE v.number END=$2",
    )
    .bind(id)
    .bind(number)
    .bind(&home.name)
    .bind(query.original)
    .fetch_optional(&home.pool)
    .await?
    .ok_or(GONE)?;
    let page = source.layout.ok_or(UNAVAILABLE)?.0;
    if page.number != source.source_page as u32 {
        return Err(UNAVAILABLE);
    }
    if query.image == Some(false) {
        // The lines of an original photo are not kept, and reading it again takes seconds.
        if query.original {
            return Err(super::INVALID);
        }
        check_session(signed).await?;
        let mut lines = shown(page);
        if !lines.iter().all(usable) {
            return Err(UNAVAILABLE);
        }
        lines.iter_mut().for_each(shorten);
        return Ok(Json(Layout { image: None, lines }));
    }
    let (hash, number) = match source.photo {
        Some(hash) => (hash, 1),
        None => (source.hash, page.number),
    };
    let thumb = matches!(query.size, Size::Thumb);
    let Rendered { image, geometry, .. } = home
        .files
        .layout(&hash, number, thumb, query.original, &source.version)
        .await
        .map_err(|_| UNAVAILABLE)?;
    check_session(signed).await?;
    let lines = match geometry {
        Geometry::Stored => shown(page),
        Geometry::Original(lines) => lines,
    };
    if image.is_empty() || lines.is_empty() || !lines.iter().all(usable) {
        return Err(UNAVAILABLE);
    }
    Ok(Json(Layout {
        image: Some(image),
        lines,
    }))
}

/// Places are kept inside the page, so that what is outside has no width or no height left.
fn is_outside(line: &Line) -> bool {
    let [start, _, end, _] = line.quad;
    start[0] == end[0] || start[1] == end[1]
}

/// To a tenth of a thousandth of the page, which nobody can see, for half of the bytes.
fn shorten(line: &mut Line) {
    for part in line.quad.iter_mut().flatten().chain(&mut line.edges) {
        *part = (*part * 1e4).round() / 1e4;
    }
}

fn usable(line: &Line) -> bool {
    let part = |x: &f32| (0.0..=1.0).contains(x);
    let [a, b, c, d] = line.quad;
    !line.text.is_empty()
        && line.quad.iter().flatten().all(part)
        && (c[0] - a[0]) * (d[1] - b[1]) > (c[1] - a[1]) * (d[0] - b[0])
        && line.edges.len() == line.text.chars().count() + 1
        && line.edges.iter().all(part)
        && line.edges.is_sorted()
        && line.edges.last() == Some(&1.0)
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
        return home.files.picture(&hash, 1, thumb, true).await.map_err(|_| UNAVAILABLE);
    }
    // What was read before there were scans has its places on the photo.
    let (hash, source, original): (String, i32, bool) = sqlx::query_as(
        "SELECT f.sha256,v.source_page,
            $4 OR EXISTS (SELECT FROM readings r WHERE r.id=v.reading AND r.reader='pp-ocrv6-small' AND r.version IN ('1','2'))
         FROM visible_pages v JOIN home_papers h ON h.id=v.source_id JOIN papers f ON f.id=h.paper_id
         WHERE v.id=$1 AND v.number=$2 AND v.home=$3",
    )
    .bind(id)
    .bind(number)
    .bind(&home.name)
    .bind(original)
    .fetch_optional(&home.pool)
    .await?
    .ok_or(GONE)?;
    home.files
        .picture(&hash, source as u32, thumb, original)
        .await
        .map_err(|_| UNAVAILABLE)
}
