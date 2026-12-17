# Packages

Optional Host-scoped local package manager, opened as Packages in the Home app bar or in the World workspace controls menu. The latter opens the same Host tool, preselecting that World. New stock Worlds do not embed a separate manager. An explicitly installed World copy shows only that World’s installed extensions in two panes. While the World runs its composition is read-only; the Host owns archive browsing and imports. Core must support `artifact-store.list-rtw`; build Core and
this package from the current sources. Extension imports use local RTWs.

Build with `bash packages/package-manager/build.sh`. Initial bootstrap uses the
existing CLI: install the RTW, grant `background-task` to its `ui`, and grant its
backend the runtime permissions declared in `manifest.toml` except optional `native-action` and `http-request`. The running Host applies
the saved selection through its baseline lifecycle.
Select **Allow access** to review the manager’s permissions together. You can
approve them here or remember them for this build in Home and all Worlds.
Each extension requires its own approval.

Import stores a validated RTW using disk-backed bounded transfer and does not select
or execute it. The archive list pages newest local CAS publication first by opaque keys,
preserving malformed entries as error rows. Identical reimports do not move a build. Names/versions are bounded advisory metadata; selection and explicit
permission inspection verify exact bytes. Unknown content remains inert. Template archives remain available in Home's New World picker.

## Updating Rintawa

For an installation built with signed application updates enabled, the Host backend
can also request replacement of Core and the launcher together. Grant `native-action` to the backend
and bind the reserved action using the installed Packages instance ID and verified Packages digest.

```sh
rintawa grant-runtime INSTANCE backend native-action
rintawa native grant INSTANCE backend rintawa.application.replace --digest sha256:HEX
```

Launch through `rintawa-launcher`. Import a signed `rintawa.application@1` archive
and select it in **General → Local library**. Check the declared build, platform and digest before
confirming **Update Rintawa**. Verification happens before shutdown. A
successful update stops all running Worlds and restarts the application.
Closing the panel after confirmation does not cancel the update. Verification
failures leave the Host running. An updated Packages backend needs its own
binding. Check `rintawa native list` and repeat the grants for that build. The update control is
hidden for externally managed builds, standalone Hosts and World scopes.

For online checks, also grant `http-request` to the backend. Set `RTWKIT_UPDATE_FEED`
to the HTTPS base URL when building Packages or set its Host backend preference
`update-source` before startup. Without a source, updates use local archives only.
Packages checks at startup and every six hours. Open the header indicator in
Home or a World to review changes and install from the panel. **Dismiss** hides
the indicator for that commit. Closing the dialog leaves the reminder enabled.
**Settings → Package Manager** lets you check manually or switch between
`main` and `dev`. Both channels require a higher build number than the installed one.

### Building a feed

Build both native executables with `--features self-update`, the same
`RINTAWA_UPDATE_KEY` (hex Ed25519 public key), `RINTAWA_BUILD_COMMIT` (full Git SHA),
`RINTAWA_BUILD_CHANNEL` and monotonically increasing `RINTAWA_BUILD_NUMBER`.
On the target platform, use trusted executables, a full Git checkout, Python 3.11+
and OpenSSL. Keep the private key outside the output directory.

```sh
python3 scripts/application_feed.py --repo ../rintawa --binaries ../rintawa/target/release \
  --key /private/signing.pem --output /path/to/feed
```

The script runs both executables with `--build-info` and checks their identities
and key. Serve `archives/<sha256>.rtw` before publishing the matching
`<channel>/<os>-<arch>.json`. The server must support direct GET requests and
byte ranges with HTTP 206 and matching `Content-Range`. The index is advisory.
Packages checks the download digest and build identity, and the launcher verifies
the signed release. The index includes up to 256 first-parent commits within
128 KiB. Counts include merged commits. If the installed commit is missing from
that history, the indicator shows only the arrow.

## Managing extensions

Choose a target in the left sidebar: General (Host) or a saved World. New World composition comes from the chosen template, not this manager.
Installed shows a compact enabled/disabled list. Local library groups cached builds
by package; the newest locally stored build supplies the name, icon and default
details independently of installed selection. All inventory pages are read automatically in a separate visibility-aware observation, preserving newest-first order. Scope selection reads do not wait for catalog pages. Previously read scope rows may be shown immediately while actions stay blocked until the selected scope is revalidated. Search and the version picker preserve every exact digest, including
same-version alternatives. Installed rows still identify the exact activation. The details panel provides Install/Switch version,
Enable/Disable and Delete (remove from the selected scope). Metadata and a Markdown README are read from the exact archive presentation descriptor when present. Images packaged in the same archive are viewable in the shared image viewer. The two desktop separators resize neighboring panes; the center and details are equally sized initially. Install opens a review of exact bytes and permissions. Selection preserves the existing
instance on a version switch. Disable/enable/remove change saved configuration;
World code changes on its next start. The running Host applies General changes
and shows any pending confirmation or failure. When a provider upgrade requires
other Host extensions to restart, General lists them and asks for confirmation.
Choosing another build invalidates that confirmation. Stop dependent Worlds
before changing their Host provider. Active providers of core UI and management roles are marked Important, with stock fallbacks for known components including the web execution runtime. Disabling/removing them requires confirmation and may immediately interrupt the browser interface. CLI recovery remains available. The local development launcher bootstraps missing stock selections only when there is no saved baseline profile; subsequent launches import builds but do not restore deliberately removed extensions. UI/backend
refuse changing a World currently observed active or pending. Native configuration
APIs persist the requested selection before applying it in the running Host. This
manual view does not promise a transaction with another administrator's concurrent lifecycle operation.

Delete removes the scope selection and retains archive bytes and World data. Missing owners/services can
remain unavailable until explicitly reconfigured. Automatic
version/dependency resolution, data migration, repository updates and custom-type
handlers are separate increments. A code downgrade is not a database rollback.
Mutations are never replayed automatically after an unconfirmed result; the view reconciles the saved configuration before allowing another decision.

Service `rintawa.packages@1` / `rintawa/packages/v1` reserves management operations for
its exact sibling UI. The selected Host shell can query `application-badge` for
`null` or `{componentId, behind}` and open that instance’s view with
`{presentation: "application-update"}`. Upload tokens additionally bind to the sibling UI activation.
at most two handles are retained and abandoned handles expire after 120 seconds.
Only an admitted original transfer can append/status/finish/close. Nothing persists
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

In General Settings, Package Manager stores the automatic cleanup preference (enabled by default). The Host manager periodically removes older unreferenced extension builds using Core’s exact-digest deletion operation. It retains the newest locally published build of each package and any build still in use.

The Host inventory marks packages that provide recovery-critical UI roles using the active role and the installed web bundle declarations. Native providers can advertise their offline advisory role with an optional root-level `recovery-roles.toml` containing a `roles` list. Supported native roles are `rintawa.packages` and `rintawa.runtime.web-bundle@2`.
