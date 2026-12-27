//! Browser HTTP routing. Core owns RFC 6455 handshakes and framing.
pub const MAX_HTTP_BYTES: usize = 16 * 1024;
pub struct Head {
    pub path: String,
    pub websocket: bool,
    pub desktop: Option<String>,
}

pub fn parse_head(bytes: &[u8], port: u16) -> Result<Option<(Head, usize)>, &'static str> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut request = httparse::Request::new(&mut headers);
    let length = match request.parse(bytes).map_err(|_| "invalid HTTP")? {
        httparse::Status::Partial => {
            if bytes.len() > MAX_HTTP_BYTES {
                return Err("headers too large");
            }
            return Ok(None);
        }
        httparse::Status::Complete(length) => length,
    };
    if length > MAX_HTTP_BYTES {
        return Err("headers too large");
    }
    let path = request.path.ok_or("missing path")?;
    let publishing = request.method == Some("PUT") && path == "/desktop-colors";
    if (!publishing && request.method != Some("GET"))
        || request.version != Some(1)
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['#', '?'])
    {
        return Err("invalid request target");
    }
    let field = |name: &str| -> Result<Option<&str>, &'static str> {
        let mut matches = request
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case(name));
        let first = matches.next();
        if matches.next().is_some() {
            return Err("duplicate header");
        }
        first
            .map(|h| {
                std::str::from_utf8(h.value)
                    .map(str::trim)
                    .map_err(|_| "invalid header")
            })
            .transpose()
    };
    let expected = format!("127.0.0.1:{port}");
    if field("host")? != Some(expected.as_str())
        || field("transfer-encoding")?.is_some()
        || field("content-length")?.is_some_and(|v| v != "0")
    {
        return Err("invalid host or body");
    }
    let websocket = path == "/bridge";
    if websocket {
        if field("origin")? != Some(format!("http://{expected}").as_str()) {
            return Err("invalid websocket origin");
        }
    } else if field("upgrade")?.is_some() {
        return Err("unexpected upgrade");
    }
    Ok(Some((
        Head {
            path: path.to_owned(),
            websocket,
            desktop: if publishing {
                let value = field("x-rtw-colors")?.ok_or("missing colors")?;
                if field("origin")?.is_some()
                    || !matches!(value.split(',').count(), 1 | 5)
                    || !value
                        .split(',')
                        .all(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
                {
                    return Err("invalid desktop colors");
                }
                Some(value.to_owned())
            } else {
                None
            },
        },
        length,
    )))
}

// Untrusted cosmetic hint only. There is no public HTTP read route.
// Manual and launcher-opened tabs read it through the authenticated shell.
#[derive(Default)]
pub struct DesktopColors(Option<(u64, String)>);
impl DesktopColors {
    pub fn respond(&mut self, colors: String, time: u64) -> Vec<u8> {
        self.0 = Some((time.saturating_add(60_000), colors));
        b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".to_vec()
    }

    pub fn current(&self, time: u64) -> Option<&str> {
        self.0
            .as_ref()
            .filter(|(expiry, _)| *expiry > time)
            .map(|(_, value)| value.as_str())
    }
}

/// Input must remain in the validated artifact namespace, including encoded segments.
pub fn artifact_path(value: &str) -> Result<String, &'static str> {
    let mut bytes = Vec::with_capacity(value.len());
    let raw = value.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        let byte = if raw[i] == b'%' {
            let pair = raw.get(i + 1..i + 3).ok_or("invalid URL escape")?;
            let digit = |c: u8| {
                if c.is_ascii_digit() {
                    Some(c - b'0')
                } else if (b'a'..=b'f').contains(&c.to_ascii_lowercase()) {
                    Some(c.to_ascii_lowercase() - b'a' + 10)
                } else {
                    None
                }
            };
            i += 2;
            digit(pair[0])
                .and_then(|high| digit(pair[1]).map(|low| high * 16 + low))
                .ok_or("invalid URL escape")?
        } else {
            raw[i]
        };
        if byte == 0 || byte == b'\\' || byte.is_ascii_control() {
            return Err("invalid path byte");
        }
        bytes.push(byte);
        i += 1;
    }
    let path = String::from_utf8(bytes).map_err(|_| "invalid path UTF-8")?;
    if path.starts_with('/')
        || path
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err("path traversal");
    }
    Ok(path)
}

pub fn mime(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

pub fn static_headers(port: u16, base: &str, path: &str, size: u64, shell: bool) -> Vec<u8> {
    let origin = format!("http://127.0.0.1:{port}");
    let bundle = format!("{origin}{base}");
    let csp = if shell {
        format!(
            "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src {bundle}; style-src {bundle} 'unsafe-inline'; img-src {bundle} blob: data:; font-src {bundle}; connect-src ws://127.0.0.1:{port}; frame-src {origin}/bundle/; frame-ancestors 'none'; worker-src 'none'"
        )
    } else {
        format!(
            "default-src 'none'; sandbox allow-scripts; base-uri 'none'; object-src 'none'; form-action 'none'; connect-src 'none'; script-src {bundle}; style-src {bundle} 'unsafe-inline'; img-src {bundle} blob: data:; font-src {bundle}; media-src {bundle} blob:; worker-src 'none'; frame-src 'none'; frame-ancestors {origin}"
        )
    };
    format!("HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Security-Policy: {csp}\r\nPermissions-Policy: camera=(), microphone=(), geolocation=(), fullscreen=(), payment=(), usb=(), serial=(), display-capture=()\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\n{}Connection: close\r\n\r\n",mime(path),size,if shell {""}else{"Access-Control-Allow-Origin: *\r\n"}).into_bytes()
}
/// Redirect to inert shell assets, never a bootstrap/session credential.
pub fn shell_redirect(id: &str, entry: &str) -> Vec<u8> {
    format!("HTTP/1.1 302 Found\r\nLocation: /shell/{id}/{entry}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_bytes()
}
pub fn rejected() -> Vec<u8> {
    b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_colors_are_bounded_and_expire() {
        let parse = |method: &str, headers: &str| {
            let request =
                format!("{method} /desktop-colors HTTP/1.1\r\nHost: 127.0.0.1:42\r\n{headers}\r\n");
            parse_head(request.as_bytes(), 42)
                .ok()?
                .and_then(|(head, _)| head.desktop)
        };
        let mut store = DesktopColors::default();
        assert!(parse("PUT", "X-RTW-Colors: 000000,123456\r\n").is_none());
        assert!(parse("PUT", "X-RTW-Colors: abc123\r\nOrigin: null\r\n").is_none());
        assert!(parse("GET", "").is_none());
        store.respond(parse("PUT", "X-RTW-Colors: E3B9E5\r\n").unwrap(), 0);
        assert_eq!(store.current(0), Some("E3B9E5"));
        assert_eq!(store.current(60_000), None);
    }

    #[test]
    fn root_redirect_contains_only_relative_shell_path() {
        let response = String::from_utf8(shell_redirect("fixture", "index.html")).unwrap();
        assert!(response.contains("Location: /shell/fixture/index.html\r\n"));
        assert!(response.contains("Cache-Control: no-store"));
        assert!(!response.contains('#'));
    }
    #[test]
    fn upgrade_checks_exact_host_origin() {
        let request = "GET /bridge HTTP/1.1\r\nHost: 127.0.0.1:42\r\nOrigin: http://127.0.0.1:42\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n";
        assert!(
            parse_head(request.as_bytes(), 42)
                .unwrap()
                .unwrap()
                .0
                .websocket
        );
        for (from, to) in [
            ("127.0.0.1:42", "localhost:42"),
            ("http://127.0.0.1:42", "null"),
            ("GET /bridge", "GET http://127.0.0.1:42/bridge"),
        ] {
            let bad = request.replacen(from, to, 1);
            assert!(parse_head(bad.as_bytes(), 42).is_err());
        }
        for path in [
            "../secret",
            "a/%2e%2e/secret",
            "%2fsecret",
            "a%5cb",
            "a%00b",
        ] {
            assert!(artifact_path(path).is_err());
        }
    }
    #[test]
    fn panel_documents_stay_sandboxed_when_opened_directly() {
        let response = String::from_utf8(static_headers(
            42,
            "/bundle/id/",
            "entry.html",
            1u64 << 40,
            false,
        ))
        .unwrap();
        assert!(response.contains("Content-Length: 1099511627776\r\n"));
        assert!(response.contains("sandbox allow-scripts"));
        assert!(response.contains("connect-src 'none'"));
        assert!(response.contains("Access-Control-Allow-Origin: *"));
        assert!(!response.contains("allow-same-origin"));
        assert!(response.contains("frame-ancestors http://127.0.0.1:42"));
    }
}
