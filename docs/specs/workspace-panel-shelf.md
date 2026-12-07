# Workspace panel shelf

The selected World's available, launchable, non-entry views form the launcher
menu opened by plus immediately after the tabs of each group (at the beginning
of an empty workspace). Already-open identities remain visible as Focus
actions; opening/focusing does not duplicate a view. New views append after
the tabs of the chosen group; native drag resolves the live Dockview
group/header geometry, previews placement, and adds at the target index or
edge. An already-open item is not draggable; move its actual tab or deliberately
Duplicate to right from the tab context menu. Those explicit duplicates remain
supported. Closing the last instance restores its normal Open action.

Active Worlds use actual live catalog entries. Stopped Worlds can open, split,
reorder and close placeholder tabs using the inert installed catalog described
below, including after cold restart or before first activation. Opening or
dragging an inert entry never activates the World or mounts a frame. On start,
only the exact saved restore key may resolve to a live view. The template
onboarding entry is excluded from ordinary launchers in either state. If a
component is removed/disabled, it is not offered to open; existing saved
panels remain placeholders. There is no automatic reopening of the template
entry over an explicitly arranged layout.

A drag is transient shell state bound to the exact World/component and,
for a live view, its exact activation; stopped/live transitions, switching
Worlds, changed eligibility or drag end invalidate the drag. Only the shell's
own MIME marker is accepted. Never interpret arbitrary dropped text/URLs or
panel-supplied identities. Save through the existing per-World layout mechanism.

Tabs use compact labels: optional component-specific raster icon with
tooltip/accessibility name, otherwise view title. A web bundle descriptor may
declare `icon = { path = "icons/graph.png", rendering = "pixelated" }`, with
a canonical archive-root-relative path and optional rendering (default auto).
A valid component icon overrides the package presentation logo; missing or
invalid component metadata/image falls back to the package logo, then title. The launcher always shows the title alongside any
logo. The menu closes on selection, outside click, Escape, or drag away.
Web Runtime uses the same bounded inert thumbnail policy for component overrides
and the package's existing package-presentation descriptor. Catalog `View.icon` is null or
`{media,bytes,rendering}` with base64 PNG/WebP, at most 8 KiB decoded and
512×512 declared canvas, aggregate encoded icons at most 64 KiB per listing.
Missing/invalid/oversized icons use the fallback chain; browser decode failure
uses text. Icon metadata never prevents a valid component from activating.
No external URLs, executable images or Core domain coupling. Icons are
presentation only, not persisted in the layout or used for identity.
Inactive tabs are transparent and active tabs have a rounded selection
background. No persistent close buttons. Middle click and the native tab
context menu close panels; browser-reserved shortcuts are not required.

Acceptance: real browser opens the plus menu and selects a view in its group,
drags to group/edge, reorders tabs, closes by middle/right click, returns to
the launcher, confirms no duplicate, and persists across World switch/restart;
logo and text fallback are both visible.

Shell-only `ui.workspace-views {worldId}` reads inert presentation metadata
from the World's persisted selected RTWs, resolving their bounded root,
extension manifest and exact web component descriptors. It returns bounded
`{worldId,restoreKey,title,launchable,icon}` rows, with no live route ID,
activation, permissions or executable content. Disabled selected components
retain presentation for existing panels but are not launchable; malformed,
missing, non-web and shell descriptors are omitted. Maximum 256 described
components and 64 KiB aggregate encoded icons. The existing component icon
override/package fallback policy applies. This replaces the narrower
`ui.panel-icons` request. The shell reads/caches metadata for the selected
World on selection and start/stop, refreshes it when opening the stopped
launcher, and discards results on scope change. Read failure never authorizes
mounting, rewrites layout or blocks opening existing saved tabs. No separate
persistent catalog or migration; installed composition and RTW bytes remain
the authoritative source. The trusted shell uses existing Host
`composition-read` only.

Acceptance: two distinct UI components of one package retain separate titles
and icons when stopped, in the launcher and on tabs, including cold restart.
Stop with unopened views, click/drag to open placeholders, save and restart
while stopped, then start and mount only matching components. Settings is
launchable/focusable; the + follows the last tab and new clicks append there.
World switch and package selection cannot reuse another World's cache.
