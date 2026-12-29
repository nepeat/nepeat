use axum::{
    http::{HeaderValue, StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use url::form_urlencoded;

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

const POLICY: &str = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; \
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

fn show(look: &Look, status: StatusCode, notice: Option<Notice>, link: &str, text: &str) -> Response {
    let notice = notice.map_or(String::new(), |Notice { title, detail }| {
        let detail = if detail.is_empty() {
            String::new()
        } else {
            format!("<p>{}</p>", safe(detail))
        };
        format!("<section role=\"status\"><h2>{}</h2>{detail}</section>", safe(title))
    });
    let page = format!(
        "<!doctype html>
<html lang=\"en\">
<meta charset=\"utf-8\">
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">
<title>{name}</title>
<link rel=\"icon\" href=\"data:,\">
<link rel=\"stylesheet\" href=\"/auth/look/style.css\">
<main><h1>{name}</h1>{notice}<a class=\"button\" href=\"{link}\">{text}</a></main>
</html>
",
        name = safe(look.name),
        link = safe(link),
        text = safe(text),
    );
    let policy = (header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    (status, [policy], Html(page)).into_response()
}

pub(crate) fn file(look: &Look, name: &str) -> Option<Response> {
    let (_, content) = look.files.iter().find(|(file, _)| *file == name)?;
    let kind = match name.rsplit_once('.')?.1 {
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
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
