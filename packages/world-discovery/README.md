# World discovery

A replaceable observer of committed fictional public history. It does not own
Character profiles, Atlas locations, Scene membership, Chat history or Memory.
The stock Text Roleplay composition selects it and grants only its specific
owner operations.

## Observation and effects

- The first eligible window has at least four public entries; later windows
  have eight. Each bounded window ends at a committed assistant entry. Large
  entries are explicitly excerpted within a 16 KiB total text budget. Forward
  captured Chat windows are used when a backlog is older than the recent page.
- One shared, structured inference proposes up to three previously unknown,
  literally evidenced names of present fictional characters or occupied
  locations, with public descriptions. It uses the selected inference
  contract, at most 512 completion tokens. No tools, private psychology or
  direct World storage from inference; empty results are normal. Exact
  normalized names are deduplicated against bounded owner catalogs.
- A durable observation journal on the conversation stores the attempted
  head before inference and allocated identities before effects. An ambiguous
  analysis is not replayed for the same head. Each owner effect is journaled
  before admission; canonical reads reconcile its stable identity. No
  destructive compensation or blind repeated mutation.
- Character owns a normal profile, including a small text/CAS description.
  Atlas owns a normal location. Scenes alone creates the membership in the
  conversation's native scene. Discovery owns evidence references and
  provisional/kept/retired disposition. Existing authored records are never
  overwritten. A retired record is not removed from Character or Atlas.
- The UI exposes enable/disable, evidence, Keep and Remove from scene.
  Removal affects only membership in the original scene; historical
  attribution and the native object continue to exist. Disabling stops new
  observation windows; an admitted operation may finish reconciliation.

## Owner API

Selected contract `rintawa.discovery@1`, point `rintawa/discovery/v1`.
Bounded reads: `describe`, `list {after}`, `get {itemId}`,
`get-journal {conversationId}`. Mutations require the explicit owner ACL:
`begin-set-enabled {expectedRevision,enabled}`,
`begin-keep {itemId,expectedRevision}`,
`begin-retire {itemId,expectedRevision}`, then `status` and `release`.
Journal and provenance are owner schemas, not a second conversation cast.

## Limits and current semantics

At most one automatic observation job per activation. Catalog enumeration
is bounded to 128 named entities; larger catalogs are not silently partially
deduplicated. Name matching is deliberately conservative: no automatic
alias merge, no overwrite of an author's profile, and no inferred hidden
motives or unconfirmed world truth. Discovery is evidence-grounded inference,
not a proof of fictional facts. Manual review controls remain necessary for
incorrect proposals. Automatic departure/promotion based on inferred
narrative intent and author-confirmed lore facts are separate follow-up
semantics, not claimed as implemented here.

## Contributing another owner

The observer now discovers the multiple-provider contract
`rintawa.discovery.contributor@1` and exact peer point
`rintawa/discovery-contributor/v1`. The independent contract crate
`crates/discovery-contracts` defines descriptor, request and page types.
Each contributor supplies a stable namespaced kind, label/editor label,
bounded prompt guidance, scene-attachment flag, catalog and exact
native write/re-read operations. Duplicate kind claims are excluded rather
than guessed. The observer constructs the inference schema from available
definitions; it contains no hard-coded Character/Atlas dispatch, asset
write permission or model kind enum. Stock owners provide their own CAS
creation and native validation. Example `examples/discovery-relic` exercises
adding an unrelated kind. See `docs/specs/discovery-contributors.md`.

Automatic analysis uses the explicitly granted background inference
operation. After analysis the observer acquires the generic Execution
maintenance lease before changing context membership, never during model
inference. Foreground publication guards remain unchanged. See
[foreground consistency](../../docs/specs/discovery-contributors.md#foreground-consistency)
and [inference scheduling](../../docs/specs/inference-scheduling.md).
