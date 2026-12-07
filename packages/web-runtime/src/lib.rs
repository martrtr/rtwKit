//! Bounded browser protocol and WASM execution target for installed web bundles.

#[cfg(any(test, target_arch = "wasm32"))]
mod descriptor;
pub mod http;
pub mod layout;
#[cfg(any(test, target_arch = "wasm32"))]
mod presentation;
pub mod session;
#[cfg(target_arch = "wasm32")]
mod wasm;
pub mod wire;

/// Local listener configuration, independent of the Host's transport.
pub const DEFAULT_WEB_PORT: u16 = 44719;
pub const WEB_PORT_KEY: &str = "rintawa.web.port.v1";
pub fn web_port(value: Option<&str>) -> Result<u16, &'static str> {
    match value {
        None => Ok(DEFAULT_WEB_PORT),
        Some(v) if !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()) => v
            .parse()
            .map_err(|_| "expected a decimal port from 0 to 65535"),
        _ => Err("expected a decimal port from 0 to 65535"),
    }
}
#[cfg(test)]
#[test]
fn web_port_configuration() {
    assert_eq!(web_port(None), Ok(44719));
    assert_eq!(web_port(Some("0")), Ok(0));
    assert_eq!(web_port(Some("44800")), Ok(44800));
    for value in ["", "-1", "65536", "abc", " 42", "+42"] {
        assert!(web_port(Some(value)).is_err());
    }
}
