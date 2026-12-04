# World artwork and portraits

World cover is owned solely by existing Host World metadata. Character portraits
remain Character-owned assets. Importing a PNG Tavern source sets its stripped
artwork as the narrator portrait and, through an explicit shell intent scoped to
the attested source World, the World cover. The cover can be replaced independently.
The creation dialog accepts an optional PNG cover before activation; no base64
image is persisted in UI state or World properties.

Web Runtime exposes the existing bounded asset-store upload lifecycle with
channel-owned handles, asset-import permission and cleanup on channel close.
No Core storage/schema change. Shared UI image rendering reads bounded image
assets, checks exact size, closes readers and revokes object URLs on replacement.
Read failures display a fallback; uploading/importing failures remain visible.
Unknown writes are never retried. Native owner errors must retain their reason.

Acceptance: actual supplied Tavern PNG imports; its artwork is visible; explicit
cover upload survives restart in World metadata and appears in the World list;
Character grid/editor and Chat render portraits; replaced/unmounted images release
resources. Existing user Worlds are not migrated or rewritten.

Verified import failure: the supplied main_your-wives PNG has 88 alternate
openings, one up to 39220 bytes. Tavern rejected the whole card at its 16 KiB
per-opening import guard. Imported text assets now retain the same existing
4 MiB document bound; only the selected published opening must fit Chat's
16 KiB message bound. UI names that requirement before starting; no truncation.
Native owner failures are logged with owner/reason rather than only the wrapper.

Evidence under target/test-evidence/world-artwork: actual PNG imports all 89
openings, finalizes, retains its native portrait; chunked image upload roundtrips
exactly, World metadata retains the cover, and rail and Character grid images
have nonzero naturalWidth in Chromium. 38 affected native tests and 73 bridge/
frontend tests pass; TypeScript and WASM clippy pass. Earlier reproduced failures
and temporary Worlds remain under /tmp; user Worlds were not changed by tests.

## Import wizard confirmation

The wizard commits its imported draft before applying the optional World cover.
A lost/failed shell cover acknowledgement cannot discard the imported story or
leave the form on an empty Source step. After confirmed draft persistence it opens
Narrator and shows the imported name, source filename and opening count. Source
also displays the saved selection. Restoring a saved imported draft opens its
editor. Cover acknowledgement loss produces a nonfatal visible warning and does
not retry the metadata mutation or the import.

Browser regression uses the supplied PNG through DataTransfer/file-change on the
actual wizard input, not only owner API calls. Injecting loss of the outgoing
cover intent verifies saved draft + populated form + visible warning; ordinary
selection additionally verifies restoration after page reload.

The Source step has exactly one file picker, dedicated to external story import.
Manual World artwork is selected in the preceding shell creation dialog. This
separation prevents a Tavern PNG from accidentally being treated as cover-only
input. Actual user World evidence (read-only, 2026-12-02): setup revision 0,
null draftRef, zero assets; metadata cover digest and size exactly match the
original 1,829,807-byte Tavern PNG rather than stripped import artwork. The
installed Narrator digest matched the previous tested build. The prior test
selected the specialized `.json` input directly and missed this ambiguous UI.

In a long chat, repeated references within one UI client share a single in-flight
read and a single object URL while any consumer is mounted. The final consumer
releases the URL and an abandoned load closes its reader. No cache is shared
across clients/World channels or retained after all consumers leave. This keeps
repeated avatar rendering from multiplying chunk reads with transcript length.
