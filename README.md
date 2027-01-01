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
| <img src="packages/web-ui/logo.png" width="32" height="32" align="middle" alt=""> [web-ui](packages/web-ui) | Trusted web shell and Orbit Home |
| [world-ui](packages/world-ui) | Optional World navigation and panel layout, included in Text Roleplay |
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
Orbit Web UI shell and World-scoped Chat, Character, execution runner/policy and AI packages.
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

CSS snippets style the web shell and bundled Home renderer. Each World
owns its navigation and layout in a separate document. Text Roleplay
inherits the shared theme and palette through [World appearance](docs/extension-development.md#world-surfaces).
A custom World can render its own entry directly or choose another renderer.

For an existing Text Roleplay World created without World UI, install
**World UI** in that World's package scope to get the tab bar and drawers.
If several renderers are installed, select the preferred provider of
`rintawa.ui.world.renderer@1`. Updating Web UI keeps each World's
installed extensions unchanged.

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
It installs Web UI, Settings and Packages. After setup, drag the star down
to **+** in Worlds, or select **Create a world**. Choose Text Roleplay to
download the template from Hub, or import a local RTW file. Drag the star
onto a world to open it.

When a template uses shared settings, any use of an extension build from
General appears in the permission list. One checkbox approves the whole list.
If the form warns about missing shared settings, check the builds in
**Manage → Packages** before starting.

CI builds changed RTWs, checks the Core interface, starts an isolated Home
and signs a separate index for each platform. Desktop Web UI includes a
platform-specific browser launcher. Android ARM64 and x86-64 share a portable
kit. The APK supplies their WebView and browser launchers.
The installers apply the initial grants only to a fresh Home.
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

### Test a local extension in the installed app

Studio is optional. Install Studio in **General** with Packages, review its
runtime permissions and use a Core, Web UI and [rtw-cli](https://github.com/martrtr/rtw-cli)
that support project tools. Bind the trusted executable once in the same Home.
Use an absolute path to your own copy, outside the projects being tested.

```sh
rintawa native grant rintawa.rtwkit.studio backend rtw.project --program /absolute/path/to/rtw --timeout-seconds 600
```

This gives that exact Studio build the ability to run local build commands and
use your GitHub CLI. Only connect repositories whose code and contributors you
trust. When updating Studio, keep the listed `rtw.project` action during review.
If **Rebuild** is disabled, run `rintawa native list`. If the binding is missing
or marked `"current":false`, verify the installed Studio build and repeat the
grant command only if you trust it. To revoke it,
run `rintawa native revoke rintawa.rtwkit.studio backend rtw.project`.

1. In **Studio → Add project**, enter a full folder path, find the package,
   select General and any number of stopped Worlds, then confirm trust.
   Leave all unchecked to import into the library only. A ready extension
   directory with `rtw.toml` needs no build command. Keep only package files
   there. Studio builds the working tree, including untracked files, excluding
   dotfiles. Projects with `rtwkit.toml` run their declared build command and
   require their usual toolchain.
2. Use **Apply build** for a first installation. Rebuilds also discover
   previous builds of the same project in General and stopped Worlds, even
   without an explicit link. Slots and disabled state are preserved. Studio
   skips unrelated builds and leaves missing installations alone. Use
   **Review builds** to resume a cancelled review or approve background
   builds. Manual **Rebuild** opens the review for that project automatically
   when a World must stop or the change needs a restart or permission approval.
3. Press **Rebuild** after edits or enable **Rebuild after saving files**.
   Startup builds are enabled by default. Closing the panel leaves automation
   running. Disconnecting the folder leaves both your files and the installed
   version in place. Stop a running World before switching its build. Some
   Host changes also need a restart, as indicated by the shell.
4. **Rebuild all and restart** builds the connected projects once. Review
   the changed instances in General and each World together. Uninstalled
   packages stay in the library, disabled instances stay disabled, and no
   Follow links are created. Failed builds are listed as skipped. Select
   **Allow requested access** to approve all listed requests, including
   keeping Studio’s build command, or use **Review access details** to
   choose individually. Save open work before confirming. The shell stops Worlds,
   updates each World before General and requests a launcher restart. If
   started without a launcher, restart manually. The Host must support
   `updateRequirements` on reviewed General selections. Existing Worlds
   pinned to the replaced build follow its exact replacement. The component
   identity, kind and target must match. Changes are saved in groups.
   If a later group fails, earlier groups can already be installed.
5. In **Hub**, open a file-based item or create one in a local fork. Edit
   listing metadata and save the checked RTW. Version comes from the extension
   manifest. Commit changes on a topic branch. **Publish** asks before pushing
   the branch and opening a public pull request with GitHub CLI.

The selected provider of `rintawa.development@1` may request the shell's
`ui.review-update` dialog from its visible Host view, just like the selected
package manager. Both can send a single `{scopeId, items}` or a grouped
`{groups: [{scopeId, items}], restart?: boolean, skipped?: string[]}` request.
Grouped entries must replace existing exact instances. The shell owns consent,
world shutdown and restart. This role grants no native binding.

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
