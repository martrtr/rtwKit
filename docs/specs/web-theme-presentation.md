# Web appearance and first paint

Root shell chooses the appearance (currently light or dark). The bridge owns
one set of semantic color presets and common design tokens, resolving a complete
presentation snapshot. Every SDK panel, including nested Root-owned slots,
receives the same snapshot; CSS variables are the public presentation boundary.
The palette is also available to non-CSS renderers through the existing theme
callback. No World data, capability, or Core changes. This does not introduce a
theme store, CSS execution API, or arbitrary untrusted CSS import.

A newly mounted iframe is not visible until its connected SDK has applied the
initial snapshot to its own document. Root sends the snapshot in the existing
attested init message; the SDK acknowledges its revision on that bound port.
A change while mounting replaces the pending revision, so a stale ACK cannot
reveal the frame. Failure/timeout uses existing mount cleanup. The SDK applies
the snapshot and calls onTheme before resolving connectPanel. Runtime theme
changes update mounted panels without remounting. External v1 panels not
advertising the new readiness capability still receive their original theme
notification; their own first-paint behavior is outside the SDK guarantee.
The optional readiness capability is presentation only; it grants no authority.

Tokens retain existing --rtw-* colors, and add common typography, control/card/
dialog radii, and surface effects. Current presets preserve the existing design.
Bounded additional semantic CSS tokens can be introduced without rebuilding
existing SDK panels, and tokens absent from the next theme are removed.
Future independently authored themes can resolve new values at Root; the
extension remains responsible for its own rendering and may consume these
variables or implement a custom renderer. No universal styling of arbitrary
third-party DOM, new theme persistence or arbitrary CSS injection in this slice.

Acceptance: shell menu icons use three lines and a gear; delayed iframe
handshake in light theme never visibly presents an unthemed dark document,
including nested slots and duplicate panels; live toggles update CSS and Canvas;
stale readiness cannot reveal a wrong revision; timeout releases channel.
