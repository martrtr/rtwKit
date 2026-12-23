# Execution runner

This package contains the bounded generic execution service
(`rintawa/execution/v3`).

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

`Scene editor → Current scenes` owns selection authoring. `Settings → Execution`
authors only the total deadline of an existing profile; it does not expose bindings
or change policy/ACL configuration.
The stock template builder seeds profiles, operation ACLs and explicit instance references;
Host runtime/network/secret grants remain separate on import.

Build with `bash packages/execution/build.sh`. See `crates/execution-contracts/README.md`
for wire/lifecycle semantics, `examples/execution-counter` for real headless execution,
and `scripts/execution-roleplay-smoke.mjs` for real browser/Host/WASM stock acceptance.
No cross-owner atomic snapshot, persistent job queue or exactly-once HTTP is promised.

Profiles admit up to 1024 policy steps (generic default 64). The stock multi-character composition uses 1024 to page bounded recent history while reserving steps for required preflight and publication revalidation. Its default is three public replies (maximum four). Large prompt content travels through bounded ephemeral resource references rather than expanding the 64 KiB execution envelope.

Profiles allow 1–900000 ms for a whole run (generic default 120000 ms; the stock
roleplay template chooses 900000 ms). Admission returns `deadlineMillis` alongside
the pending operation. Observers use this budget plus 30 seconds for transport and
receipt draining; planning state honors the same initial budget. Progress never
extends it. Profile edits stop an active run as `profile-changed`.

The pinned owner settings point `rintawa/execution-settings/v1` admits only the same
instance's `settings` component. `list {after}` pages 16 profile summaries;
`begin-set-deadline {profileId,expectedRevision,deadlineMillis}` returns an owned
mutation token with `status`/`release`. Its dedicated `rintawa.execution.set-deadline@1`
System command revalidates the revision against the command snapshot and preserves
all other profile fields. Administrative configure-profile remains administrative.
Profiles use `rintawa.execution.profile@2`; the retired schema is not read or
migrated. Create a new World for this model. Thereafter the pane edits existing
profiles without recreating scenes or history. The stored duration is positive
u32; operational validation caps it at the advertised maximum.

The optional `rintawa.execution-maintenance@1` service serializes a short
independent context mutation with foreground Begin, scoped to the exact
activated caller. It is not a Scene-specific switch or permission grant.
The lease is bounded; unknown writes retain their normal reconciliation
semantics.
