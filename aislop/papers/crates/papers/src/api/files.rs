use super::{GONE, Home, Result, UNAVAILABLE};
use axum::{
    body::Bytes,
    extract::{Extension, Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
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
    if let Some(Extension(signed)) = signed
        && !signed.is_active().await?
    {
        return Err(super::Failure(
            axum::http::StatusCode::UNAUTHORIZED,
            "Sign in to see papers",
        ));
    }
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
}

pub(super) async fn page(
    State(home): State<Home>,
    Path((id, number)): Path<(i64, i32)>,
    Query(query): Query<Picture>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Response> {
    let bytes = picture(&home, id, number, matches!(query.size, Size::Thumb), query.original).await?;
    if let Some(Extension(signed)) = signed
        && !signed.is_active().await?
    {
        return Err(super::Failure(
            axum::http::StatusCode::UNAUTHORIZED,
            "Sign in to see papers",
        ));
    }
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], bytes).into_response())
}

pub(super) async fn picture(home: &Home, id: i64, number: i32, thumb: bool, original: bool) -> Result<Bytes> {
    // What was read before there were scans has its places on the photo.
    let (hash, source, original): (String, i32, bool) = sqlx::query_as(
        "SELECT coalesce(photo.sha256,f.sha256),CASE WHEN photo.sha256 IS NULL THEN v.source_page ELSE 1 END,
            $4 OR EXISTS (SELECT FROM readings r WHERE r.id=v.reading AND r.reader='pp-ocrv6-small' AND r.version IN ('1','2'))
         FROM visible_pages v JOIN home_papers h ON h.id=v.source_id JOIN papers f ON f.id=h.paper_id
         LEFT JOIN photo_files photo ON $4 AND photo.filing_id=h.id AND photo.number=v.source_page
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
