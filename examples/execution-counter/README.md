# Headless execution counter

A real WASM mechanics owner, deterministic policy and headless caller exercise the
same generic runner without Chat, Character, Scenes, Memory or AI. `build.sh` emits
`build/artifacts/runner.rtw` and `counter.rtw`; build the current runner first:

```sh
bash packages/execution/build.sh
bash examples/execution-counter/build.sh
```

From the sibling Core checkout, run the native acceptance:

```sh
RINTAWA_EXECUTION_ARTIFACTS=/absolute/path/to/rtwKit/examples/execution-counter/build/artifacts \
  cargo test --offline -p rintawa-host --test execution_composition_test -- --ignored --nocapture
```

The test creates temporary Worlds and records exact instance bindings using native
administrative owner commands. A guest System cannot forge administrative origin.
One caller is allowed to begin, another is denied, and an independent owner ACL
can reject an otherwise admitted run. The counter writes an atomic revisioned
state change, returns a pending token and exposes a receipt only after commit.
Status, cancel and release retain original principal/activation ownership. An
already-submitted World command is reconciled; cancellation never claims rollback.
Terminal observations expire after 120 seconds.

The controller uses public `execution/v1` describe/begin/status/release with a
source-attested peer target. It never retries a potentially admitted begin. Its
own persisted report prevents this *example controller* from automatically running
again after restart; the runner does not promise persistent operation tokens or
exactly-once execution across process restarts. Export/import rewrites only declared
profile/ACL/config instance references and preserves canonical World state.

An MCP adapter follows the same caller protocol when hosted as an authenticated
Rintawa component with an explicit owner ACL. Map one external tool request to one
begin, retain its token, poll with the progress cursor, cancel when requested, and
release observation on disconnect. External JSON fields cannot claim another
principal; network/API keys are not needed by this example. Unknown outcomes must
be returned to the tool client, never retried as fresh effects.

This is a headless integration example, not a shipped external MCP server or
ChatGPT plugin. A separate, optional browser caller is in `ui/`. Build it after the headless artifacts:

```sh
npx vite build --config examples/execution-counter/ui/vite.config.ts
python3 examples/execution-counter/ui/package.py
```

Install `build/artifacts/counter-ui.rtw` with Web Runtime/Web UI. In the runner's
existing admission property explicitly add the installed UI instance/component `ui`
with operation `begin` (revision CAS through trusted World administration). Use the
same profile ID, policy and mechanics binding as the headless acceptance. The UI
never configures its own ACL, reads Chat state or accesses a network provider. An
unknown result blocks another click; closing drops observation without replay.
The native automated acceptance covers the headless caller; browser artifact build
is checked separately.

The deterministic policy accepts `example.mechanics.input@1` with exactly
`{binding,operation,inputSchema,input}`. It forwards one planned call, then returns
its owner result/schema. Bind a different action provider and pass a different call
without editing this policy or the runner. The runner still checks the configured
profile operation/schema and the destination independently checks its own ACL.
Counter is one owner example, not a list of action kinds built into execution.

The headless controller writes a `started` marker to its existing report property
before begin. Restart never resumes or retries that claim, even if the final report
was lost after a committed effect. A crash between claim and begin can skip the run;
this example is best effort and does not introduce durable jobs or exactly-once claims.
