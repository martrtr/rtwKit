# Web Runtime

Web Runtime is the sandboxed execution target for packaged web components. It
serves validated bundle assets over loopback HTTP and exposes the current browser
bridge; it does not implement the retired Portable UI protocol.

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
`key = "rintawa.web.access.v1"` and `value = "private"`. This requires the
private URL printed at startup (or an existing session). Missing or
`value = "local"` selects direct local access. Restart to apply.
