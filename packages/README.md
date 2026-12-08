# RTW packages

Package responsibilities and composition are described in the
[architecture](../docs/architecture.md).

The web packages use the runtime provider; each has its own immutable RTW.
Reusable native/WASM libraries live under `crates/`. Browser authoring code lives
under `web/`; it is build-time code, rather than an extra installed service.

A new independently versioned extension belongs in `packages/<slug>/`. Its real
build must produce a valid RTW root before a release can be created. For example:

```toml
schema = 2

[package]
id = "rintawa.rtwkit.example"
name = "Example"
version = "0.1.0"
description = "Example rtwKit package"
license = "GPL-3.0-only"
authors = ["Example Author"]
readme = "README.md"

[build]
artifact-root = "build/rtw"
command = ["bash", "build.sh"]
```

Every direct child directory must be a complete package with `rtwkit.toml`.
rtwKit icons use pixel art, stored as `logo.png` in the package directory and
referenced by `package.logo`. The registry accepts PNG and WebP for all authors.
Build tooling includes package metadata and any declared image and README in the RTW, referenced by archive-root-relative paths in `package-presentation.json`. The local manager renders UTF-8 Markdown declared by `readme.path` (up to 32 KiB, subject to the transport response bound) without executing HTML or fetching remote images. Archive-relative PNG/WebP images (up to 256 KiB and 1024 × 1024) can be opened in the image viewer.
The local manager reads this file from the selected exact archive; icons are
optional PNG/WebP images up to 256 KiB and 1024 × 1024 pixels. `icon.rendering`
is `auto` by default; rtwKit explicitly uses `pixelated`. A launchable web component can override
the package icon in its bundle descriptor with
`icon = { path = "web/icons/graph.png", rendering = "pixelated" }` (archive-root
relative, PNG/WebP, at most 8 KiB and 512×512). For Vite packages, public
assets are copied under `web/` during assembly. The package default remains
independent of component-specific presentation.

Optional bounded `logo` and `readme` assets are published with HTTPS URL,
SHA-256, size and media type so a manager can display them without executing RTW.

The build command is an argv array executed in the package directory. Shell
syntax is not interpreted; invoke `bash` explicitly when needed. Production
installation must never execute source build scripts.

Tag `pkg-<slug>-v<version>` publishes stable asset names `<slug>.rtw` and
`<slug>.registry.json`. The tag, version and digest identify immutable bytes;
each release publishes a new version.
