# Workspace panel shelf

The selected World's available, launchable, non-entry views form a shelf in
the header, filtered by exact stable restore key against the current Dockview
panels. A click opens the view in the active group; a native shelf drag resolves
the live Dockview group/header geometry, previews its placement, and uses
Dockview addPanel at the target index or edge. Internal tab drags remain
Dockview-native. No independent split commands or duplicate launcher for an open
view. Closing the last instance returns the view to the shelf. A deliberate
Duplicate to right action in the panel context menu retains the ability to
open multiple independent documents of the same extension. Existing
saved layouts remain valid, including intentionally repeated panels.

A drag is transient shell state bound to the exact current World/view
activation; only its own MIME marker is accepted. Abort on World switch or
drag end. Never interpret arbitrary dropped text/URLs or panel-supplied
identities. Standard Dockview drags continue to move/reorder open panels.
Empty active Worlds accept a drop into the grid. Save through the existing
per-World layout mechanism.

Tabs and shelf use the same compact label presentation: optional raster
package logo with tooltip/accessibility name, otherwise view title. Web Runtime
may expose a bounded inert thumbnail read from the package's existing
package-presentation descriptor. Catalog `View.icon` is null or
`{media,bytes,rendering}` with base64 PNG/WebP, at most 8 KiB decoded and
512×512 declared canvas, aggregate encoded icons at most 64 KiB per listing.
Missing/invalid/oversized images use text; browser decode failure also falls back.
No external URLs, executable images or Core domain coupling. Icons are
presentation only, not persisted in the layout or used for identity.
Inactive tabs are transparent and active tabs have a rounded selection
background. No persistent close buttons. Middle click and the native tab
context menu close panels; browser-reserved shortcuts are not required.

Acceptance: real browser opens from shelf, drag to group/edge, reorders tabs,
closes by middle/right click, returns to shelf, confirms no duplicate and
persists across World switch/restart; logo and text fallback both visible.

Stopped Worlds retain panel presentation independently of activation. Shell-only
`ui.panel-icons {worldId,instanceIds}` accepts at most 32 exact stable instance
IDs, resolves their selected artifact in that World's persisted composition,
and reads only the bounded presentation descriptor/raster. The response maps
instance IDs to the same inert icon shape; absent/malformed images are omitted.
The trusted shell requires existing Host `composition-read` (no write access,
arbitrary artifact/path browser endpoint, or activation). The local stock
launcher provisions this newly declared read permission once when updating
the existing default shell; revoked existing approvals are not restored.
