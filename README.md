# rtwKit

rtwKit contains the standard extension packages for
[Rintawa](https://github.com/martrtr/rintawa). Each package can be built and
released independently as an immutable `.rtw` artifact.

[Architecture](docs/architecture.md) ·
[Data flows](docs/architecture/data-flows.md)

## Packages

| Directory | Package |
| --- | --- |
| <img src="packages/web-runtime/logo.png" width="32" height="32" align="middle" alt=""> [web-runtime](packages/web-runtime) | Sandboxed runtime for packaged web components |
| <img src="packages/web-ui/logo.png" width="32" height="32" align="middle" alt=""> [web-ui](packages/web-ui) | React/Dockview application shell |
| [settings-ui](packages/settings-ui) | Scoped settings and appearance panels |
| [package-manager](packages/package-manager) | Local RTW library and scoped configuration |
| [character](packages/character) | Native Character profiles, editor and scene cast |
| [tavern](packages/tavern) | Tavern V2/V3 story source for initial World setup |
| <img src="packages/chat/logo.png" width="32" height="32" align="middle" alt=""> [chat](packages/chat) | Persistent World conversations |
| [world-atlas](packages/world-atlas) | Optional lorebook and location authoring |
| [scenes](packages/scenes) | Named contexts over arbitrary World items |
| [memory](packages/memory) | Explicit source-bound observations and authored recollections |
| [execution](packages/execution) | Generic bounded execution runner |
| [narrator](packages/narrator) | Native Narrator and World setup |
| [narrative-policy](packages/narrative-policy) | Replaceable narrative dataflow policy |
| [narrative-direction](packages/narrative-direction) | Next subject, narration or end |
| [ai-provider](packages/ai-provider) | Shared OpenAI-compatible provider settings and inference |

rtwKit package icons use pixel art. This is the visual convention of this repository;
other Rintawa packages may use any supported icon style.

See the individual package directories for implementation details and build commands.
See [Scenes](packages/scenes/README.md) for contextual item membership,
contributed catalogs and replacement contracts.

## Current status

The browser foundation uses a sandboxed WASM web runtime, a
React/Dockview shell and World-scoped Chat, Character, execution runner/policy and AI packages.
Chat data persists across Host restart; AI remains optional and requires explicit
local capability and credential approval.

## CSS snippets

Under **Settings → Appearance → Tab styles**, enable **Show icons instead of
tab names** to use icon-only tabs wherever an icon is available.

In **Settings → Appearance → CSS snippets**, create a snippet or import a
`.css` file. Each snippet has its own switch. You can edit or export saved CSS
and move snippets up or down. Enabled sheets apply from top to bottom,
so later sheets win when the cascade gives otherwise identical rules equal
priority. The browser profile stores your snippets and their switches.

CSS snippets style the workspace, its tabs and dialogs, the World pages and
the bundled Home renderer. Extension panels receive the shared appearance
tokens through their existing theme contract.

The shell and Home each load the stylesheet in their own document. Use
`[data-rtw-view="shell"]`, `[data-rtw-view="workspace"]`,
`[data-rtw-view="world-overview"]`, `[data-rtw-view="world-settings"]` or
`[data-rtw-view="home"]` to scope rules. Component classes can change between
releases. The web runtime allows embedded `data:` images and limits resource
loads to its existing content policy. Import a local, self-contained stylesheet.

Use `--rtw-border-width`, the `--rtw-radius-*` tokens and
`--rtw-selection-inline-size` or `--rtw-selection-block-size` to change the
default outlines, corners and active indicators. A size of `0` hides the
corresponding stroke.

For example, the following gives the shell and Home header translucent surfaces.

```css
:root {
  --rtw-surface: rgb(30 45 68 / 68%) !important;
  --rtw-radius-card: 20px !important;
}

[data-rtw-view="shell"] .world-rail,
[data-rtw-view="home"] .home-intro {
  background: var(--rtw-surface);
  backdrop-filter: blur(18px) saturate(150%);
}
```

Press **Ctrl+Shift+F9** (**⌘+Shift+F9** on Mac) in the shell, Home or Appearance
to disable all snippets. Open the shell URL with `#safe-theme` to pause
snippets for the current page while keeping their switches saved.

## Package distribution

The [Linux and Windows installers](https://github.com/martrtr/rintawa/tree/dev#install-on-windows)
offer the [recommended dev kit](https://github.com/martrtr/rtwKit/releases/tag/recommended-dev).
It includes the desktop shell, Settings, Packages and a Text Roleplay template.
CI builds changed RTWs, checks the Core interface, starts an isolated Home
and signs a separate index for each platform. Only Web UI needs a platform-specific
browser binary. The installers apply the initial grants only to a fresh Home.
The same signed platform index lists exact sizes and SHA-256 digests for
individual RTWs. Packages reads it from the selected channel and downloads
changed archives by digest. Review each replacement before activating it.

Tagged package releases publish a versioned `.rtw` artifact to GitHub Releases.
The registry index is published on GitHub Pages:

https://martrtr.github.io/rtwKit/index.json

Package metadata, release digests and download URLs are generated by the registry
tooling. Source directories are independent of the versioned artifacts installed
by the Rintawa Host.

## Development

See the [complete development workflow in Core](https://github.com/martrtr/rintawa/blob/dev/docs/development.md)
for setup, full-app runs, Vite previews, and extension installation. Use the
pinned Rust toolchain, Node.js 24+ (CI uses 26), Python 3.11+, Bash and Git.
For the Nix setup, enter the Kit shell first.

```sh
nix develop     # Optional: enter the Nix development environment.
npm run setup   # Install locked browser dependencies.
```

With Core cloned next to rtwKit (or set `RINTAWA_CORE_SOURCE` to its path):

```sh
npm run dev:app     # Build, install, start Host and watch both repositories.
npm run dev:app -- --no-watch  # Launch once for manual package testing.
npm run build:kit   # Build the complete stock kit without installation.
npm run install:kit # Install/refresh the kit without starting Host.
npm run dev         # Start Vite HMR for standalone React component previews.
```

The npm app commands use a disposable development home at `target/dev-home`.
For a persistent home, add `RINTAWA_HOME=/absolute/path/to/rintawa-data` to
the Core checkout’s private `.env`. Both launchers read it automatically.
An exported `RINTAWA_HOME` overrides the file, and `--home PATH` takes priority
over both. The launcher refreshes extension selections in the chosen home.
The initial app build uses Core's optimized incremental `app-dev` profile;
`RINTAWA_CORE_PROFILE=release` selects the production profile. Subsequent builds
reuse verified RTWs by package and actual local dependencies; the stock
template is rebuilt when its embedded packages, Core or authoring inputs change.

### Package and GUI development

```sh
npm run build:package -- web-ui  # Build only the shell RTW into target/local-kit.
npm run dev:cli -- package-install target/local-kit/web-ui.rtw # Import without activation.
npm run dev:cli -- install target/local-kit/web-ui.rtw # Select the baseline build.
npm run dev:cli -- list         # Show baseline selections.
npm run typecheck               # Check TypeScript.
npm run test:bridge             # Run bridge and UI tests.
npm run build:web               # Build production web bundles.
bash scripts/check.sh           # Run all Kit CI checks.
```

With `npm run dev:app` running, save a file in `packages/web-ui/` to
rebuild and activate the selected stock shell. The window reloads automatically
and Host stays up. Unsaved page state can reset. Use `npm run dev` for React
Fast Refresh with sample data.

Core edits trigger Cargo and a Host restart. Other Kit edits rebuild affected
packages and restart Host when the artifacts change so saved compositions can
refresh under their normal locks. The window tries to reconnect. If a build
fails, fix it and save again. Press Ctrl+C to stop the watcher and Host.
For manual installation with the commands above, start with `--no-watch`.

See [packages/README.md](packages/README.md) for package metadata and release
tags (`pkg-<slug>-v<version>`), and [extension libraries](docs/extension-development.md)
for external development.

The existing lower-level `scripts/rintawa-local run` launcher is also supported,
with its historical home default. It can be linked as an explicit local
development command. The regular release CLI never builds local sources.
