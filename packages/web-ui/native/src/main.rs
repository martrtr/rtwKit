//! Web UI's optional browser component. Only explicit endpoint events open a tab.
use anyhow::{Result, ensure};
use serde::Deserialize;
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Event {
    Started { shell: bool },
    Activate,
    Endpoint { port: u16, fragment: Option<String> },
}
fn endpoint(port: u16, fragment: Option<String>) -> Result<String> {
    ensure!(port != 0, "invalid port");
    let mut url = format!("http://127.0.0.1:{port}/");
    if let Some(token) = fragment {
        ensure!(
            !token.is_empty()
                && token.len() <= 256
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
            "invalid launch fragment"
        );
        url.push('#');
        url.push_str(&token);
    }
    Ok(url)
}
#[cfg(target_os = "linux")]
mod colors;

fn main() -> Result<()> {
    println!("ready");
    io::stdout().flush()?;
    #[cfg(target_os = "linux")]
    let desktop = colors::Desktop::default();
    for line in io::stdin().lock().lines() {
        match serde_json::from_str(&line?)? {
            Event::Started { shell } => ensure!(shell, "No active Host shell"),
            Event::Activate => {}
            Event::Endpoint { port, fragment } => {
                let url = endpoint(port, fragment)?;
                #[cfg(target_os = "linux")]
                {
                    desktop.listen(port);
                    if std::env::current_exe()?
                        .with_file_name("palette.toml")
                        .is_file()
                    {
                        // As in terminal mode, the user opens the link. Never
                        // send a private fragment to a redirected log.
                        use std::io::IsTerminal;
                        if url.contains('#') && io::stderr().is_terminal() {
                            eprintln!("Rintawa browser launch (private; do not share): {url}");
                        }
                        continue;
                    }
                }
                if browser(&url).is_err() {
                    eprintln!("Could not open the browser. Launch again to retry.");
                }
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
fn browser(url: &str) -> Result<()> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let url: Vec<u16> = url.encode_utf16().chain([0]).collect();
    // SAFETY: the validated loopback URL is NUL-terminated and lives through this call.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            std::ptr::null(),
            url.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!((result as isize) > 32, "could not open default browser");
    Ok(())
}

#[cfg(not(windows))]
fn browser(url: &str) -> Result<()> {
    use std::process::Stdio;
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let mut child = std::process::Command::new(opener)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    std::thread::spawn(move || {
        if !child.wait().is_ok_and(|status| status.success()) {
            eprintln!("Browser opener failed. Launch again to retry.");
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loopback_only() {
        assert_eq!(
            endpoint(123, Some("Ab_1-".into())).unwrap(),
            "http://127.0.0.1:123/#Ab_1-"
        );
        assert!(endpoint(0, None).is_err());
        for bad in ["", "a b", "x?key", "/", "a\nb"] {
            assert!(endpoint(123, Some(bad.into())).is_err());
        }
    }
}
