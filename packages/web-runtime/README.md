# Web Runtime

Web Runtime is the sandboxed execution target for packaged web components. It
serves validated bundle assets over loopback HTTP and exposes the current browser
bridge. It checks the HTTP route, Host and Origin before handing an accepted
connection to Core's WebSocket transport. Install a Core build providing
`websocket.upgrade`, `world-sessions.begin-template-metadata` and
`execution-targets.artifact-source.retain` before updating
this package. Update Web UI and Web Runtime together.

Bundle files are streamed from the loaded RTW when requested. The runtime
serves only the entry directory of a live view. Multiple views and Worlds can
share the same files without preloading their contents into WebAssembly memory.

For World creation, `packages.begin-template-catalog` and
`packages.begin-template-review` (with the exact `digest`) open read-only JSON
snapshots. Use `packages.status`, `packages.read` and `packages.close` to read
them with `world-session-read`. Decode UTF-8 across chunk boundaries. The review
contains all components, requested grants and Host requirements. The full
descriptor, including embedded resources, is available through Core’s
`template-info` CLI command.

The provider is distributed as an RTW package containing a WebAssembly Component
Model component. Each web component declares its capabilities and runtime
permissions in its descriptor.

## Build

```sh
./build.sh
```

The build compiles the provider for `wasm32-unknown-unknown` and produces an
RTW artifact layout. A compatible WebAssembly linker is required.

## Local address

The preferred port is **44719**, so the usual address is `http://127.0.0.1:44719/`. The root redirects to the
current shell, whose visible address remains the root. Local mode admits
local clients directly; browser sessions are created automatically. The local
mode trusts all local processes, not just the OS user: it must never be
exposed outside loopback or behind a proxy.

Open **Settings → General → Web UI** to set the port and switch private URLs
on or off. Applying a change opens the new address in the current tab and
closes existing browser sessions. Running worlds stay active. With
**Choose a port automatically if busy** enabled, Web Runtime asks the OS for a
free port if the preferred port is unavailable. This option starts enabled on
new installations. The preferred port stays saved, and Web Runtime retries it
on the next launch. With the option off, applying an unavailable port leaves
the address and settings in use.

For scripted startup, the Web Runtime owner's `rintawa.web.port.v1` and
`rintawa.web.access.v1` preferences supply the initial port and access mode.
For scripted startup, port `0` explicitly asks the OS for any free port.
Values for access mode are `local` and `private`. The settings screen saves
the preferred port, fallback option and access mode together under `rintawa.web.settings.v1`, which takes precedence
on future starts. The listener stays on IPv4 loopback.

## Desktop launch

Web UI includes an optional native component named `browser`. Its build script
packages the system browser opener for the build machine or the Rust target
selected by `RTWKIT_BROWSER_TARGET`. Web Runtime announces its loopback listener
when a shell is selected. The browser component opens the URL. On Linux, select
`System colors · manual browser` in the launcher to follow desktop colors
without opening a tab. Both entries publish only a temporary RGB hint
for the authenticated shell. Choose Auto in Appearance to use it. A direct
`rintawa run` or Headless launch does not start a native color reader.

Install Web Runtime and Web UI normally. Use the Web UI instance and the
reviewed digest reported by the CLI. This program runs with your OS privileges.

```sh
rintawa launcher approve INSTANCE browser --digest sha256:HEX --trust-native-code
rintawa launcher select INSTANCE/browser
rintawa-launcher
```

For manual browser mode on Linux, substitute `palette` for `browser` in
both commands. With private access enabled, start `rintawa-launcher` in
a terminal to see the private link. It is omitted from redirected output.

After a Web UI upgrade, approve the new digest before launching it. Use
`rintawa launcher list` to check for stale approvals. The selected shell needs
`runtime-policy-write` to use **Launch and exit**. Only the native CLI can grant
trust. Choosing an approved component can optionally restart the running Host.

Closing a tab leaves the Host running. In system browser mode launch the shortcut again to open
another tab. In private mode this generates a fresh bootstrap. Routine token
renewals do not open tabs. A full set of four live sessions cannot admit a
fifth. A new admission may replace a disconnected session.

The private URL travels through pipes to the component. The OS browser
handler receives the full URL and may expose it through process arguments
or diagnostics. Standalone CLI and explicit terminal mode print the private URL.
