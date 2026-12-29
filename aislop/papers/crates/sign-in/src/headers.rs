use axum::{
    Router,
    http::{HeaderName, HeaderValue, header},
    middleware,
    response::Response,
};

/// For everything that does not bring its own policy, such as a file that somebody sent in. Opened by itself it can run
/// nothing and is not a part of the app's origin.
const NOTHING: &str = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";

const ALWAYS: [(HeaderName, &str); 5] = [
    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    (header::X_FRAME_OPTIONS, "DENY"),
    (header::REFERRER_POLICY, "same-origin"),
    (HeaderName::from_static("cross-origin-opener-policy"), "same-origin"),
    (HeaderName::from_static("cross-origin-resource-policy"), "same-origin"),
];

/// Adds the headers that keep a browser careful. An answer that names its own content policy or how long it may be kept
/// has thought about it. `is_live` also makes browsers refuse to come without https for a year.
pub fn harden(app: Router, is_live: bool) -> Router {
    app.layer(middleware::map_response(move |mut response: Response| async move {
        let headers = response.headers_mut();
        for (name, value) in ALWAYS {
            headers.insert(name, HeaderValue::from_static(value));
        }
        for (name, value) in [
            (
                HeaderName::from_static("permissions-policy"),
                "camera=(), microphone=(), geolocation=(), usb=(), payment=()",
            ),
            (header::CONTENT_SECURITY_POLICY, NOTHING),
            (header::CACHE_CONTROL, "private, no-store"),
        ] {
            headers.entry(name).or_insert(HeaderValue::from_static(value));
        }
        if is_live {
            headers.insert(
                header::STRICT_TRANSPORT_SECURITY,
                HeaderValue::from_static("max-age=31536000"),
            );
        }
        response
    }))
}
