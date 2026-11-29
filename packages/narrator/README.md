# Execution runner

The historical package path/ID `narrator` now contains only the bounded generic
execution service (`rintawa/execution/v1`). There is one execution path. The old
Chat-specific generation API and scene-selection UI have been removed.

A caller needs an exact owner admission rule and a runner profile. The profile binds
an independent policy and allowed owner operations by contract, instance and component.
The runner validates an entire bounded batch before admission, observes pending tokens,
retains commit receipts and reconciles cancellation without replaying unknown calls.
`release` drops observation and starts no new effects. Terminal tokens are transient;
restart restores World data, never an unfinished inference or mutation.

The stock narrative policy is `packages/narrative-policy`; direction is a separate
`packages/narrative-direction` component. Source reads/publication belong to Chat,
character context to Characters, lore to Atlas and selection/membership to Scenes.
Private Memory remains optional and excludes group sources. These packages can be
replaced through explicit bindings and owner ACLs; package names grant no authority.

`Scene editor → Current scenes` owns selection authoring. No runner web UI is required.
The stock template builder seeds profiles, operation ACLs and explicit instance references;
Host runtime/network/secret grants remain separate on import.

Build with `bash packages/narrator/build.sh`. See `crates/execution-contracts/README.md`
for wire/lifecycle semantics, `examples/execution-counter` for real headless execution,
and `scripts/execution-roleplay-smoke.mjs` for real browser/Host/WASM stock acceptance.
No cross-owner atomic snapshot, persistent job queue or exactly-once HTTP is promised.
