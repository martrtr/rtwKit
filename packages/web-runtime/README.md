# Web Runtime

Web Runtime is the sandboxed execution target for packaged web components. It
serves validated bundle assets over loopback HTTP and exposes the current browser
bridge. It checks the HTTP route, Host and Origin before handing an accepted
connection to Core's WebSocket transport. Install a Core build providing
`websocket.upgrade` before updating this package.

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

The default listener is `http://127.0.0.1:44719/`. The root redirects to the
current shell, whose visible address remains the root. Local mode admits
local clients directly; browser sessions are created automatically. The local
mode trusts all local processes, not just the OS user: it must never be
exposed outside loopback or behind a proxy.

The owner-scoped preference `rintawa.web.port.v1` sets the port at Host startup.
To configure it manually, stop the Host and open `profiles/baseline.toml` in the
Rintawa home directory. Find the activation with
`subject = "rintawa.rtwkit.web-runtime"` and copy its `instance-id`.
Add the following preference, or edit its existing value if already present:

```toml
[[preferences]]
scope-id = "host"
instance-id = "<Web Runtime activation instance-id>"
component-id = "runtime"
key = "rintawa.web.port.v1"
value = "44800"
```

Restart normally. An absent preference means 44719, and `0` explicitly
requests an ephemeral port. An occupied port is an error, not a silent
fallback. The listener remains IPv4 loopback only. No custom launcher argument
or Core configuration is required.

For private access, add another preference for the same runtime owner with
`key = "rintawa.web.access.v1"` and `value = "private"`. Missing or
`value = "local"` selects direct local access. Restart to apply.

## Desktop launch

Web UI includes an optional native component named `browser`. Its build script
packages the system browser opener for the build machine or the Rust target
selected by `RTWKIT_BROWSER_TARGET`. Web Runtime announces its loopback listener
when a shell is selected. The browser component opens the URL.

Install Web Runtime and Web UI normally. Use the Web UI instance and the
reviewed digest reported by the CLI. This program runs with your OS privileges.

```sh
rintawa launcher approve INSTANCE browser --digest sha256:HEX --trust-native-code
rintawa launcher select INSTANCE/browser
rintawa-launcher
```

After a Web UI upgrade, approve the new digest before launching it. Use
`rintawa launcher list` to check for stale approvals. The selected shell needs
`runtime-policy-write` to use **Launch and exit**. Only the native CLI can grant
trust. Choosing an approved component can optionally restart the running Host.

Closing a tab leaves the Host running. Launch the shortcut again to open
another tab. In private mode this generates a fresh bootstrap. Routine token
renewals do not open tabs. A full set of four live sessions cannot admit a
fifth. A new admission may replace a disconnected session.

The private URL travels through pipes to the component. The OS browser
handler receives the full URL and may expose it through process arguments
or diagnostics. Standalone CLI and explicit terminal mode print the private URL.
