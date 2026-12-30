# Packages

Optional Host-scoped local package manager, opened from **Manage → Packages** or in the World workspace controls menu. The latter opens the same Host tool, preselecting that World. New stock Worlds do not embed a separate manager. An explicitly installed World copy shows only that World’s installed extensions. Select a row or press Enter to review versions, permissions and actions. While the World runs its composition is read-only; the Host owns archive browsing and imports. You can import local RTWs or fetch updates for installed rtwKit extensions.

Update Core before installing this version of Packages. The backend uses
`artifact-store.list-rtw` to list archives and
`scoped-composition.list-execution-requirements` to read the Host builds
required by each saved World.

## RTW Hub

Web UI keeps catalog snapshots and digest-verified previews in its browser cache.
A saved snapshot can populate the list while the backend refreshes. Package downloads
still require a live catalog entry with the matching digest. The cache is separate
from installed artifacts and the Asset Store. Storage opens a Web UI limit editor.
The initial 5 GB budget is shared with remote Chat embeds. Reducing it evicts the
least recently accessed entries first, and zero disables persistent caching.
The browser quota and free disk space still apply.

Open the **Hub** tab in the main menu and search by name, author or tag,
switch between the grid and list, and open a card for screenshots, changes,
license and exact digest. The [catalog](https://github.com/martrtr/rtw-hub)
is authenticated with a pinned Ed25519 key. Packages checks the signed
sequence, page hashes, file sizes and SHA-256 before trusting a download.
If a refresh fails, the last verified catalog stays visible for this session.

Open **Previous releases** on a compatible card to see up to five earlier
builds. The short hash distinguishes files with the same version number.
**Download** saves an earlier build to the library. Open it there to review
permissions, switch versions or create a World. Packages checks the latest
signed index before downloading. If the publisher or Hub withdraws a build,
existing local copies and Worlds stay in place.

In an extension card, choose **General** or a World and select **Check
dependencies**. Hub highlights the newest checked build whose declared
dependencies are already met there. It also shows which builds need
additional providers or would leave a contract missing or in conflict.
Hub checks the declaration for each exact build in the signed catalog,
even before download. If an older build has no published declaration,
download it to the library and check again. Builds without a declaration
remain unconfirmed, as do conflicting local and published declarations.

The check previews enabling the build, including a disabled copy. It
doesn't download anything or change the selected versions. Installation
still checks the archive, permissions and execution requirements.

For a build marked **Unavailable**, hover over the button or focus it to
see the required platform. Select it to see why the build cannot be installed
on your system.

Open **Search filters** in the search bar, choose **Provided contracts**
or **Required contracts**. Open **Contract catalog** or type part of a
name to find a versioned identifier such as `rintawa.character@2`.
The count shows current listings declaring that exact contract in the
selected direction, including other platforms. Choose an identifier to
see those packages.

If **Templates** appears, open it to see examples that include a provider
and a different extension requiring the same contract. Expand **Extensions
in this template** to see their roles. Only enabled builds matching the
current Hub listings by extension ID and digest count. A template shows
which builds ship together. It cannot tell you which provider ran or how
many people installed it.

The contract catalog lists **Standard candidate** entries first. This hint
requires a verified catalog, at least two distinct template builds from
different publisher namespaces and at least two provider extension IDs
from different publisher namespaces in those examples. Each major version
is considered separately. The hint describes adoption in published templates.
It does not certify compatibility, choose a provider or change any World.

In an extension's details, expand
**Contracts and metadata** and select a contract to find its consumers or
providers. When another extension declares the same contract
and major version, **Compare providers** shows the matching listings and their
platform availability. These links reflect declarations in the catalog.
An extension without published metadata may still implement a contract.

Choose **Search filters → Worlds by extension** to find World templates by
extension name or ID. **Worlds with this extension** on an extension page
searches by its exact ID. Open **Extensions** in a template to see which
enabled builds match the current Hub listings. A different build can have
the same version number. Following a link opens the current listing and
leaves the template unchanged. Use **Back to** to return to the same view.

**Connections** shows which enabled builds declare the selected contract
and major version. Only exact matches with current listings are shown.
The running World can select a different provider. In a verified catalog,
**Similar** lists up to five other templates for your platform, ranked by
the fraction of unique extension IDs shared across both templates. More
identical builds break ties. Overlap does not guarantee compatibility.

Scroll the gallery to browse screenshots. Select a screenshot to enlarge
it or select a video to load it. Expand **Metadata** to see the listing ID,
license and download size.

This search covers templates whose enabled extensions the catalog could
identify in full. Disabled slots, unused archives and Host requirements
are excluded. You can still find other templates by their own names.

Local edits and Hub releases with the same extension manifest ID share a
version picker. Open a Hub card to see other builds in the library. When the
catalog is loaded, the package details also link back to matching Hub cards.
Give an independent fork its own ID. A matching ID alone never counts as a
verified download. When your development provider reports the exact installed
build as local, Packages hides release update prompts for that build. You can
still select a release in the version picker. The provider shares manifest IDs
and hashes with Packages and keeps project paths private.

For World templates and other data, **Local library** on a Hub card lists
other downloads from that listing with the same content type. Select a
digest to open that exact archive in Packages.

Cards show the listing avatar or a local package icon. Open a card for screenshots
and choose **Load video** to fetch a clip. Playback uses the browser's native controls.

**Download** stores a verified RTW locally. Select a template in Packages to
create a new World. **Manage** opens the package details, including version
controls and **Remove from library**. The Host refuses
to delete builds still referenced by a World, template or profile. **Install** opens the destination picker. Choose **General** or a saved World before reviewing permissions. Stop a running World before installing there.
If several named copies exist, select the exact copy in **Packages** and
choose the downloaded version there. **Create World** checks the template's
exact Host requirements. If the required extensions are new to General,
**Install in General** lets you review them together. After approval, you
return to World creation. Cancelling World creation keeps the extensions.
For an existing extension, open its library entry to switch builds or enable
exactly one copy of the required build, then retry **Create World**.
Other content stays in the library until a compatible tool uses it. A theme
download does not change your appearance. **Update available** filters the
catalog to newer builds from listings you downloaded. Changes to the selected build require confirmation.

Extensions may declare exact versioned contracts in `contracts.json` at the
archive root. For example, `{"provides":["example.story@1"],"requires":["rintawa.character@2"]}`.
Packages checks the selected scope and proposed builds together. It looks
for a combination that covers their requirements and keeps contracts used by
other enabled copies available. When installing from the local library, Packages
first looks for a complete set there. If each requirement has one match, all
the builds appear together in the final confirmation. If anything is missing,
Packages also searches the Hub. Local imports still prefer suitable builds
already in your library. You can allow network access from the same dialog.
When there are alternatives, you can change the suggested builds
before downloading or installing them.
New providers use the default slot. An installed named copy can coexist with a
new default copy in a World. Packages preserves the named copy and leaves
disabled slots disabled.

Review the added builds and permissions before installing. A disabled copy
stays disabled. When you enable, disable or remove an extension, Packages
warns about missing contracts and names the affected extensions. Cancelling
keeps the composition unchanged.

Before you disable, remove or switch a build in **General**, Packages checks
running and stopped Worlds. If a World needs that exact build to start, the
warning shows its Host component and execution target. You can still continue.
To restore access, select the original build in **General** and enable it.
The version label alone can refer to different builds.

Packages also warns about possible loss of shared settings or credentials
based on the declared permissions and enabled copies, including named slots.
It flags incomplete checks and checks again when you continue. A manual
switch leaves World copies and their saved Host requirements unchanged.

GitHub reports download requests for the current file. Range requests can
count more than once. A dash means no verified count is available.

Settings → Package Manager → RTW Hub controls Nostr statistics. The default
is on. Hub installs and likes are public under a persistent local pseudonym.
Turning this off stops publishing and cannot remove copies on relays.
You can like any listed item before downloading. The desktop kit grants
`websocket-connect` and `component-secret` at installation. For an existing
installation with missing access, review **Packages → General → Packages →
Permissions**.
Relay failures are shown separately and retried automatically.
Local imports, the recommended kit and its updates do not create Hub receipts.
When sharing is enabled, opening the Hub requests up to 500 recent public
snapshots from nos.lol. Likes count the latest valid signed snapshot per
other pseudonym in that sample plus your current local reaction. Your count
changes immediately, even while publication is pending. Reading counts does not create a key. A download
from the Hub is public once verified in the local library, even if you have
not activated it. Disable sharing before downloading to keep this private.

Build with `bash packages/package-manager/build.sh`. Initial bootstrap uses the
existing CLI: install the RTW, grant `background-task` to its `ui`, and grant its
backend the runtime permissions declared in `manifest.toml` including `http-request`, `websocket-connect` and `component-secret` for online features. The running Host applies
the saved selection through its baseline lifecycle.
Select **Allow access** to review the manager’s permissions together. You can
approve them here or remember them for this build in Home and all Worlds.
Each extension requires its own approval.

Import stores a validated RTW using disk-backed bounded transfer and does not select
or execute it. The archive list pages newest local CAS publication first by opaque keys,
preserving malformed entries as error rows. Identical reimports do not move a build. Names/versions are bounded advisory metadata; selection and explicit
permission inspection verify exact bytes. Unknown content remains inert. Template archives remain available in Home's New World picker.

## Updating extensions

In **Packages → General**, use the package icon to review **Recommended
extensions** missing from the official rtwKit set. If updates are available,
the same option is inside **Extension updates**. Packages uses the selected
channel’s signed list for your platform. It reuses exact archives from your
library and shows the size of any downloads before you continue.

Review the new extensions and their permissions together. Existing copies
count as installed, including disabled, named and local builds. Adding the
missing extensions leaves those copies and your Worlds unchanged. Cancelling
the review keeps verified downloads in the library.

Packages checks the signed rtwKit release for the selected branch and platform
when you open the panel and after an extension installation or version switch.
Select **General** or a saved World. The download arrow counts
changed selections in that scope. Open it for all changes or use the arrow
next to a version for one extension. Allow network access to the backend if prompted.
The signed kit is available for Linux and Windows x86-64 and for Android
ARM64 and x86-64. On Android this updates extensions inside the installed app.
The check works independently of application updates. It sends no inventory or reactions.
Use **Settings → Package Manager → Branch** even when an external package manager
updates Rintawa. Changing the branch can offer older versions.

Packages compares exact hashes, including builds with the same version number.
An entry means the published build differs. Switching from a custom or local
build can replace your changes. Select the size to download a single archive,
or **Review all updates** to fetch all missing builds for this scope. The
shell then shows the exact changes. **Cancel** leaves the downloads in the
library. **Switch version** saves the selection and approved grants together
before startup. Stop a running World before switching its extensions.

When updating shared providers through **Extension updates** in General,
review the matching World instances in the same confirmation. If new providers
are required in General, install them first and repeat the update. Packages
checks the proposed replacements in each affected World, including stopped
Worlds. If a contract would be missing, it reports the World and the consumers.
**Sync shared extensions** also repairs an older
World when General is already current. Check the exact builds before accepting.
Local Studio builds and ambiguous providers are excluded. An interrupted batch
can leave earlier Worlds updated. Run the comparison again to see what remains.

For a Hub template linked to the signed kit, the Hub and World picker offer the
channel build when its required General extensions match. Otherwise the original
Hub listing remains available. Installation still requires explicit selection.

**Allow requested access** approves the listed requests together, including
keeping approved local actions. A dash means some are selected.
Open **Review access details** to choose individually and check the exact
builds. New runtime permissions start unchecked. Allow background work for components
that request it before starting them. To grant missing access for an installed
build, select **Permissions** in its details. The review requires matching
versions of Core, Web Runtime and Web UI.

**Keep approved local actions** is checked by default for a version switch.
For a batch that requires a restart, select it explicitly or use the main
checkbox. It rebinds
the listed actions to the exact new build of that component after activation.
The confirmation waits for the transfer. If the result is uncertain, check the
active build and its permissions before trying again.
Leaving it unchecked keeps them bound to the previous build. Existing runtime grants
still requested by the component are retained independently. New native actions
and native launcher components require separate approval.

## Updating Rintawa

Launch through `rintawa-launcher` on an installation with signed updates enabled.
Packages can check for releases without permission to replace Core and the launcher.
If network access is missing, a lock appears in the header. Open the indicator
or **Settings → Package Manager** and select **Allow access**. Review the
requested permissions, component and exact Packages digest. You can grant
network access alone. Allowing replacement still requires a separate decision
to install a release.

If a previous version of Core cannot show the approval dialog, an administrator
can bind the action using the active Packages instance ID and verified digest.

```sh
rintawa grant-runtime INSTANCE backend native-action
rintawa native grant INSTANCE backend rintawa.application.replace --digest sha256:HEX
```

For offline updates, choose **General** in **Manage → Packages** and import
a signed `rintawa.application@1` archive. Find it by name or digest and
check the declared build, platform and digest before
confirming **Update Rintawa**. Verification happens before shutdown. A
successful update stops all running Worlds and restarts the application.
Closing the panel after confirmation does not cancel the update. Verification
failures leave the Host running. If the binding was not transferred, use
**Allow access** again or inspect it with `rintawa native list`. The update control is
hidden for externally managed builds, standalone Hosts and World scopes.

For online checks, also grant `http-request` to the backend. By default Packages
uses the matching [Rintawa release channel](https://github.com/martrtr/rintawa/releases)
on GitHub. It follows one redirect to the GitHub asset server for each request.
A publisher must have released a build for the selected channel and platform.
Packages checks at startup and every six hours. Network or permission failures
trigger a retry after one minute. The header shows the number of missing commits
when the feed includes the installed commit. Open the header indicator in
Home or a World to review changes and install from the panel. **Dismiss** hides
the indicator for that commit. Closing the dialog leaves the reminder enabled.
**Settings → Package Manager** lets you check manually or switch between
`main` and `dev`. This preference also selects the rtwKit channel. A missing
release does not switch you back to another branch. Within one application
channel only higher build numbers are offered. Switching channels can offer
an older build for explicit confirmation. Back up your Worlds first.

Automatic cleanup keeps application archives. To free space, select a specific
application archive in **Packages** and choose **Remove from library**. This
leaves the installed Core and launcher in place. Keeping an older archive
does not enable an offline downgrade. The launcher can finish an interrupted
replacement, but it does not restore an earlier version of your Worlds.

### Custom distribution

To use a static HTTPS mirror, set `RTWKIT_UPDATE_FEED` when building Packages or
set the Host backend preference `update-source` before startup. An empty value
disables online checks. Use the signing key and build settings of that distribution.
See the [Core build guide](https://github.com/martrtr/rintawa/blob/dev/docs/engineering/public-api-guide.md)
for the feed builder. The mirror must serve `<channel>/<os>-<arch>.json` and
`archives/<sha256>.rtw` directly with HTTP Range support.

Packages checks the download digest and build identity, and the launcher verifies
the signed release. The index includes up to 256 first-parent commits within
128 KiB. Counts include merged commits. If the installed commit is missing from
that history, the indicator shows only the arrow.

## Managing extensions

Use the target picker to choose **General** (Host) or a saved World. Installed
copies appear first, each with its selected build and enabled state. Other
extensions show the newest build in the library. Search by name, version or
digest. Open a row to compare builds, including those with the same version.
**Package details** shows metadata and a README when the archive includes them.

**Install** and **Switch version** open a review of the exact build and its
permissions. Switching versions preserves the instance. **Remove from scope**
leaves the archive in the library. Changes to a saved World take effect
on its next start. The running Host applies General changes
and shows any pending confirmation or failure. When a provider upgrade requires
other Host extensions to restart, General lists them and asks for confirmation.
Choosing another build invalidates that confirmation. Stop dependent Worlds
before changing their Host provider. Active providers of core UI and management roles are marked Important, with stock fallbacks for known components including the web execution runtime. Disabling/removing them requires confirmation and may immediately interrupt the browser interface. CLI recovery remains available. The local development launcher bootstraps missing stock selections only when there is no saved baseline profile; subsequent launches import builds but do not restore deliberately removed extensions. UI/backend
refuse changing a World currently observed active or pending. Native configuration
APIs persist the requested selection before applying it in the running Host. This
manual view does not promise a transaction with another administrator's concurrent lifecycle operation.

Delete removes the scope selection and retains archive bytes and World data. Missing owners/services can
remain unavailable until explicitly reconfigured. Automatic
version/dependency resolution, data migration, third-party repositories and custom-type
handlers are separate increments. Switching to older code leaves your database unchanged.
Mutations are never replayed automatically after an unconfirmed result; the view reconciles the saved configuration before allowing another decision.

Service `rintawa.packages@1` / `rintawa/packages/v1` reserves management operations for
its exact sibling UI. The selected Host shell can query `application-badge`
with the live provider's `builtinActions` from `runtime-policy.live-component`.
This reports installation support without authorizing an action. The shell
receives `null` or `{componentId, behind, needsAccess?}` and can open that instance’s view with
`{presentation: "application-update"}`. Transfer handles bind to the original
UI activation. Packages and Hub can read an exact template review with
`begin-template-review`, `status`, `read` and `close`. This requires a Core with
`world-sessions.begin-template-metadata`. Only the Packages UI can start an
upload. At most two handles are retained and abandoned handles expire after
120 seconds. Nothing persists
in a second package catalog or a World database.

Real browser acceptance: `RINTAWA_BINARY=<core> RTWKIT_SMOKE_ARTIFACTS=<local-RTWs>
node scripts/package-manager-smoke.mjs`. The fixture covers independent scopes,
exact-version switching, instance preservation, caller denial, invalid imports and
retention after removal. It uses a disposable home and publishes nothing.

Catalog enumeration stops explicitly above 10,000 entries. It does not read whole
payloads, but a ZIP directory with very many entries can still take longer than
the current short request deadline. Transient read failures are retried by separate visibility-aware observations; a slow library read does not block switching scopes or modifying a verified selected activation. No hard catalog/large-package latency guarantee is claimed by this slice.

The launcher-style layout follows Prism Launcher's mod-management interaction:
select a row, see its version/details, apply a contextual action. Drag RTW files to
import them sequentially; arrow keys move row selection. Narrow views use a target
selector and stacked details. World templates open the existing Root-owned chooser
with their digest selected. This action creates nothing and approves nothing until
the user submits that chooser. Packages keeps its own isolated view and privileges.
Reference: https://prismlauncher.org/wiki/help-pages/loader-mods/

In General Settings, Package Manager stores the automatic cleanup preference (enabled by default). The Host manager periodically removes older unreferenced extension builds using Core’s exact-digest deletion operation. It retains the newest local build and the newest verified build from each Hub item for that package, plus all builds still in use.

**Manage → Storage** lists where each build is selected, which Worlds need it
to start (including stopped Worlds), and which installed templates use it.
Cleanup excludes those exact builds, including disabled copies and packages
embedded in templates. If a template cannot be checked, refresh the list before
cleanup. Core also checks the default World recipe and active uses before
removing each archive.

The Host inventory marks packages that provide recovery-critical UI roles using the active role and the installed web bundle declarations. Native providers can advertise their offline advisory role with an optional root-level `recovery-roles.toml` containing a `roles` list. Supported native roles are `rintawa.packages` and `rintawa.runtime.web-bundle@2`.
