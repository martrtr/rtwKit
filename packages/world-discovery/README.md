# World discovery

A replaceable observer of committed fictional public history. It does not own
Character profiles, Atlas locations, Scene membership, Chat history or Memory.
The stock Text Roleplay composition selects it and grants only its specific
owner operations.

## During a turn

With Automatic discovery enabled in Text Roleplay, approach a stranger or
enter a named place in the story. The narrator can introduce up to three new
individuals and places, including an unnamed speaker identified by a role.
For languages with letter case, a lowercase place name needs quotation
marks to distinguish it from a generic description.
A newly joined speaker can respond in the same turn. Each speaker uses a
separate generation with their own identity and available private context.
If the narrator describes an encounter without marking a speaker, the
stock narrative policy can spend one additional AI request checking the
player action and narration for missed participants before publication.
With a marked speaker the policy can also check for a missing place when
both texts contain the same quoted title. This check preserves the speaker.
A short encounter creates a provisional record. Use **Remove from scene**
when the character leaves, or **Keep** to confirm the discovery.

The optional Execution effect `introduce` accepts
`rintawa.discovery.introductions@1` with a conversation ID, committed entry
and message IDs, and public proposals. It checks the current Chat head,
generated narrator attribution and literal names. It returns
`rintawa.discovery.joined@1` with confirmed new speakers and any owner error.
The effect uses the same contributor catalogs, journal and membership checks
as background discovery. It makes no analysis request and leaves the
background cursor unchanged. A null cursor means no passive batch has run.

The `perspective` read takes `{subject,contextRefs}` and returns
`{enabled,afterEntryId}`. The exclusive boundary is specific to the
original conversation and includes the initiating player action and first
appearance, even if the character stays silent. A null boundary means no
earlier entries must be excluded. Disabling discovery preserves boundaries
already recorded. This does not establish who heard individual remarks
within a scene.

## Background observation and effects

- The first window has at least four public entries. After a discovery
  operation, the observer batches eight entries. Each bounded window ends at a committed assistant entry. Large
  entries are explicitly excerpted within a 16 KiB total text budget. Forward
  captured Chat windows are used when a backlog is older than the recent page.
- When Chat identifies a generated non-narrator speaker, their dialogue
  cannot establish a new arrival. A recommendation alone should not add
  a location. Windows without remaining assistant evidence skip inference.
  Forward source windows without generator identity rely on semantic analysis.
- One shared, structured inference proposes up to three previously unknown,
  literally evidenced names of present fictional characters or occupied
  locations, with public descriptions. It uses the selected inference
  provider’s output token limit. No tools, private psychology or
  direct World storage from inference; empty results are normal. Exact
  normalized names are deduplicated against bounded owner catalogs.
  Background guesses consisting of several lowercase words need a quoted
  title in the evidence. Explicit introductions can still use roles such
  as “night guard”.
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
`get-journal {conversationId}`, `perspective {subject,contextRefs}`. Mutations require the explicit owner ACL:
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
adding an unrelated kind.

Automatic analysis uses the explicitly granted background inference
operation. After background analysis the observer acquires the generic Execution
maintenance lease before changing context membership, never during model
inference. Foreground publication guards remain unchanged.
