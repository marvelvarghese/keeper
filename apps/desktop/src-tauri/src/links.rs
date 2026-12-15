//! `keeper://` deep links (keeper-offline KN-6).
//!
//! The same rule as `appPathFromDesktopLink` in
//! apps/web-console-next/src/lib/desktop.ts: exactly
//! `keeper://w/<slug>/p/<pg_32hex>` or `keeper://w/<slug>/home`, an optional
//! trailing slash, nothing percent-encoded, no query, fragment, user, port or
//! other host. Anything else is ignored. Both are tested against one table,
//! apps/desktop/link-cases.json.

/// The URL scheme the app registers.
pub const SCHEME: &str = "keeper";

const MAX_LEN: usize = 256;

/// A workspace slug as the membership worker accepts one:
/// `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`.
fn is_slug(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 63 {
        return false;
    }
    let alnum = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    alnum(b[0]) && alnum(b[b.len() - 1]) && b.iter().all(|&c| alnum(c) || c == b'-')
}

/// A page id: `^pg_[0-9a-f]{32}$`.
fn is_page_id(s: &str) -> bool {
    match s.strip_prefix("pg_") {
        Some(hex) => hex.len() == 32 && hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)),
        None => false,
    }
}

/// The app address (`/w/<slug>/p/<id>` or `/w/<slug>/home`) a deep link opens,
/// or `None` for anything else.
pub fn app_path(raw: &str) -> Option<String> {
    if raw.len() > MAX_LEN {
        return None;
    }
    let prefix = format!("{SCHEME}://");
    let head = raw.get(..prefix.len())?;
    if !head.eq_ignore_ascii_case(&prefix) {
        return None;
    }
    let rest = &raw[prefix.len()..];
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() < 3 || parts[0] != "w" {
        return None;
    }
    let slug = parts[1];
    if !is_slug(slug) {
        return None;
    }
    if parts.len() == 3 && parts[2] == "home" {
        return Some(format!("/w/{slug}/home"));
    }
    if parts.len() == 4 && parts[2] == "p" && is_page_id(parts[3]) {
        return Some(format!("/w/{slug}/p/{}", parts[3]));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::app_path;

    #[test]
    fn matches_the_shared_table() {
        let table: serde_json::Value = serde_json::from_str(include_str!("../../link-cases.json")).unwrap();
        let cases = table["cases"].as_array().unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let link = case["link"].as_str().unwrap();
            let want = case["path"].as_str().map(str::to_owned);
            assert_eq!(app_path(link), want, "{link}");
        }
    }

    #[test]
    fn slug_length() {
        assert_eq!(app_path(&format!("keeper://w/{}/home", "a".repeat(64))), None);
        let ok = "a".repeat(63);
        assert_eq!(app_path(&format!("keeper://w/{ok}/home")), Some(format!("/w/{ok}/home")));
    }

    #[test]
    fn a_parsed_url_still_matches() {
        // The deep-link plugin hands over `url::Url`s; their serialisation is
        // what `app_path` reads. Dot segments are resolved by the parser and
        // then fail the shape.
        let url = tauri::Url::parse("KEEPER://w/acme/p/pg_0123456789abcdef0123456789abcdef").unwrap();
        assert_eq!(app_path(url.as_str()), Some("/w/acme/p/pg_0123456789abcdef0123456789abcdef".into()));
        let dots = tauri::Url::parse("keeper://w/../home").unwrap();
        assert_eq!(app_path(dots.as_str()), None);
    }
}
