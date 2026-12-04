# Autonomous world continuity — continuation scope

Requested during product recovery: a fresh imported story should be playable
without manually authoring every NPC or location, with continuity after many
messages. This is a specification/backlog, not a claim of existing features.
Core remains a generic runtime; world semantics belong to replaceable owners.

## Current verified capabilities and gaps

- Character profiles are created by the user or initial Narrator setup;
  generated prose does not create native Character items. Scenes owns context
  membership, so only registered eligible participants can reply independently.
  No transient NPC introduction/promotion lifecycle exists.
- Atlas owns native locations/lore, manually authored or imported through the
  initial story. Generated prose does not automatically establish locations,
  facts or scene membership. Atlas must not own Scenes again.
- Memory automatically enrolls scene NPCs and narrator (not player), with
  private cognition and bounded after-reply cadence. Recollection extraction
  existed but was disabled by default: the current change enables it on new
  automatic pairs, in the same bounded joint analysis, preserving old pairs.
  Durable extraction and projection beyond the recent public history are
  verified; exact narrative recall still needs the strengthened semantic
  acceptance test. See [bounded recall ranking](memory-recall-ranking.md).

## Required continuation (original scope; acceptance tracked separately)

1. **Narrative entity discovery.** A replaceable observation/interpretation
   extension consumes committed attributed public events, not raw stream
   fragments, and proposes newly introduced NPCs, locations and durable facts.
   Use bounded batched inference or deterministic extraction when possible;
   never run a second paid model for each sentence or parse arbitrary JSON out
   of public prose as a privileged command. Capture evidence and exact source
   revision. Ignore mentions of hypothetical/absent actors, duplicate names,
   quotation, hallucinated references and the player as an NPC. No replay on
   unknown outcome.
2. **Temporary NPC lifecycle.** A lightweight provisional Character identity
   can participate in the current Scene; separate stable ID from displayed
   name and provide a small provisional profile with source evidence. Native
   Character owner decides create/resolve/promote/retire, Scenes owner decides
   membership; no duplicated Chat cast. Promote recurring NPCs without ID
   changes or loss of existing attribution/memories; avoid registering a new
   NPC for every anonymous line. Retire temporary participation without
   deleting historical messages or rewriting old IDs. User can edit or
   decline suggestions and control automatic discovery per world.
3. **Location and lore grounding.** Atlas owner resolves or creates a native
   reusable location/fact from evidence, deduplicates aliases and keeps author
   edits authoritative. Scenes alone attaches relevant location/world items
   to context. Never treat a passing imagined location as a confirmed move.
4. **World continuity.** Memory retains independently observed facts/actions,
   original speaker/actor ownership, key details, event history, and private
   subjective cognition. Automatic extraction/recall should work on fresh
   imported worlds without entering advanced settings. Bounded relevance,
   evidence, token budgets, no hidden cross-character private disclosure.
5. **UX.** Show newly introduced/provisional NPC and discovered location in
   existing Character/Scene/Atlas views without modal interruptions. Explain
   what was saved, afford edit/confirm/reject and undo reversible additions.
   No duplicated card/panel; user need not understand extension internals.

## Ownership/contract decisions before implementation

Use existing owners' guarded write APIs where possible, add an explicit
owner contract only for missing lifecycle semantics. No direct storage access
between extensions, no hardcoded package identities in Core, no new
parallel cast/world database, no migration or legacy reader. Clarify policy
for automatic versus suggested creation, duplicate resolution, temporary actor
retirement and evidence retention in concise implementation specs before
cross-owner changes. World implications are fictional, not changes to user
real-world data. Automatic feature must be configurable and bounded.

## Acceptance

Fresh Tavern import including Mushoku Tensei fixture (private card never sent
outside authorized local inference); Story introduces an NPC, that NPC gets
one stable native identity and current Scene membership, independently speaks
in character; re-mention resolves same identity, provisional→persistent keeps
history and memory; location transition establishes reusable Atlas location and
Scene context; no duplicate creation under lost acknowledgement/reload/fork;
player decisions and authored facts remain intact. At least 20 intervening
messages and exact recall from Memory; compare actual token/call budget and
browser UX. Current product recovery does not declare these unimplemented
features already satisfied.

## Approved implementation direction (2026-12-03)

User approved automatic provisional records via a replaceable discovery
extension. An independent implementation may observe Chat and use the same
narrow owner admissions; stock discovery is not a Core feature.

- One bounded batched inference over public committed attributed text only,
  independently of the foreground reply. It proposes NPCs and occupied
  locations together, with exact source entry references. No inference on
  every streamed token. Require an actual name occurring in cited text;
  reject hypothetical/absent/player entities and duplicates. Only first
  four/eight-entry observation windows are eligible for one inference; retain
  cursor and intent durably before owner writes. Failed/unknown inference
  is visible and never automatically replayed on that exact admitted window.
- Discovery owns provenance, provisional status, observation cursor and
  pending intent, not a second profile or cast. Character owns the normal
  profile (with generic CAS reference for short discovered description);
  Atlas owns the normal location; Scenes binds an item via its existing
  guarded mutation. Stable IDs are allocated and persisted before creation.
  Owner writes use exact identity, canonical re-read after uncertain
  acknowledgement and no destructive compensation. Repeated names resolve
  only when exactly one matching item exists; ambiguous names are not
  auto-merged. Existing author edits are never overwritten.
- A temporary actor is the normal Character ID with provisional discovery
  metadata; independent speech is possible immediately after membership.
  Promote in-place, or retire membership without destroying historical
  identity. Reject/retire records remain evidence so they are not recreated
  by the next observation. UI exposes these actions; existing owner editor
  remains the place to edit actual profile/location. Retain only bounded
  observations and at most three proposals per window. No new paid call
  from an editor or read path.
- Explicit stock template ACL grants are restricted to create/read and
  scene membership operations; no arbitrary profile updates or deletion.
  All owner boundaries are selected contracts, not extension package IDs.
