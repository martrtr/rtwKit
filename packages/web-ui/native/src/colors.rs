//! Optional desktop color hint. Only RGB values cross the launch boundary.
use std::{env, fs, path::PathBuf};

fn rgb(text: &str) -> Option<&str> {
    let hex = text.trim().strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
}
fn material(data: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(data).ok()?;
    let keys = [
        "primary",
        "secondary",
        "tertiary",
        "surface",
        "surface_variant",
    ];
    Some(
        keys.iter()
            .map(|key| rgb(json[*key].as_str()?))
            .collect::<Option<Vec<_>>>()?
            .join(","),
    )
}
fn gtk(data: &str) -> Option<String> {
    data.lines().find_map(|line| {
        let entry = line.trim().split(';').next()?;
        let color = entry
            .strip_prefix("--accent-color:")
            .or_else(|| entry.strip_prefix("@define-color accent_color "))?;
        rgb(color).map(str::to_owned)
    })
}
fn kde(data: &str) -> Option<String> {
    let mut category = "";
    let mut selection = None;
    for line in data.lines() {
        if line.starts_with('[') {
            category = line;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if !matches!(
            (category, key),
            ("[General]", "AccentColor") | ("[Colors:Selection]", "BackgroundNormal")
        ) {
            continue;
        }
        let Ok(components) = value
            .split(',')
            .map(str::parse::<u8>)
            .collect::<Result<Vec<_>, _>>()
        else {
            continue;
        };
        if let [r, g, b] = components[..] {
            let color = format!("{r:02x}{g:02x}{b:02x}");
            if key == "AccentColor" {
                return Some(color);
            }
            selection = Some(color);
        }
    }
    selection
}
fn gnome() -> Option<String> {
    let result = std::process::Command::new("gsettings")
        .args(["get", "org.gnome.desktop.interface", "accent-color"])
        .output()
        .ok()?;
    if !result.status.success() {
        return None;
    }
    let value = std::str::from_utf8(&result.stdout)
        .ok()?
        .trim()
        .trim_matches('\'');
    Some(
        match value {
            "blue" => "3584e4",
            "teal" => "2190a4",
            "green" => "3a944a",
            "yellow" => "c88800",
            "orange" => "ed5b00",
            "red" => "e62d42",
            "pink" => "d56199",
            "purple" => "9141ac",
            "slate" => "6f8396",
            _ => return None,
        }
        .to_owned(),
    )
}
fn desktop() -> Option<String> {
    let home = PathBuf::from(env::var_os("HOME")?);
    let config = env::var_os("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from);
    let state =
        env::var_os("XDG_STATE_HOME").map_or_else(|| home.join(".local/state"), PathBuf::from);
    let read = |path: PathBuf| {
        let info = fs::metadata(&path).ok()?;
        if !info.is_file() || info.len() > 512 * 1024 {
            return None;
        }
        fs::read_to_string(path).ok()
    };
    let gtk_color = || gtk(&read(config.join("gtk-4.0/gtk.css"))?);
    let kde_color = || kde(&read(config.join("kdeglobals"))?);
    let desktop = env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_uppercase();
    read(state.join("quickshell/user/generated/colors.json"))
        .and_then(|data| material(&data))
        .or_else(|| {
            if desktop.contains("KDE") {
                kde_color().or_else(gtk_color)
            } else {
                gtk_color()
                    .or_else(|| desktop.contains("GNOME").then(gnome).flatten())
                    .or_else(kde_color)
            }
        })
}
// Per browser process, unrelated to operator authentication. The loopback
// listener never receives a path, a desktop name or arbitrary desktop data.
#[derive(Default)]
pub(super) struct Desktop {
    port: std::sync::Arc<std::sync::atomic::AtomicU16>,
}

fn publish(port: u16, colors: &str) -> std::io::Result<()> {
    use std::{
        io::{Read, Write},
        net::{Ipv4Addr, TcpStream},
        time::Duration,
    };
    let timeout = Duration::from_secs(1);
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), timeout)?;
    stream.set_write_timeout(Some(timeout))?;
    stream.set_read_timeout(Some(timeout))?;
    write!(
        stream,
        "PUT /desktop-colors HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Rtw-Colors: {colors}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = [0; 12];
    stream.read_exact(&mut response)?;
    if &response != b"HTTP/1.1 200" {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

impl Desktop {
    pub(super) fn listen(&self, port: u16) {
        use std::sync::atomic::Ordering;
        if self.port.swap(port, Ordering::Relaxed) != 0 {
            return;
        }
        let listener = self.port.clone();
        std::thread::spawn(move || {
            let mut last = None;
            let mut ttl = 0;
            loop {
                let port = listener.load(Ordering::Relaxed);
                if let Some(colors) = desktop() {
                    let next = (port, colors);
                    if ttl == 0 || last.as_ref() != Some(&next) {
                        if publish(port, &next.1).is_ok() {
                            last = Some(next);
                            ttl = 10;
                        }
                    } else {
                        ttl -= 1;
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
            }
        });
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_sources_are_limited_to_rgb() {
        assert_eq!(gtk(" --accent-color: #aa0099;").as_deref(), Some("aa0099"));
        assert!(gtk("--accent-color: #aa0099&foo;").is_none());
        assert_eq!(
            kde("[Colors:Selection]\nBackgroundNormal=255,0,127").as_deref(),
            Some("ff007f")
        );
        assert!(material(r##"{"primary":"#000000"}"##).is_none());
        let palette = r##"{"primary":"#123456","secondary":"#ab6543","tertiary":"#223344",
            "surface":"#001122","surface_variant":"#456789"}"##;
        assert_eq!(
            material(palette).as_deref(),
            Some("123456,ab6543,223344,001122,456789")
        );
    }
}
