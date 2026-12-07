# Global and World settings

Root owns the Settings presentation and current scope, never a domain's settings
content (see [independent UI view presentation](view-presentation.md)). General mounts the selected Host settings renderer; the current
running World mounts its own selected renderer. The header is a breadcrumb, Settings / current scope, with a single themed
popup selector offering General and the current active World. A stopped World or
Home shows the inert General path segment. Opening Settings from Home or a stopped World selects
General; opening from an active World initially selects that World. Changing
scope does not activate, stop, or navigate a World. If the World stops or is
removed, fall back to General. The requested World identity remains inert
while unavailable, so a transient catalog refresh cannot erase the selection;
an explicit General click selects General independently. Missing/ambiguous renderer uses the existing
unavailable surface. Retire the old frame and its children before mounting the
new scope. No new cross-scope bridge authority, persistence or Core contract.

Settings section contributions can optionally declare scope "global", "world",
or "all" (default all). The renderer filters using the attested source View's
worldId, not an asserted identity. This is a presentation filter, not a grant.
Appearance is global-only; only the selected Host appearance provider may
change the shell's global theme. World appearance is not offered in the menu.
The AI owner keeps one shared connections catalog and World-specific instance
choice/access. Both views can manage the shared catalog under existing explicit
permissions; clearly label shared controls and distinguish World-only options.
No copying settings or secrets, no migration, no hardcoded package names.
Independent renderers and sections remain replaceable.

Acceptance: Home/stopped World can open General and change appearance/read
shared AI catalog. Active World opens local settings; switch to General and
back without leaving the workspace or changing chat/layout. Appearance appears
only in General. AI shared catalog visible in both, instance choice only in
World. Unavailable/retired World never blocks General or leaves stale scope.
