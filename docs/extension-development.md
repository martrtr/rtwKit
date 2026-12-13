# Extension libraries

Rust guests can use the same libraries as rtwKit packages. The guest SDK is generated from the engine WIT and has no domain dependencies. The contract libraries build on it independently of any provider implementation. Dependencies are build-time only; the installed RTW contains its compiled component and manifest.

| Library | API |
| --- | --- |
| [`rintawa-guest-sdk`](../crates/guest-sdk) | Engine imports, transport handle retirement, domain guest bindings and export macro |
| [`rintawa-execution-contracts`](../crates/execution-contracts) | Execution, policy and provider envelopes; directed calls, admission and context services |
| [`rintawa-inference-contracts`](../crates/inference-contracts) | Text inference requests, results and cooperative client |
| [`rintawa-domain-operations`](../crates/domain-operations) | Activation-owned operations, selected-owner reads and reply delivery |
| [`rintawa-discovery-contracts`](../crates/discovery-contracts) | Discovery contributor envelopes |

Build for `wasm32-unknown-unknown` with the [supported Rust toolchain](../rust-toolchain.toml). Use the same rtwKit Git revision for all Rust dependencies. For example, in a standalone `Cargo.toml`:

```toml
[dependencies]
rintawa-guest-sdk = { git = "https://github.com/martrtr/rtwKit.git", rev = "<commit>" }
rintawa-inference-contracts = { git = "https://github.com/martrtr/rtwKit.git", rev = "<commit>" }
serde_json = "1"
```

A domain component implements the `Guest` traits in `rintawa_guest_sdk::domain::exports` and exports its component with:

```rust
rintawa_guest_sdk::domain::export!(Component with_types_in rintawa_guest_sdk::domain);
```

For custom authoring worlds or other languages, use the [engine WIT](../wit/engine.wit). Rust custom bindings can reuse SDK imports through wit-bindgen's `with` mapping, as in the [web runtime](../packages/web-runtime/src/wasm.rs).

## Calling an inference provider

```rust
use rintawa_inference_contracts::{
    execution::GenerationClass,
    guest_operation::Inference,
};
use serde_json::json;

let operation = Inference::with_limit(
    json!([{"role": "user", "content": "Describe the weather."}]),
    4096, Some(128), None, GenerationClass::Interactive,
)?;
```

Retain the operation in component state and call `poll(cancelled)` from a cooperative task until it returns a terminal result. `with_limit` uses the selected `rintawa.inference.text@2` implementation; `with_provider` accepts a specific live principal resolved for that contract. The provider must grant the caller's instance and component the corresponding `generate` or `generate-background` operation. Cancellation is reconciled by continued polling; an abandoned observer does not undo provider work.

Other providers can implement the same wire contract. [`guest_call::Exchange`](../crates/execution-contracts/src/guest_call.rs) is the lower-level client for arbitrary execution-call operations, including describe, invoke, status, cancel and release.

## Web extensions

The browser SDK and domain/UI libraries are ordinary TypeScript packages: `@rintawa/bridge`, `@rintawa/domain`, `@rintawa/ui`. They can be packed from a chosen revision and installed in a separate Vite or TypeScript project:

```sh
npm pack --workspace @rintawa/bridge --workspace @rintawa/domain --workspace @rintawa/ui
```

Install the resulting tarballs together; `@rintawa/ui` also needs its declared React and React DOM peer dependencies. A JavaScript-only panel can import `@rintawa/bridge/browser` or bundle the generated `dist/index.js`. Contribution, action and draft helpers have public `@rintawa/ui/contributions`, `/actions` and `/drafts` entry points.

The libraries are distributed by Git revision and npm tarball until registry releases are published. The [examples](../examples) demonstrate independent service owners.

### Notifications in web panels

Wrap the panel root in `NotificationProvider` from `@rintawa/ui`. Pass `translate={translate}` when the panel defines its own message catalog. Use `<Notice level="error" message={error} />` for the transient result of an operation and pass an empty message to clear the trigger between operations. Levels are `info`, `success`, `warning` and `error`. Notices appear at the upper right, include a dismiss button and expire automatically. They render on top of the panel’s dialogs.

Keep field validation, loading states and recovery instructions next to the relevant controls using the existing `Status` component. Use `formatError(error)` when composing a message around an error. It translates known errors and shows an unfamiliar error code with a localized explanation. Use the original error code for recovery logic.

### Language in web panels

Home follows the browser’s preferred languages until a language is selected in **Settings → Appearance**. Worlds inherit that selection and can override it in their own Appearance settings. Explicit choices are stored in the current browser profile for the shell origin. A native host can supply its preferred language list with `setSystemLocaleSource(() => languages)` from `@rintawa/bridge` before mounting the shell. Set the source again when the native language changes. The shell sends the effective language to each connected panel and its nested views. Changing the language updates mounted panels in place.

The selected global `rintawa.ui.appearance@1` panel can send `ui.theme.set` with `{theme: {mode, palette?, design?}}`. Provide a light or dark mode and optional overrides for the built-in color and design tokens. Invalid values are rejected. The shell saves the theme in the browser profile and applies it to connected panels.

Set `pinned = true` in a world UI component’s web bundle descriptor to pin its
workspace tab when it opens. The shell keeps the tab available when the user
switches panels and omits the user-facing close action. The component can
still close its own view. A template entry can hand off to another workspace
view when its setup finishes. Pinning does not open a view or change whether
it appears in the launcher.

Set `world-only = true` when a bundle should mount only in World scopes. A
package can then supply a Host component for shared preferences without adding
the World view to the Host interface.

In React, subscribe with `useLocale()` and pass the result to `Intl.NumberFormat`, `Intl.DateTimeFormat` or your own translator. A catalog belongs to the extension that defines its messages. Use named placeholders for user text and leave stored content in its original language.

```tsx
import { createTranslator, useLocale } from '@rintawa/ui/i18n';

const translate = createTranslator({
  en: { '{count} items': { one: '{count} item', other: '{count} items' } },
  ru: { '{count} items': { one: '{count} предмет', few: '{count} предмета',
    many: '{count} предметов', other: '{count} предмета' } },
});

function Total({ count }: { count: number }) {
  const locale = useLocale();
  return <span>{translate('{count} items', { count }, locale)}</span>;
}
```

Lookup tries the effective language, its base language and English, with the shared UI catalog as a fallback. A contributed view can include an optional `translations` object mapping language tags to translated menu labels. The host chooses the exact tag, then its base language, then the descriptor’s own `label` or `title`. This works for Settings sections, Character detail views, composer shortcuts and image actions. A `count` selects a plural form through `Intl.PluralRules`. Numeric placeholders use locale-specific formatting. Plain JavaScript panels can read `getLocale()` after connecting and register a listener with `subscribeLocale(listener)` from `@rintawa/bridge`. Call the returned unsubscribe function on disposal.

### Image viewer

`AssetImage` opens the shell image viewer by default; use `viewable={false}` for navigation icons. For custom image rendering, `previewImageProps(client, { blob, reference, url, name })` supplies the click and keyboard handlers. Only `blob` is required (PNG, JPEG, WebP, GIF or AVIF, up to 64 MiB for previews). Reuse the already loaded immutable bytes; `url` is an optional original HTTP(S) link, not a fetch instruction.

To contribute an image action, add a contribution to the UI component's web bundle manifest:

```toml
[[contributions]]
point = "rintawa/ui/image-actions/v1"
payload = '{"id":"set-background","label":"Set as background","order":100,"scope":"world"}'
```

The scope is optional (`global`, `world` or `all`). Only the exact live UI component attested by the query reply is eligible. Contributions are discovered for asset-backed images when the context menu opens. Selecting an action opens that component with initial state `{digest, size, mediaType, action}` (all strings), where `action` is its declared ID. This is an untrusted contextual asset reference, not an asset grant: the recipient must validate it and use its own authorized operations. No external URL or image bytes are sent to contributors during discovery or invocation.
