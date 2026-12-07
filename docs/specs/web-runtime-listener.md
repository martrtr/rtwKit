# Local Web Runtime listener

Web Runtime owns its loopback listener and its optional owner-scoped
`rintawa.web.port.v1` preference (decimal string, 0–65535). Missing means
44719; zero explicitly requests an ephemeral port. Apply on Host start.
Invalid configuration or binding failure reports an actionable startup error,
never silently chooses a different port. The operator can edit the owner-scoped preference in the stopped
Host baseline profile. Core and the launcher have no port-specific arguments
or behavior.
Other owners' preferences, permissions and World data are unchanged.

GET / is the permanent browser entry point. It redirects to the selected
shell's inert assets; the shell replaces its visible address with /.
Default access mode is local: the explicitly loopback-only listener trusts
local clients. After exact Host/Origin validation and selection of the
trusted shell, the WebSocket handshake establishes or resumes a bounded
session without operator interaction. Tokens are internal session credentials,
not part of the user-facing URL. This mode is not authentication of the OS
user: other local processes can connect. Never expose it through a proxy or
non-loopback bind.

The runtime-owned optional `rintawa.web.access.v1` preference selects
`local` (default) or `private`. Private mode requires the existing one-time
operator bootstrap token or a valid session token; it has no automatic local
admission. The private URL is printed only in private mode. Apply mode on
Host start; invalid values fail explicitly. No Core or launcher changes.
Exact Host/Origin, CSP and panel/channel scope isolation remain unchanged.
The local mode hides Log out because there is no user login. Reconnect creates
a new session after Host restart without replaying operations. Private mode
still supports revocation. No persistent credentials in the URL.

A single temporary contribution-unavailable event is debug-level; three
consecutive unavailable events report a warning once, with normal retries.
Other errors remain warnings. Log the actual listener address when bound.

Acceptance: default and explicitly configured listener, failure on occupied
port, credential-free root entry, local fresh browser and restart, private mode rejects missing credentials, session isolation, and existing browser journey under loopback.
