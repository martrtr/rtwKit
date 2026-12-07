# Per-World Dockview workspace

The shell owns layout preferences, not World domain data. Each canonical
World UUID has an independent bounded layout in the shell's preferences
(`rintawa.ui.layout.v2/<uuid>`). The previous mixed-world layout is not read
or migrated; leave its bytes untouched. Home is not a Dockview workspace.

- Shell-only `ui.layout.get/reset {worldId}` and
  `ui.layout.set {worldId,layout}` use the exact UUID, never an arbitrary
  preference key. Layout v1 retains the inert Dockview tree and exact stable
  panel identities; every panel must belong to that UUID. Limit 32 panels
  and 64 KiB per World; existing Host preference quotas apply. Unknown
  or invalid records do not silently overwrite a saved layout.
- Only the selected World's Dockview is mounted. On switch/Home capture
  and flush the outgoing dirty snapshot under its own UUID, then unmount
  its panels/channels. Restore the incoming layout before opening anything.
  No previous World tabs/placeholders, no shared grid. Rapid switches,
  stale reads/callbacks and queued saves cannot affect another World.
- Persist the last selected World (or Home) in shell-owned UI state;
  on restart select it if it still exists. Stopped Worlds retain their
  topology and show stopped placeholders until activated; new placeholder tabs
  can be arranged from the inert installed catalog (see workspace panel shelf). Missing
  components use exact-identity placeholders in their own World only.
- Retain split dimensions, group order, tab order, active group/tab and
  deliberate empty layouts. A World without a saved layout opens its
  default entry when active; closing all panels is not a reset. Reset
  clears only the selected layout and restores its default; deleting a
  World removes its layout preference. Other Worlds and domain data
  remain unchanged.
- Coalesce rapid layout events, flush on World switch and page departure
  where possible, serialize saves for a given preference; errors are
  surfaced; a failed absolute snapshot stays dirty and is saved again when
  its World is restored (never replay a domain action). No cross-World writes.
  An acknowledged snapshot is durable across Host restarts. Abrupt exit
  before acknowledgement cannot guarantee the most recent in-flight edit.

Acceptance: actual browser with two fresh Worlds, arrange different
split/tab layouts and resize, switch A→B→A and Home, confirm no foreign
panels, compare topology/active tabs, stop/start and restart Host/browser,
restore each independent layout; reset one and confirm the other unchanged.
Wire and validator tests reject cross-World panels and malformed UUIDs.
