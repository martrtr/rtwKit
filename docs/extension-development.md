# Extension libraries

Rust guests can use the same libraries as rtwKit packages. The guest SDK is generated from the engine WIT and has no domain dependencies. The contract libraries build on it independently of any provider implementation. Dependencies are build-time only; the installed RTW contains its compiled component and manifest.

| Library | API |
| --- | --- |
| [`rintawa-guest-sdk`](../crates/guest-sdk) | Engine imports, transport handle retirement, domain guest bindings and export macro |
| [`rintawa-execution-contracts`](../crates/execution-contracts) | Execution, policy and provider envelopes; directed calls, admission and context services |
| [`rintawa-inference-contracts`](../crates/inference-contracts) | Text inference requests, results and cooperative client |
| [`rintawa-domain-operations`](../crates/domain-operations) | Activation-owned operations, selected-owner reads and reply delivery |
| [`rintawa-discovery-contracts`](../crates/discovery-contracts) | Discovery contributor envelopes |

Build for `wasm32-unknown-unknown` with the [supported Rust toolchain](../rust-toolchain.toml). Use the same rtwKit Git revision for all Rust dependencies. For example, in a standalone `Cargo.toml`:

```toml
[dependencies]
rintawa-guest-sdk = { git = "https://github.com/martrtr/rtwKit.git", rev = "<commit>" }
rintawa-inference-contracts = { git = "https://github.com/martrtr/rtwKit.git", rev = "<commit>" }
serde_json = "1"
```

A domain component implements the `Guest` traits in `rintawa_guest_sdk::domain::exports` and exports its component with:

```rust
rintawa_guest_sdk::domain::export!(Component with_types_in rintawa_guest_sdk::domain);
```

For custom authoring worlds or other languages, use the [engine WIT](../wit/engine.wit). Rust custom bindings can reuse SDK imports through wit-bindgen's `with` mapping, as in the [web runtime](../packages/web-runtime/src/wasm.rs).

## Calling an inference provider

```rust
use rintawa_inference_contracts::{
    execution::GenerationClass,
    guest_operation::Inference,
};
use serde_json::json;

let operation = Inference::with_limit(
    json!([{"role": "user", "content": "Describe the weather."}]),
    4096, Some(128), None, GenerationClass::Interactive,
)?;
```

Retain the operation in component state and call `poll(cancelled)` from a cooperative task until it returns a terminal result. `with_limit` uses the selected `rintawa.inference.text@2` implementation; `with_provider` accepts a specific live principal resolved for that contract. The provider must grant the caller's instance and component the corresponding `generate` or `generate-background` operation. Cancellation is reconciled by continued polling; an abandoned observer does not undo provider work.

Other providers can implement the same wire contract. [`guest_call::Exchange`](../crates/execution-contracts/src/guest_call.rs) is the lower-level client for arbitrary execution-call operations, including describe, invoke, status, cancel and release.

## Web extensions

The browser SDK and domain/UI libraries are ordinary TypeScript packages: `@rintawa/bridge`, `@rintawa/domain`, `@rintawa/ui`. They can be packed from a chosen revision and installed in a separate Vite or TypeScript project:

```sh
npm pack --workspace @rintawa/bridge --workspace @rintawa/domain --workspace @rintawa/ui
```

Install the resulting tarballs together; `@rintawa/ui` also needs its declared React peer dependency. A JavaScript-only panel can import `@rintawa/bridge/browser` or bundle the generated `dist/index.js`. Contribution, action and draft helpers have public `@rintawa/ui/contributions`, `/actions` and `/drafts` entry points.

The libraries are distributed by Git revision and npm tarball until registry releases are published. The [examples](../examples) demonstrate independent service owners.
