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

## Declaring package dependencies

To make your extension discoverable in Hub, include an optional `contracts.json`
at the RTW root. For example, a story tool that needs a character provider
could ship this declaration.

```json
{"provides":["example.story@1"],"requires":["rintawa.character@2"]}
```

List contracts that the build actually offers in `provides`. Reserve
`requires` for dependencies the extension needs in the same scope. Leave
optional integrations out. Packages can suggest any provider of the exact
identifier and major version. The declaration grants no permissions.
Keep runtime registration, discovery and compatibility checks in place.

Use a UTF-8 JSON object of at most 8192 bytes. Both arrays are optional.
Across them, list at most 64 distinct IDs, each once. Names are case-sensitive
and contain 1–128 ASCII letters, digits, dots, underscores or hyphens. Append
`@` and a decimal major version from 1 to 4294967295 without leading zeros.
An empty object declares no contracts. An absent file leaves them unknown.
Run `rtw hub check` on the listing before submission.

Describe the purpose, request and response formats, failure cases and required
permissions in your extension's documentation. Test a second implementation
against the same consumers before treating it as interchangeable.

## Evolving a contract

Keep a point and its major version when adding **optional, inert metadata**.
Consumers project the fields they understand from view and action descriptions,
discovery records, execution descriptors, progress and reports. A new display
hint can be ignored. Existing types, scope, participant roles, limits and
required fields still apply. Use the SDK decoders on the original bytes so
duplicate keys and size limits are checked before projection. Identity comes
from the live catalog or the transport. Never merge a payload into a routing
target or grant.

A publisher targeting an older strict reader must keep the original base
payload intact. Publish the optional capability on a separate versioned point
and join it using the same active component and local ID. New readers cannot
change how an installed older reader parses data.

A field that changes who receives data, what gets written, how an effect is
authorized or when it can be retried requires explicit agreement. Keep command
envelopes, policy decisions, permission requests and proposals strict. Use a
new operation or schema major for changed semantics. Resolve the exact version
and disable an incompatible action. Never try another provider after admission.

### Binding an execution operation

Decode a provider's `describe` response with
`rintawa_execution_contracts::decode::<Descriptor>`. Build `descriptor.index()?`
once per description. The index rejects ambiguous operation names. For example,
a soil sensor can advertise this read independently of the stock services.

```rust
use rintawa_execution_contracts::{Effect, Signature};

let compatible = index.resolve(Signature {
    operation: "sample",
    input_schema: "garden.soil@2",
    output_schema: "garden.summary@1",
    effect: Effect::Read,
});
```

The match describes compatibility only. Check the owner's admission policy and
keep the exact instance, component and activation for subsequent calls.
The Execution runner reuses positive matches within the same run and target.

### Property reads and files

Use `world_registration::set_property_visibility` during registration for
owner-only fields. Properties default to public. Keep real account information
separate from shareable game state. A nickname copied into a public character
record follows that record's visibility. Keep credentials in the secret store.

For another scope, use `published_properties::sources` and pass an approved
source ID to `read` or `find_properties`. Updates still go through the owner.
For file access use `files::roots` and paths relative to a granted root.
Handle cancellation and revoked access. Finish or abort each staged write.
Discovering a UI offer grants none of these permissions.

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

Use `GenerationClass::signature()` for the exact operation, input, output
and effect. In a provider, decode the invocation input as
`rintawa_inference_contracts::execution::GenerationInput` and call
`validate()` before consuming resources. An inline prompt and a resource
reference are mutually exclusive. Check the resolved messages as well.
A missing `presetRevision` leaves the choice open. An explicit null pins the
absence of a preset. The [independent provider](../scripts/fixtures/external-inference/src/alternate.rs)
demonstrates immediate and deferred results using the public SDK.

### Checking a provider in a running World

The [multiple-provider smoke test](../scripts/multiple-ai-instances-smoke.mjs)
starts a disposable World with two copies of AI Provider and an independent
implementation of `rintawa.inference.text@2`. It reads each enabled instance's
exact RTW and resolves every declared offer against that instance's live
components. It also checks that this World has a selected provider for every
declared requirement. This checks availability in the World. It cannot tell
whether a particular consumer registered or called the provider. Missing
declarations remain unknown.

On Linux, with a matching Core checkout at `../rintawa`, Chromium, the
`sqlite3` CLI and the repository build dependencies installed, run from the
rtwKit root. The SDK packages come from the current Git commit.

```sh
npm run build:kit
export RINTAWA_BINARY="$PWD/../rintawa/target/app-dev/rintawa"
export RTWKIT_SMOKE_ARTIFACTS="$PWD/target/local-kit"
trial=$(mktemp -d "$RTWKIT_SMOKE_ARTIFACTS/trial-XXXXXX")
python3 scripts/build-external-sdk-fixture.py "file://$PWD" "$(git rev-parse HEAD)" "$trial/External.rtw"
python3 scripts/build-multiple-ai-fixture.py "$RTWKIT_SMOKE_ARTIFACTS/TextRoleplay.rtw" \
  "$trial/MultipleAi.rtw" --external-probe "$trial/External.rtw"
RTWKIT_TEMPLATE_FILE="$(basename "$trial")/MultipleAi.rtw" RTWKIT_EXTERNAL_INFERENCE=1 \
  node scripts/multiple-ai-instances-smoke.mjs
```

Registration alone says nothing about response formats or authorization.
The test separately exercises interactive generation through the SDK,
including immediate and deferred replies and rejection of an operation
token that changes mid-stream. It uses a local HTTP fixture. A passing run
does not certify other operations, builds or World configurations.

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

### Independent domain operations

For multiple contributors, `describePeers(client, point, project, signal)`
from `@rintawa/domain` sends only `{"method":"describe"}`. The projection
receives the decoded description, the attested provider and its activation key.
Return an array of validated entries. A malformed or duplicate source is
excluded without hiding other providers. Send actual inputs to the chosen
provider with `client.queryPeer`. For JSON domain operations, use
`DomainClient.forPeer(client, point, provider)`. It snapshots the attested
instance, component and activation. If the protocol does not guarantee that
a bare rejection means zero effects, pass `'unknown'` as the fourth argument.
Explicit partial or uncertain outcomes never imply permission to retry.

For one selected owner, the contract major and endpoint version are independent.
`selectedDomain` returns null for a missing or ambiguous selection. The fourth
argument defaults to 1. Use `request` and `follow` for custom handles, progress
and terminal values without adopting the item allocation workflow.

```ts
import { selectedDomain } from '@rintawa/domain';

const garden = await selectedDomain(client, 'example.garden', 'example/garden/v3', 7);
if (!garden) throw Error('Choose a garden service');
const { operation } = await garden.request<{operation: string}>('forecast');
const moisture = await garden.follow<number>(operation, row => {
  if (row.status === 'sampling') return { done: false };
  if (row.status === 'ready' && typeof row.moisture === 'number')
    return { done: true, value: row.moisture };
  throw Error('Invalid forecast');
}, 30_000, signal);
```

`follow` polls `status` with the original handle, then requests `release` on
completion, error, timeout or abort. An echoed handle must match even in the
terminal result. Set the optional fifth argument to the polling interval in
milliseconds (default 150). The owner defines the effect of release.
Keep the client until cleanup has been dispatched. Re-resolve for new work
after an activation change. On a Rust guest, derive `caller` from the incoming
principal and use `Operations::pending_mut` for controls on pending work.
Reserve `work_mut` for the owner's internal task pump.

### File drops in web panels

Call `const {dragging, dropProps} = useFileDrop(onFiles, disabled)` from `@rintawa/ui`.
Spread `{...dropProps}` on the target and highlight it while `dragging`.
Share one `onFiles(files: File[])` validator with the keyboard-accessible picker.

### Notifications in web panels

Wrap the panel root in `NotificationProvider` from `@rintawa/ui`. Pass `translate={translate}` when the panel defines its own message catalog. Use `<Notice level="error" message={error} />` for the transient result of an operation and pass an empty message to clear the trigger between operations. Levels are `info`, `success`, `warning` and `error`. Notices appear at the upper right, include a dismiss button and expire automatically. They render on top of the panel’s dialogs.

Keep field validation, loading states and recovery instructions next to the relevant controls using the existing `Status` component. Use `formatError(error)` when composing a message around an error. It translates known errors and shows an unfamiliar error code with a localized explanation. Use the original error code for recovery logic.

### Language in web panels

Home follows the browser’s preferred languages until a language is selected in **Settings → Appearance**. Worlds inherit that selection and can override it in their own Appearance settings. Explicit choices are stored in the current browser profile for the shell origin. A native host can supply its preferred language list with `setSystemLocaleSource(() => languages)` from `@rintawa/bridge` before mounting the shell. Set the source again when the native language changes. The shell sends the effective language to each connected panel and its nested views. Changing the language updates mounted panels in place.

The selected global `rintawa.ui.appearance@1` panel can send `ui.theme.set` with `{theme: {mode, palette?, design?, parts?}}`. Provide a light or dark mode and optional overrides for the built-in color and design tokens. Invalid values are rejected. The shell saves the theme in the browser profile and applies it to Baseline panels and Worlds that opt in.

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

### World surfaces

For a standalone interface, set the template's `entry` to your World UI
component and omit the renderer. Your document fills the viewport. The
entry can be non-launchable. Without an explicit entry, a single launchable
view can serve as the surface. Ambiguous choices leave the recovery
controls available. Use `client.openView` for a same-World handoff and
`await client.returnHome()` on your own return button. Returning leaves the
World running. The trusted web host retains a left-edge escape button,
Android Back fallback and permission review even when a view disconnects.

For a composite interface, select one provider of
`rintawa.ui.world.renderer@1` in the World's preferred providers. Declare
it in the web bundle descriptor.

```toml
entry = "web/index.html"
title = "Workspace"
world-only = true
launchable = false

[[provides]]
id = "rintawa.ui.world.renderer"
version = 1
```

Only the selected renderer receives `client.workspace`. Subscribe with
`client.onWorkspace(({entry, title, cover}) => ...)` for the initial metadata
and updates. The entry identifies the primary content by instance and
component. Discover live views using `client.views()` and handle same-World
presentation requests using `client.onOpenView((view, request) => ...)`.
Presentation state is visible to the renderer. Keep secrets out of it.
Both subscriptions return cleanup functions. Save drafts before replacing
a view. The host checks the scope and current activation on each mount.

`client.mountView(view, element, state, onClosed, onMessage, placement)`
keeps each view in a separate sandbox. Pass an optional `placement.close`
handler for child close requests. For one background stage, supply
`placement.stage(id, action)` for its menu requests. Send that mount
`layout({left, right, panels}, foreground, inert)` to position the content
and assign local menus. The foreground lists up to 32 rounded rectangles
in renderer CSS pixels with numeric `x`, `y`, `width`, `height` and `radius`.
These regions receive renderer input above the stage. Use `null` and
`inert: true` while covering the stage with a modal. Close each mount
when its slot is retired. See [World UI](../packages/world-ui/src/main.tsx)
for the Text Roleplay implementation.

A World uses independent default tokens unless its root publishes one
`rintawa/ui/appearance/v1` offer. Text Roleplay opts in to the current
Baseline theme, including its palette and design tokens.

```toml
[[offers]]
point = "rintawa/ui/appearance/v1"
payload = '{"id":"workspace","inherit":true}'
```

Use `"inherit":false` for a custom theme. Optional `theme` fields accept
the same mode, palette, design and parts as `ui.theme.set`. A change of
mode starts with that mode's defaults. Ambiguous or invalid offers use
independent defaults. The host distributes the result only to the active
World. A scene color can temporarily affect the inherited palette.
Home and permission dialogs keep the system presentation.

### Orbit and contributed views

Text Roleplay selects World UI and keeps Narrator as the content entry.
The renderer places other launchable views in its section selector.
The title opens Manage through `ui.settings.scope`. The optional
`ui.world-controls` request opens host actions for the current World.

Put static declarations in a separate TOML file alongside the component
entry. Append `.offers.toml` to its full name. For example, the declarations
below belong in `web-bundle.toml.offers.toml` next to `web-bundle.toml`.
Include both files in the RTW. Keep `entry`, `title`, `launchable`,
`[[provides]]` and transport `[[contributions]]` in the original descriptor.
Use the sibling file for new packages. Inline offers require a runtime that
understands that field. A valid sibling catalog takes precedence over inline
offers. An invalid sibling catalog is ignored as a unit.

Six published v1 description points also support discovery over transport.
These are `rintawa/ui/navigation/v1`, `rintawa/ui/settings/sections/v1`,
`rintawa/ui/setup/steps/v1`, `rintawa/ui/system/sections/v1`,
`rintawa/chat/scenes/v1` and `rintawa/character/detail-views/v1`.
Their static contributions are public. The runtime indexes them unless
the catalog explicitly supplies that point. Other transport declarations,
including installation permissions, stay out of the index.

The stock web packager emits matching transport descriptions for single
items on those six points. A transport-only endpoint can discover one item
per component and point. Use a catalog-capable runtime and shell together
for multi-item points and custom offers.

```toml
[[offers]]
point = "rintawa/ui/settings/sections/v1"
payload = '{"icon":"terminal","summary":{"label":"Build local extensions"},"id":"studio","title":"Studio","translations":{"ru":"Студия"},"scope":"global","order":40}'
```

The runtime publishes offers in the active catalog. Panels see their scope
through `client.views()`. The shell sees all active scopes. Include only
public metadata. The runtime supplies identity and activation.

A bundle can declare 16 entries total across `offers` and `contributions`.
The serialized offers array is limited to 16 KiB. `contributions` registers
transport responders and remains the place for install-time permissions.
Catalog source files are limited to 64 KiB.

### Defining a point outside rtwKit

Agree on a versioned point and payload between the two authors. Use an
ASCII `id` of 1–64 visible characters, unique per component and point.
The receiver validates the remaining fields.

```toml
[[offers]]
point = "example/editor/tools/v1"
payload = '{"id":"outline","label":"Outline","format":"plain"}'
```

```ts
import { indexOffers, selectOffer } from '@rintawa/ui/offers';

const bind = indexOffers(await client.views(), client.worldId);
const {items, rejected} = bind('example/editor/tools/v1', data => {
  if (data.format !== 'plain') return null;
  if (typeof data.label !== 'string') throw new TypeError('Missing label');
  return data.label;
});
const tool = selectOffer(items, savedKey);
if (tool) {
  button.textContent = tool.value;
  button.onclick = () => client.openView(tool.view, {state:{action:tool.localId}});
}
```

Rebuild the index when refreshing the catalog and remove obsolete controls.
A null result skips an incompatible entry. A thrown decoder error rejects
only that entry. Duplicate IDs disable all conflicting entries. Results
are ordered by stable identity, including ties after a stable sort by order.
`selectOffer(items)` requires exactly one match. With a saved key it returns
only that match or null. Keys identify a preference and grant no authority.
Use current views for activation checks, owner commands for mutations and
`queryPeer` with an attested responder for targeted service calls.

### Reusing a binding plan

Create a plan once per consumer, point and scope. Pass it the latest complete
catalog when the catalog changes. For example, a third-party editor can pick
one compatible outline tool without changing Web UI or registering an SDK type.

```ts
import { compileFacet, selectOffer } from '@rintawa/ui/offers';

const point = 'example/editor/tools/v1';
const plan = compileFacet(client.worldId, point,
  bind => bind(point, data => data.format === 'plain' && typeof data.label === 'string' ? data.label : null).items,
  groups => groups.flat());
const selected = selectOffer(plan(await client.views()), savedKey);
```

Keep projection and combination pure. Projection sees one owner and only
that point's offers. Use the supplied binder to validate untrusted fields.
Combination receives results in stable owner order and the number of offers
excluded for duplicate owners. Use `orderedFacet` for additive rows with an
integer `order`, or `viewFacet` and `contextFacet` from `@rintawa/ui/contributions`
for standard catalogs. Never mutate the inputs or the cached result.

Each refresh scans the catalog. A changed activation, selected contract,
presentation metadata or relevant payload invalidates that owner's projection.
Removals drop out on refresh. An unchanged plan returns the same result object.
Discard the plan when its scope or decoding rules change. A plan neither
starts extensions nor grants access. Open a live view or issue a directed
query at invocation. Only declarations travel with packages. An imported
World resolves its own identities, selections and permissions.

### Built-in view points

| Point | Placement |
| --- | --- |
| `rintawa/ui/navigation/v1` | Global or World navigation |
| `rintawa/ui/appearance/v1` | Theme and palette policy of the active World root |
| `rintawa/chat/scenes/v1` | Scene control with a mounted World view and optional `conversationId` in initial state |
| `rintawa/ui/setup/steps/v1` | Optional first-run step after profile |
| `rintawa/ui/settings/sections/v1` | Searchable settings section in its scope |
| `rintawa/ui/system/sections/v1` | Additional editor under System, opened in a dialog with `presentedAs: "system"` |
| `rintawa/ui/themes/v2` | Global theme tokens or explicit Home renderer |
| `rintawa/ui/context-views/v1` | View accepting an owner-defined context |

Settings sections and setup steps receive their local ID as
`initialState.offerId`. A settings view contributing multiple sections
must pass `{offerId}` to `ui.settings.scope` to disambiguate the source.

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

Launchable World views can publish one static navigation offer. Web Runtime binds it to that view in the live catalog.
For example, a tool can open beside a running stage.

```toml
[[offers]]
point = "rintawa/ui/navigation/v1"
payload = '{"id":"journal","scope":"world","title":"Journal","icon":"notes","presentation":"drawer","order":30}'
```

To replace the heading of a World drawer or dialog with a logo, include
`titleImage` in the same navigation offer. A Chat scene tool can use the
same field in its `rintawa/chat/scenes/v1` offer. For example, generate the
field from a local logo at build time with Node.js:

```js
import { readFile } from 'node:fs/promises';
const logo = await readFile('logo.svg');
const navigation = {
  id: 'journal', scope: 'world', title: 'Journal', icon: 'notes',
  order: 30, presentation: 'drawer',
  titleImage: 'data:image/svg+xml;base64,' + logo.toString('base64'),
};
```

Serialize the object as the offer payload. The complete JSON-encoded offer
list must fit in 16 KiB. Supported embedded image types are SVG, PNG and
WebP. The shell displays the image in an `img` and keeps the text title
for navigation, assistive technology and fallback if decoding fails.
For a `StageDrawer` or `Dialog` that you render yourself, pass your own
React element in `titleContent` alongside the accessible string `title`.

Use `stage` for a full-viewport surface with the World renderer controls overlaid,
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

An appearance-only offer leaves Home in place. In a dedicated theme
bundle set `launchable = false` in its entry and place this in the sibling catalog.

```toml
[[offers]]
point = "rintawa/ui/themes/v2"
payload = '{"id":"night","title":"Night","order":10,"theme":{"mode":"dark","palette":{"accent":"#bda5ff"}}}'
```

A theme may include `parts` alongside `mode`, `palette` and `design`. A view
can expose additional roles with space-separated `data-rtw-part` names.
Matching happens locally in each document. For example:

```json
{
  "mode": "dark",
  "parts": [
    {"part":"heading","style":{"font-weight":"800"}},
    {"part":"icon.world","path":"M12 2L22 12 12 22 2 12Z"},
    {"inside":"message.narrator","part":"text","state":"hover","style":{"color":"#acdfff"}},
    {"part":"conversation","motion":{"ms":230,"frames":[{"transform":"rotateY(-25deg)","opacity":"0.7"},{"transform":"rotateY(0deg)","opacity":"1"}]}}
  ]
}
```

Standard targets include `heading`, `button`, `field`, `dialog`, `icon.NAME`
(24-unit SVG), `slider.track`, `slider.handle`, `graph`, `graph-node`,
`timeline`, `conversation`, `composer`, `message`, `message.ROLE` and Markdown
`text`. Chat remounts the conversation on a switch and its message text on
a revision. Optional `inside` matches an ancestor role. A state can be
`hover`, `focus-visible`, `focus-within`, `active`, `disabled`, `checked` or
`open`. Unknown roles have no effect. Use literal property values accepted
by [the rule validator](../web/bridge/src/parts.ts). Raw selectors, arbitrary
CSS, URLs and scripts are excluded. A malformed rule invalidates the theme.
The limit is 64 rules and 16,384 serialized UTF-16 units. Motion uses 2–12
frames over 1–3000 ms and respects reduced motion.

A rule can supply a local `font` (a base64 WOFF2 subset with a declared
uncompressed size up to 1 MiB). It can also supply
`"cue":{"event":"open","audio":"…"}` with base64 audio supported by Web
Audio. Both count toward the same rule and offer limits. Use `open` for
native dialog or popover toggle events and `click` for trusted clicks.
Feedback requires browser activation in the document, lasts up to two
seconds and never loads a remote file. Blocked playback and unsupported
resources leave the regular interface usable. Switching themes removes
the listeners, fonts and playback from the previous theme.

A forked shell can call `themeChoices` from `@rintawa/ui/contributions`
with `indexOffers(await bridge.list(), null)`. Use `selectOffer` with the
saved key, validate `theme` through `parseThemePreference` from
`@rintawa/bridge` and apply the resolved theme to the shell and its panels.
An offer with `"home":true` supplies an isolated Home renderer using its
own HTML, CSS and JavaScript. That choice has a distinct key even if an
author reuses a style ID. A renderer may omit tokens.

Only the selected
global Appearance provider can call `ui.theme.list` and `ui.theme.select`
with an opaque `id` from that list. An empty ID selects Orbit. A missing provider
falls back to the selected home renderer. Load the shell with `?safe-theme`
before the authentication fragment to bypass the saved renderer for that load.

The selected renderer can request `ui.open-world`, `ui.configure-world` or
`ui.review-delete-world` with `{worldId}`, and `ui.create-world` to open the chooser.
World listing and asset reads require their usual runtime permissions.
The shell retains control of Home navigation, confirmation dialogs and grants.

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

### Contextual tools

Use `contextViews(client, schema, signal)` from `@rintawa/ui/contributions`
to show compatible views for any exact, versioned input schema. Receivers
choose how to present the tool and pass `action: item.action` alongside
the projected state on selection. The catalog receives no user content.
Chat offers `rintawa.chat.entry-ref@1` in each message menu with identifiers and revision,
and `rintawa.chat.composer@1` with no draft text. For image actions use
`rintawa.asset.ref@1` as follows.

```toml
[[offers]]
point = "rintawa/ui/context-views/v1"
payload = '{"id":"set-background","label":"Set as background","order":100,"context":"rintawa.asset.ref@1"}'
```

Only the live view in the same scope is eligible. Contributions are discovered for asset-backed images when the context menu opens. Selecting an action opens that component with initial state `{digest, size, mediaType, action}` (all strings), where `action` is its declared ID. This is an untrusted contextual asset reference, not an asset grant: the recipient must validate it and use its own authorized operations. No external URL or image bytes are sent to contributors during discovery or invocation.

### Replacing a surface

Use a context view when the extension needs its own drawing loop, custom input
or a complete alternative presentation. A renderer runs in its own bundle
and sandbox. For example a reader can replace the transcript without taking
over the composer or the chat switcher.

```toml
[[offers]]
point = "rintawa/ui/context-views/v1"
payload = '{"id":"reader","label":"Book","order":10,"context":"rintawa.chat.timeline@1"}'
```

* Chat settings list timeline renderers in the current World. The initial
  state contains `action` and `conversationId`. Query the Chat owner using
  the renderer's own permissions. Switching conversations remounts the
  surface. Streaming tokens and catalog refreshes do not remount it.
* Worlds lists global `rintawa.worlds.canvas@1` renderers next to the graph
  controls. The initial state contains only `action`. Read the list with
  `world-sessions.list-worlds` using your own grant. To propose a destination
  send `client.request('ui.slot.notify',{state:{worldId}})`. Home checks the
  ID and shows a separate user action to enter the World. Graph, list and
  renderer selection stay in the parent.

Other consumers can define their own versioned context. Use `contextFacet`
with a scope, pass its items to `useRenderer` from `@rintawa/ui/renderer`,
and show `RendererPicker` alongside your original UI. Mount `RendererSlot`
with the selected `item`, `client`, bounded `state`, an `onLeave` handler
that clears the selection, and optionally `onMessage`. Validate every
message before acting. Provide dimensions using `className`. Keep a way
back outside the child's rectangle. Choices last for the parent session
and current activation. Removal, an ambiguous choice or a mounting error
restores the original interface. A choice grants no extra authority.

### Graph actions and layout

A global view can add a launcher to the Worlds graph and list. It opens that
view as a dialog with `{action:"lobby"}`. Launchers have no World ID or
power, settings or deletion targets.

```toml
[[offers]]
point = "rintawa/ui/context-views/v1"
payload = '{"id":"lobby","context":"rintawa.graph.worlds@1","label":"Lobby","order":10}'
```

A geometry provider implements `rintawa.graph.layout@1` in the consuming
scope and answers `rintawa/graph/layout/v1`. Use `graphTargets` from
`@rintawa/ui/graph` for the same behavior in a custom view. Worlds and
Psychology request targets after geometry changes, outside the animation
loop. Only the single selected provider receives the directed query.

The request is UTF-8 JSON, for example
`{"width":480,"height":320,"radii":[60,18],"edges":[[0,1]],"fixed":0}`.
Edges refer to zero-based indices. Topology is shared without names, IDs,
text or asset references. Return one JSON `[x,y]` per node in order, e.g.
`[[0,0],[105,-30]]`, relative to the center, positive y down. The optional
fixed node stays at the origin. Coordinates must be finite and no larger
in magnitude than four times the larger dimension. The caller retains
interaction, camera and animation. If there is no unique provider, the
request exceeds 65,536 bytes or the reply fails validation, the local
layout remains available. Discard late results on resize or unmount.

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
