use crate::Grant;
use axum::{
    http::{HeaderValue, StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use std::collections::HashMap;
use url::{Url, form_urlencoded};

/// How the pages in front of the door look. All of it is public.
pub struct Look {
    /// The title. It is a part of the names of the cookies too, so it is one word in small letters.
    pub name: &'static str,
    /// What the pages load, with the names they have under `/auth/look/`. `style.css` is one of them.
    pub files: &'static [(&'static str, &'static [u8])],
}

pub(crate) struct Notice<'a> {
    pub title: &'a str,
    pub detail: &'a str,
}

const POLICY: &str = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; \
                      form-action 'none'; frame-ancestors 'none'";

pub(crate) fn sign_in_link(to: &str) -> String {
    format!(
        "/auth/sign-in?{}",
        form_urlencoded::Serializer::new(String::new())
            .append_pair("to", to)
            .finish()
    )
}

pub(crate) fn sign_in(look: &Look, provider: &str, status: StatusCode, notice: Option<Notice>, to: &str) -> Response {
    let text = match status {
        StatusCode::FORBIDDEN => format!("Use another {provider} account"),
        _ => format!("Sign in with {provider}"),
    };
    show(look, status, notice, &sign_in_link(to), &text)
}

pub(crate) fn try_again(look: &Look, status: StatusCode, title: &str, link: &str) -> Response {
    show(
        look,
        status,
        Some(Notice {
            title,
            detail: "Wait a minute.",
        }),
        link,
        "Try again",
    )
}

pub(crate) fn not_valid(look: &Look) -> Response {
    let notice = Notice {
        title: "This request is not valid",
        detail: "Connect again from your assistant.",
    };
    show(
        look,
        StatusCode::BAD_REQUEST,
        Some(notice),
        "/",
        &format!("Open {}", look.name),
    )
}

/// Asks the signed-in person. What the program says about itself is marked as that, and where the answer goes stands above.
pub(crate) fn consent(look: &Look, grant: &Grant, name: &str, to: &Url, asked: &HashMap<String, String>) -> Response {
    let kept: String = asked
        .iter()
        .filter(|(name, _)| !["name", "answer"].contains(&name.as_str()))
        .map(|(name, value)| {
            format!(
                "<input type=\"hidden\" name=\"{}\" value=\"{}\">",
                safe(name),
                safe(value)
            )
        })
        .collect();
    let content = format!(
        "<h2>Connect {host}?</h2>
<section><p class=\"can\">Can {can}</p><p class=\"cannot\">Can’t {cannot}</p></section>
<form method=\"post\" action=\"/oauth/authorize\">{kept}
<label>Name<input name=\"name\" value=\"{name}\" maxlength=\"60\" required autocomplete=\"off\"></label>
<p>It calls itself “{name}”. The answer goes to {to}</p>
<button class=\"button\" name=\"answer\" value=\"allow\">Allow</button>
<button class=\"button other\" name=\"answer\" value=\"cancel\" formnovalidate>Cancel</button></form>",
        host = safe(to.host_str().unwrap_or_default()),
        can = safe(grant.can),
        cannot = safe(grant.cannot),
        name = safe(name),
        to = safe(to.as_str()),
    );
    let mut page = write(look, StatusCode::OK, "", &content);
    let policy = POLICY.replace("form-action 'none'", "form-action 'self'");
    if let Ok(policy) = HeaderValue::from_str(&policy) {
        page.headers_mut().insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    page
}

/// Back to the program. As a page of its own, because browsers hold what a form leads to against `form-action`.
pub(crate) fn lead_back(look: &Look, to: &Url, is_allowed: bool) -> Response {
    let to = safe(to.as_str());
    let title = if is_allowed { "Allowed" } else { "Cancelled" };
    write(
        look,
        StatusCode::OK,
        &format!("<meta http-equiv=\"refresh\" content=\"0;url={to}\">\n"),
        &format!("<section role=\"status\"><h2>{title}</h2></section><a class=\"button\" href=\"{to}\">Continue</a>"),
    )
}

fn show(look: &Look, status: StatusCode, notice: Option<Notice>, link: &str, text: &str) -> Response {
    let notice = notice.map_or(String::new(), |Notice { title, detail }| {
        let detail = if detail.is_empty() {
            String::new()
        } else {
            format!("<p>{}</p>", safe(detail))
        };
        format!("<section role=\"status\"><h2>{}</h2>{detail}</section>", safe(title))
    });
    let content = format!(
        "{notice}<a class=\"button\" href=\"{link}\">{text}</a>",
        link = safe(link),
        text = safe(text),
    );
    write(look, status, "", &content)
}

fn write(look: &Look, status: StatusCode, head: &str, content: &str) -> Response {
    let icons = if look.files.iter().any(|(name, _)| *name == "manifest.webmanifest") {
        r#"<link rel="manifest" href="/auth/look/manifest.webmanifest">
<link rel="apple-touch-icon" href="/auth/look/apple-touch-icon.png">
<link rel="icon" href="/auth/look/icon.svg" type="image/svg+xml">"#
    } else {
        r#"<link rel="icon" href="data:,">"#
    };
    let page = format!(
        "<!doctype html>
<html lang=\"en\">
<meta charset=\"utf-8\">
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">
<title>{name}</title>
{icons}
<link rel=\"stylesheet\" href=\"/auth/look/style.css\">
{head}<main><h1>{name}</h1>{content}</main>
</html>
",
        name = safe(look.name),
    );
    let policy = (header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    (status, [policy], Html(page)).into_response()
}

pub(crate) fn file(look: &Look, name: &str) -> Option<Response> {
    let (_, content) = look.files.iter().find(|(file, _)| *file == name)?;
    let kind = match name.rsplit_once('.')?.1 {
        "css" => "text/css; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "webmanifest" => "application/manifest+json",
        "woff2" => "font/woff2",
        _ => return None,
    };
    Some(
        (
            [
                (header::CONTENT_TYPE, kind),
                (header::CACHE_CONTROL, "public, max-age=3600"),
            ],
            *content,
        )
            .into_response(),
    )
}

fn safe(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(letter),
        }
    }
    out
}
