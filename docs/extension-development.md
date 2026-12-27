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

### Per-component inference choices

Use the controlled `InferencePicker` from `@rintawa/ui` with `client`, `value` and `onChange`. Store the returned `{connectionId, model}` in the consumer’s settings. A null choice follows the provider default. Pass the choice to `Inference::with_model_choice` on a newly prepared request or set `modelChoice` in the generation input. A deleted connection fails explicitly. Only the caller’s requests use the override.

The picker and `inferenceOptions(client)` resolve the selected `rintawa.inference.text@2` owner. Its `model-options` method at `rintawa/ai-provider/v1` returns `{connections: [{connectionId, label, model}]}` for shared connections. With `connectionId` it returns `{models}` from that instance’s validated discovery cache. Add `refresh: true` to start discovery for that saved connection. Poll `status` and send `release` on the returned operation. The picker shows cached models immediately, refreshes once when a connection is selected and supports manual refresh and model IDs. In a World, grant the calling UI `model-options` on the provider. Discovery uses the AI Provider’s existing network and credential grants. Callers receive model metadata and cannot submit draft credentials or change the destination.

## Translating text

Resolve the selected `rintawa.translation` v1 provider and pin requests to that activation at `rintawa/translation/v1`. The owner admits callers through `rintawa.translation.admission@1` for `begin-translate`. The stock World grants this to the Narrator and World Atlas UIs. The Translator backend needs `generate` only for AI requests.

Call `describe` for `{revision, primary, model, connections: [{id, label, endpoint}]}`. Each connection is a saved service. A `primary` of `"ai"` selects AI Provider by default. Display the destination before sending text. Use the returned ID, origin and revision for every batch. A changed catalog invalidates that selection. An inaccessible catalog fails the request. Never silently choose another service.

```json
{"method":"begin-translate","batch":{"source":"auto","target":"ru","engine":"connection","connection":"local","revision":"initial","endpoint":"http://127.0.0.1:5000","texts":["Hello","Goodbye"]}}
```

For the selected inference provider, specify `"engine":"ai"` with the same revision and omit connection and endpoint. Source and target are lowercase two- or three-letter language codes. Only the source can use `auto`. Send 1–12 nonempty strings, at most 12 KiB combined. For AI, keep batches short enough for the model’s output limit. The stock client targets 1,200 characters. Poll `status` with the returned `operation` until `committed` with ordered `texts` (24 KiB maximum) or `failed` with a reason. Always send `release` from the original caller. Releasing pending work requests cancellation. No automatic provider switching occurs. Consumers own segmentation, markup protection and applying the results.

## Web extensions

The browser SDK and domain/UI libraries are ordinary TypeScript packages: `@rintawa/bridge`, `@rintawa/domain`, `@rintawa/ui`. They can be packed from a chosen revision and installed in a separate Vite or TypeScript project:

```sh
npm pack --workspace @rintawa/bridge --workspace @rintawa/domain --workspace @rintawa/ui
```

Install the resulting tarballs together; `@rintawa/ui` also needs its declared React and React DOM peer dependencies. A JavaScript-only panel can import `@rintawa/bridge/browser` or bundle the generated `dist/index.js`. Contribution, action and draft helpers have public `@rintawa/ui/contributions`, `/actions` and `/drafts` entry points.

The libraries are distributed by Git revision and npm tarball until registry releases are published. The [examples](../examples) demonstrate independent service owners.

### File drops in web panels

Call `const {dragging, dropProps} = useFileDrop(onFiles, disabled)` from `@rintawa/ui`.
Spread `{...dropProps}` on the target and highlight it while `dragging`.
Share one `onFiles(files: File[])` validator with the keyboard-accessible picker.

### Notifications in web panels

Wrap the panel root in `NotificationProvider` from `@rintawa/ui`. Pass `translate={translate}` when the panel defines its own message catalog. Use `<Notice level="error" message={error} />` for the transient result of an operation and pass an empty message to clear the trigger between operations. Levels are `info`, `success`, `warning` and `error`. Notices appear at the upper right, include a dismiss button and expire automatically. They render on top of the panel’s dialogs.

Keep field validation, loading states and recovery instructions next to the relevant controls using the existing `Status` component. Use `formatError(error)` when composing a message around an error. It translates known errors and shows an unfamiliar error code with a localized explanation. Use the original error code for recovery logic.

### Language in web panels

Home follows the browser’s preferred languages until a language is selected in **Settings → Appearance**. Worlds inherit that selection and can override it in their own Appearance settings. Explicit choices are stored in the current browser profile for the shell origin. A native host can supply its preferred language list with `setSystemLocaleSource(() => languages)` from `@rintawa/bridge` before mounting the shell. Set the source again when the native language changes. The shell sends the effective language to each connected panel and its nested views. Changing the language updates mounted panels in place.

The selected global `rintawa.ui.appearance@1` panel can send `ui.theme.set` with `{theme: {mode, palette?, design?}}`. Provide a light or dark mode and optional overrides for the built-in color and design tokens. Invalid values are rejected. The shell saves the theme in the browser profile and applies it to connected panels.

An optional `material` alongside `theme` supplies `{seed, style, system?}`. A seed is an RGB hex color. Style is Auto, Tonal, Vibrant, Expressive, Neutral or Mono. Choosing a source preserves mode and style. Choosing a style preserves the source. When `system` is true the shell uses an available desktop or Android palette, falling back to the seed. `ui.theme.list` includes `systemPalette` for previews. It contains zero, one or five RGB colors (primary, secondary, tertiary, neutral, neutral variant). Auto style uses all available families. Other styles generate from the primary color. New profiles follow the system by default. On Linux the native browser and manual palette entries publish a temporary RGB hint to the loopback listener. The authenticated shell reads it through `ui.desktop.colors`, including in manually opened tabs. Hints expire after 60 seconds. Headless mode and direct CLI runs have no native publisher. A manual palette remains fixed.

Use `Slider` from `@rintawa/ui` for numeric controls and `<input type="checkbox" className="manage-switch" role="switch">` for toggles. Import `@rintawa/ui/style.css` in the view. Keep labels, units, bounds, state and domain-specific visuals in the extension. Let the shared controls render the active theme.

```tsx
<Slider label="Volume" min={0} max={100} value={volume} unit="%" disabled={busy} onChange={setVolume}/>
```

A theme can change the controls in all connected panels, including nested editors. This example replaces the default vertical slider handle with a translucent round knob.

```json
{"mode":"light","design":{"slider-height":"6px","slider-gap":"0px","slider-thumb-width":"26px","slider-pressed-width":"26px","slider-thumb-height":"26px","slider-thumb":"#ffffffcc","handle-shadow":"0 2px 8px #0003","control-filter":"blur(10px)","control-duration":"160ms","switch-width":"48px","switch-height":"28px","font-family":"system-ui, sans-serif"}}
```

Other optional design tokens include `slider-fill`, `slider-track`, `slider-radius`, `slider-inner-radius`, `slider-stop-size`, `handle-radius`, `switch-track`, `switch-fill`, `switch-thumb`, `switch-thumb-on`, `switch-radius`, `check-size`, `check-radius`, `check-fill`, `font-mono`, `scrollbar-width`, `rail-scrollbar-width` and `scrollbar-color`. Specify dimensions in px, em or rem. Scrollbar tokens use the corresponding browser CSS properties.

### Orbit and contributed views

Worlds open a single foreground view. A World template can specify an entry
component of kind `ui`. Once connected, it can hand off with `client.openView`.
Other launchable views in the same World appear in the section selector.
Opening World settings through its title leaves the foreground view mounted.
Use a dialog for temporary work. Treat view state as disposable and save drafts
before handing off. Orbit does not load or write tab layouts.

Web bundles can publish a view with a static declaration like this one.

```toml
[[contributions]]
point = "rintawa/ui/settings/sections/v1"
payload = '{"icon":"terminal","summary":{"label":"Build local extensions"},"id":"studio","title":"Studio","translations":{"ru":"Студия"},"scope":"global","order":40}'
```

The shell resolves the responding instance, component and activation in its
live catalog. The same descriptor format works for these contribution points.

| Point | Placement |
| --- | --- |
| `rintawa/ui/navigation/v1` | Global or World navigation |
| `rintawa/chat/scenes/v1` | Scene control with a mounted World view and optional `conversationId` in initial state |
| `rintawa/ui/setup/steps/v1` | Optional first-run step between profile and local World import |
| `rintawa/ui/settings/sections/v1` | Searchable settings section in its scope |
| `rintawa/ui/system/sections/v1` | Additional editor under System, opened in a dialog with `presentedAs: "system"` |
| `rintawa/ui/themes/v1` | Selectable global home renderer with optional `theme` tokens |

Settings sections can publish optional `keywords` such as `["OpenAI","API key","Ключ API"]`.
Both Manage and global search match words in the title, summary, palette
names and keywords. Use at most 128 nonempty strings of up to 128 UTF-8
bytes each. Include localized terms in the same list. This metadata is
public and must never contain credentials or user settings. A match opens
the contributing section.

Settings sections may set `"profileLink":true` to offer a shortcut on the local profile page. The shortcut opens the same contributed section in Manage and does not grant access to profile data. System editors can supply an icon and localized summary.

Global navigation entries can specify an `icon` and opt into the creation
chooser with `"worldSource":true`. Only a launchable global view can supply
a source. Both creation flows mount it with the initial state
`{presentedAs:"source",content:"rintawa.world-template@1"}`. A source
runs without a visible viewport. Start the catalog read directly.

Use `client.request("ui.slot.notify",{state})` to send a snapshot, one
message at a time. Send `{event:"begin"}`, then one
`{event:"item",digest,name,description}` per compatible artifact, then
`{event:"end"}` with an optional nonempty `error` on failure. Digests
are lowercase SHA-256 strings prefixed with `sha256:`. Each message uses
the existing ViewState limits including 256 UTF-8 bytes per value.
Listen with `client.onParentMessage(handler)` for
`{action:"download",digest}` and unsubscribe on unmount. Verify that the
digest belongs to the requested content in the authenticated catalog.
Report `{event:"installed",digest}` or `{event:"failed",digest}`.
Web UI checks the local library again and keeps permission review separate.

The shared `Dialog` reports modal state to the shell automatically. Custom
panels can call `client.request("ui.presentation",{modal:true})` when their
first modal opens and send `{modal:false}` after the last one closes.
This signal alone requests dimming. The shared Dialog also sets
`viewport: true` while open. Web UI can temporarily present one visible
panel across the application window. The bridge keeps the underlying
content in its original area. Only the shell controls geometry and
system confirmations take priority. Closing the last dialog or removing
the panel releases the presentation. No new permissions are granted.

Android Back first goes to the foreground dialog or visible panel. A panel can consume the cancelable `rtw-back` window event with `preventDefault()` or mark its visible local back button with `data-rtw-back`. Otherwise the bridge dismisses a popover or requests normal dialog cancellation, then falls back to the enclosing surface. At the root the launcher handles Back. The WebView opens the photo picker for image-only file inputs and the document picker for mixed or general files.

Launchable World views can publish one static navigation contribution of
up to 1024 bytes. Web Runtime binds it to that view in the live catalog.
For example, a tool can open beside a running stage.

```toml
[[contributions]]
point = "rintawa/ui/navigation/v1"
payload = '{"id":"journal","scope":"world","title":"Journal","icon":"notes","presentation":"drawer","order":30}'
```

Use `stage` for a full-viewport surface with the shell controls overlaid,
`drawer` for a side panel or `dialog` for a centered window. Auxiliary views
preserve the foreground view even when it has no stage declaration. On wide screens the first drawer
opens on the right, the second on the left and a third in a modal. A narrow
screen shows one drawer. Below 960 CSS pixels the drawer takes the workspace
and the primary tab returns to the foreground view. Use `padding-inline: var(--rtw-stage-left, 0px)
var(--rtw-stage-right, 0px)` on foreground content to keep the stage
background edge to edge.

The mounted stage can coordinate its own menus with contributed drawers
using `client.stagePanel(id, action)`. Use a local ID of 1–256 characters
and `toggle` (default), `close` or `expand` (toggle workspace expansion).
Expansion keeps the World navigation visible and temporarily hides the
other drawers. The primary tab restores the docked layout on desktop.
`client.onStagePanels(listener)` returns an unsubscribe function and
immediately reports the stage's local menus as `{id, side, expanded, hidden}`
entries. Render the assigned `right`, `left` or `popup` placement. Keep
hidden editors mounted until removed from the list. The shared
`StageDrawer` component handles these placements. Menu state ends when
the stage unmounts.

The visible stage can request `ui.stage-color` with `{seed:"#RRGGBB"}` for a temporary Material source or `{seed:null}` to clear it. Send only the derived color. Detachment clears the override. It never edits saved preferences, changes the selected style or overrides a custom renderer palette.

Without a stage the shell
can present each view full screen. Labels come from the view title.
The optional settings section icon and the World navigation icon accept
`grid`, `settings`, `bolt`, `world`, `diamond`, `notes`, `download`, `book`,
`branch`, `chat`, `user`, `pin`, `heart`, `smile` and `lock`.

Manage and global navigation also accept `package`, `database`, `bot`, `palette`, `circleUserRound`,
`terminal`, `usersRound`, `feather` and `slidersHorizontal`. Use `featured: true`
for a prominent shortcut and `summary: {label, translations?}` for its subtitle.
Manage renders these in the overview document. Only opening an editor mounts
its isolated view. Removing a contribution removes both entry points.

Setup views receive `client.initialState.presentedAs === "setup"`. Keep optional
permission prompts behind explicit actions so users can skip the step. The
shell dismisses pending permission reviews when their requesting view closes.

The selected global Appearance section may provide up to eight `presets`.
Each has a localized label and a `#RRGGBB` accent seed in `accent`. Mode and
other color overrides are unnecessary. The visible global settings
renderer can request `ui.theme.preset` with the section ID, activation, index
and JSON preview of the parsed preset. The shell checks the live provider
and exact preview again before saving. Only the preset accent is selected. Index -1 with preview `system` selects the platform palette for the same live section. Custom renderers retain their own theme.

A renderer is an isolated web bundle with its own HTML, CSS and JavaScript.
For example, it can draw a WebGL scene. Its descriptor may include
`"theme":{"mode":"dark","palette":{"accent":"#bda5ff"}}`. Only the selected
global Appearance provider can call `ui.theme.list` and `ui.theme.select`
with an opaque `id` from that list. An empty ID selects Orbit. A missing provider
falls back to the selected home renderer. Load the shell with `?safe-theme`
before the authentication fragment to bypass the saved renderer for that load.

The selected renderer can request `ui.open-world`, `ui.configure-world` or
`ui.review-delete-world` with `{worldId}`, and `ui.create-world` to open the chooser.
World listing and asset reads require their usual runtime permissions.
The shell retains control of navigation, confirmation dialogs and grants.

### Local profile

Declare the optional Web UI permission on each bundle that needs it.

```toml
[[contributions]]
point = "rintawa/ui/permissions/v1"
payload = '{"permissions":["profile-read"]}'
```

Web UI offers access during installation and World creation. The profile
menu also allows review and revocation. A grant belongs to the browser origin,
scope, instance, component and exact archive digest. A different build must
obtain its own grant. The bridge verifies the calling activation on each read.
`await client.localProfile()` returns `{name, avatar}` with a PNG File or a null
avatar, or null if the profile is empty. Missing consent rejects the call with
`permission-denied`. Keep manual entry available. Revoking a grant blocks
further reads. Previously copied draft data remains in the receiving extension.

Package Manager publishes the Storage section. It reviews older unused RTW
archives grouped by package and origin. Cleanup rechecks selections before
asking the Host to remove each confirmed digest. World files and media are
outside this operation.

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

## Contributing objects to story setup

Implement the multiple-provider contract `rintawa.discovery.contributor@1` at
`rintawa/discovery-contributor/v1` using [discovery-contracts](../crates/discovery-contracts/src/lib.rs).
Opt in by including `setup` in the response to `describe`. For example, an
inventory contributor can include this fragment alongside its normal descriptor.

```json
{
  "kind": "example.inventory.item",
  "label": "Item",
  "editorLabel": "Inventory",
  "guidance": "Named items acquired during play.",
  "attachToScene": false,
  "setup": {
    "guidance": "Unique named possessions explicitly described in the story.",
    "fields": { "material": "Stated material", "weight": "Weight with unit" }
  }
}
```

Each kind must be unique. Up to eight optional text fields can be declared.
Keys use ASCII letters, digits and underscores (48 bytes maximum). Each field
has a short instruction (160 bytes) and accepts values up to 512 bytes.
Narrator passes only declared values in `fields` alongside `itemId`, `name`
and `description` in `begin-ensure-discovered`. An empty map may be omitted.
Validate all values and convert them into the owner's native types. Grant the
Narrator backend this operation in the World composition. A repeated request
for the same ID and data must succeed, and conflicting data must be rejected.
Support `status`, `release` and `get-discovered` for verification. The model
cannot choose IDs, owners or methods. Only selected objects with
`attachToScene` may join the opening scene.

### Adding fields to another extension's objects

Provide the multiple-provider contract `rintawa.discovery.enricher@1` on
`rintawa/discovery-enricher/v1`. Its `describe` response is an
`Enricher` from discovery-contracts. Each provider declares one unique
namespace and the exact discovery kind it extends.

```json
{
  "id": "example.inventory.durability",
  "target": "example.inventory.item",
  "label": "Durability",
  "setup": {
    "guidance": "Use only explicitly described wear.",
    "fields": { "condition": "Visible condition" }
  }
}
```

The same inference request asks for these fields under
`item.enrichments["example.inventory.durability"]`. Only known, nonempty
fields for a matching kind are retained. The draft pins the provider instance
and component. Narrator verifies these bindings before freezing, creates and
checks the selected objects, then sends each provider its own
`begin-ensure-enrichment {itemId, fields}` by exact peer. Empty groups are
skipped. A missing provider for saved fields blocks finalization.

Grant this operation to Narrator's backend in the composition. Validate
the target and fields, use owner-native storage, and return an operation
supporting `status` and `release`. A successful status must report
`{"status":"committed","itemIds":["<target UUID>"]}`. Resume reuses the
target UUID. Identical writes must succeed and conflicting writes must fail.
See [Psychology](../packages/memory/src/setup.rs) for an implementation.
