//! The screens, as `pnpm run build` in `web` makes them. All of them are read at the start, so a request can only name one
//! of them and no other file.

use anyhow::{Context, Result};
use axum::{
    Router,
    body::Bytes,
    http::{HeaderName, StatusCode, header},
    response::Redirect,
    routing::get,
};
use std::{fs, path::Path};

/// Only our own scripts run in the page, and it talks to nobody else.
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; \
                      img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; \
                      form-action 'none'; frame-ancestors 'none'";
/// Where the screens can be opened. They read the rest from the address, also whether there is such a paper.
const PAGES: [&str; 4] = ["/", "/library", "/unsure", "/papers/{id}"];
/// Their names change with what is in them.
const FOR_GOOD: &str = "private, max-age=31536000, immutable";

pub(super) fn routes(folder: &Path) -> Result<Router> {
    let read = |path: &Path| {
        fs::read(path)
            .map(Bytes::from)
            .with_context(|| format!("reading {}", path.display()))
    };
    let index = folder.join("index.html");
    if !index.exists() {
        eprintln!("there are no screens in {}", folder.display());
        return Ok(Router::new());
    }
    let index = read(&index)?;
    let page = move || async move {
        let headers = [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, POLICY),
            (
                HeaderName::from_static("permissions-policy"),
                "camera=(self), microphone=(), geolocation=(), usb=(), payment=()",
            ),
        ];
        (headers, index)
    };
    let mut site = Router::new()
        .route(
            "/admin",
            axum::routing::any(|| async { StatusCode::NOT_FOUND }).get(page.clone()),
        )
        .route_layer(axum::middleware::from_fn(super::admin::page))
        // The router's own answer to HEAD has other headers than a route's, which would tell that /admin exists.
        .fallback(|| async { StatusCode::NOT_FOUND });
    for path in PAGES {
        site = site.route(path, get(page.clone()));
    }
    // binventory used to link here.
    site = site.route("/unlock/{level}", get(|| async { Redirect::to("/") }));
    let assets = folder.join("assets");
    for entry in fs::read_dir(&assets).with_context(|| format!("reading {}", assets.display()))? {
        let path = entry?.path();
        let kind = match path.extension().and_then(|end| end.to_str()) {
            Some("js") => "text/javascript; charset=utf-8",
            Some("css") => "text/css; charset=utf-8",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("woff2") => "font/woff2",
            Some("woff") => "font/woff",
            _ => continue,
        };
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .context("a name of letters")?;
        let content = read(&path)?;
        let file = move || async move {
            (
                [(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, FOR_GOOD)],
                content,
            )
        };
        site = site.route(&format!("/assets/{name}"), get(file));
    }
    Ok(site)
}
