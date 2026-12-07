# Independent UI view presentation

UI components publish their existing exact view identity and optional launcher
eligibility, not a window type. A single shell-owned mount surface handles
activation, initial state, sandbox/channel, unavailable/disconnected display,
retry and cleanup for Home, docked panels and view dialogs. A presentation is
not component authority, a domain object, or a second settings renderer.

The client API is `openView(target, {presentation?, state?})`, defaulting to
`panel`. Target is an exact catalog View or its instance/component reference
with optional activation. The local MessagePort operation `ui.open-view`
replaces `ui.navigate`; the wire accepts only these identity fields, bounded
inert ViewState, and `panel` or `dialog`. RootBridge resolves source and target
uniquely against the fresh catalog, in the attested source's scope; stale,
foreign or ambiguous identities are rejected. No arbitrary world, URL, HTML,
permissions or renderer parameters enter the request. These presentation operations are not native Core/Web Runtime dispatchers. Admission precedes retiring the source;
the deferred presentation is dropped if the source binding goes away. The
shell rejects an incompatible current workspace or occupied view-dialog before
admission. No automatic replay. A component opened in a different container
has its own mount/channel, not a transfer of an existing live iframe.

For a World, panel mode means the current per-World Dockview, preserving the
existing layout ownership, exact restore key, 32-panel limit and entry-to-app
replacement behavior. In Home, it means a full-size Home app, not a World
dock. Panel mode never navigates to another World. Dialog mode means a generic
root-owned native modal containing the same mount surface. It has a bounded
viewport, title, close/Escape and an Open as panel action when the target is
in the displayed scope. A tab's Open as dialog action opens an independent
modal without changing the saved layout. Only one view-dialog at a time;
privileged consent/secret prompts remain separate shell-owned operations.
Dialogs are transient, not saved in layouts, and close on a workspace switch.
A retired target is never remounted by title or a new activation. Exact
dialogs close on bridge disconnect; shell-selected provider dialogs can
re-resolve after reconnect. Closing a surface releases its own binding and
children, never the underlying extension or World. `client.closeView()` requests
closing only the caller’s own closable top-level presentation, with no target
identity, no authority over another mount, and no ability for an embedded
section or default Home provider to close its container. The shell acknowledges
before retiring that binding. Child view slots are Root-owned siblings inside
the positioned parent frame container, not body-level overlays. Their geometry
is clipped to the parent's actual viewport and they share its stacking and
visibility in Home, Dockview or modal containers. Native higher-layer dialogs
and workspace drag shields remain above them.

Settings is a shell-selected provider request using the same dialog/panel
rendering path and the existing Settings scope contract. The scope picker is
shell chrome for that request only, not a requirement of the Settings UI.
World settings can open as a World panel; General can open as a Home app
when in Home. General cannot be docked inside a World, and switching Settings
scope never navigates/activates a World. The stock Settings renderer is launchable in the default lists and is
replaceable; alternative renderers control their own launcher eligibility. Missing provider
shows the existing unavailable state, and a stopped World falls back to
General in the shell-selected dialog. No new persistence schema, migrations,
Core contract, permissions, or package-name coupling.

Local HTML menus/popovers and form dialogs remain local to their UI component;
they are not Dockview panels. Floating Dockview groups remain disabled because
there is no concrete free-floating tool requirement and existing persisted
layouts intentionally reject them. Do not expose a nonworking mode.

Acceptance: exact target opens as panel and dialog with the same content;
Settings opens as dialog, switches general/world scope, opens the selected
renderer as panel/Home app, and opens it back in a dialog. Native Escape/close
releases only the transient frame, preserves the underlying panel and layout;
cross-scope/stale/unknown presentations are rejected. Existing setup→Chat,
composer contributions, settings section slots and per-World layouts continue
to work; no retired navigation entry point remains.
