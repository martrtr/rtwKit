# Roleplay psychology and group dialogue transfer

Status: approved by user on 2026-12-01: internal extension changes authorized;
additive third-party mechanics must work without editing/replacing stock owners.
Implemented. Full-stack local-provider acceptance passed on 2026-12-01;
literary parity with the reference application has not been demonstrated.

## Verified source differences

Reference: `/home/mart/Desktop/Soul-of-Waifu`.
- `app/utils/ai_clients/soul_stage_engine.py::_adapt_context_for_actor`
  assigns only the selected actor's past utterances the assistant role.
- `_call_character` supplies own identity, others in the scene, current dialogue,
  world state and actor-specific knowledge. `_call_gm_routing` applies direct
  address, unanswered questions, natural reaction, saturation and loop avoidance.
  Bridge narration is exceptional, not an interjection between every exchange.
- `app/utils/soul_memory.py::_ROUTER_SYSTEM` consumes prior cognitive state and
  recent events; updates agenda, focus, tension, beliefs and perceived relationship;
  insignificant exchanges explicitly produce no change.
- `soul_stage_engine.py::sync_party_memory` processes each party member separately.
  WorldState relationships are directional. Private assumptions do not become
  another actor's knowledge. Reference whisper handling is not a privacy model
  to reproduce. Its monolithic planner/world mutation and permissive failure
  fallbacks are not required for these behaviors.

Before this change, rtwKit had revision-guarded publication, selected observer-only Memory
context and bounded processing. Its extraction was append-only recollection
plus affect; it cannot replace current agenda/relationship beliefs. More seriously,
Chat source@2 passes message role/text/revision but drops canonical actor attribution.
Memory therefore cannot reliably distinguish multiple assistant speakers. Display
names and model guesses cannot repair this missing input.

## Proposed contract amendment

1. Replace Chat's captured source format with `rintawa.chat.source@3`. Each source
   row retains entry/message IDs, message revision/body and nullable immutable
   attribution `{subject,label,kind}` from Chat's canonical attribution. UUID is
   identity; label is display evidence only. Unattributed rows stay unknown. Source
   validation includes attribution. Update Memory consumers and affected strict
   schemas atomically; remove source@2 readers/fixtures. No data migration.
2. Memory owns a bounded current cognition property per existing subscription
   (observer UUID, conversation UUID), with revision and independent enabled flag.
   Fields: beliefs, active goal, immediate focus, internal tension, and directional
   relationships `{target UUID, perception, stance, unresolved tension}`. Character
   remains the sole authority for authored identity/traits; existing affect remains
   its sole numeric emotion model. No symmetric relationship inference, global
   graph or Core psychology API. Limits: 8 beliefs, 8 relationships, 512 UTF-8 bytes
   per text field, 8 KiB whole cognitive state; reject overflow explicitly.
3. Existing batch analysis consumes prior cognition, attributed source and the
   selected Character profile via owner contracts. One inference may return a
   cognition replacement or explicit no-change, recollections and optional affect.
   Validate new or changed relationship targets against captured attributed subjects plus observer. Previously stored relationships to absent targets carry through unchanged rather than disappearing when the source window advances. Preserve
   evidence range/checkpoint; commit observations, cognition, affect and checkpoint
   atomically under captured revisions. Inference failure/conflict changes none;
   unknown inference is not replayed. No extra critic call, queue or second clock.
4. Existing single-observer Memory context exposes enabled cognition under the
   existing narration opt-in. Only the selected actor receives it; neither routing
   nor other actors get another observer's private state. It shapes subtext and
   behavior, not objective world truth. Reading never advances psychology.
5. Automatic setup must be a replaceable opt-in workflow, not Character/Scenes
   storage coupling. Initially expose one explicit Memory action to initialize
   selected scene actors for a conversation, enabling processing and disclosure
   together with clear model-call cost. UI resolves members via Scenes and profiles
   via Character, then invokes Memory-owned operations. Existing per-subscription
   automatic reconciliation runs after published replies. No hidden model calls
   for every actor on every token. New branches require explicitly separate
   subscriptions; automatic copying is out of scope until a generic fork contract
   defines branch state at the fork boundary.

## Prompt corrections within existing contracts

Own historical assistant messages remain assistant messages; all other speakers
are attributed external inputs, selected by exact UUID. Fixed guards preserve
agency and allow either first or third person for one's own actions. Actors pursue
their own goals, interpret events subjectively, show rather than recite psychology,
and need not convert every trait into a repeated gesture. Router receives current
public exchange and pacing, never every participant's private mind.

## Acceptance and evidence

Unit checks: identity projection (including duplicate names/null attribution);
attributed source serialization and exact revalidation; directional attitudes;
no-op/invalid/conflicting analysis atomicity; disabling cognition/disclosure;
no private-state leakage across actors or into routing; replaceable owner access.

Full Core/browser + real provider: at least three manually authored actors with
conflicting motives, one conversation requested by the player, three Continue
operations, a direct address, a disagreement and repair, a player decision pause.
Initialize Memory through UI contracts, observe at least one committed cognition
update and consume it in a later actor prompt. Compare two observers of the same
public event. Inspect actual prose for response relevance, agency, continuity,
repetition, private-state leakage, character differences and changing relationships.
Record all model calls, first-visible-token latency, total elapsed, failures and
transcript. A green transport test is not literary acceptance. Use the same model
and scene for before/after comparison. Preserve user's Worlds and credentials.

Testing is delegated to Luna/Sol with bounded briefs and raw evidence paths; Astra
handles design and reviews findings. If delegation is unavailable, pause before
expensive test work for the user to switch model.

## Additive mechanics requirement (approved)

Existing composition/context contracts suffice; no additional registry or event bus
is introduced. Background reconciliation may lag a subsequent response; analysis
is never a hidden synchronous barrier to every actor reply.

An independent mechanics extension owns its private state and schemas and can
consume the attributed Chat source, using source checkpoints for its own updates.
It contributes selected-subject Output context using the existing generic context
contract alongside Memory. No field named after a stock package or diagnosis is
added to Core, Character, Scenes or Memory. Public routing never receives private
per-observer state. Explicit composition bindings/owner ACLs permit the extension;
installation and activation must not require patching another extension's code.
A small synthetic fictional stress-mechanics fixture demonstrates simultaneous
Memory + third-party state affecting one actor's prompt without leaking to another.
This is an extensibility test, not a medical model or diagnostic feature.

## Verified implementation and remaining limits

The example is [execution-actor-state](../../examples/execution-actor-state/README.md).
Memory exposes scene setup in its Psychology panel and keeps per-observer state;
Chat source attribution and actor-relative history are implemented. Model-only
integer candidates/relationship targets resolve to captured canonical UUIDs.
[Structured inference](structured-inference.md) documents the current inference
contract used to constrain analysis syntax without weakening domain validation.

Real acceptance evidence is in `target/test-evidence/soul-transfer/structured-checks/`:
`real-attempt7.json` records the command, dirty-tree revision, script/artifact hashes,
UTC times and exit 0. The isolated `psychology-roleplay-176xsT/` directory contains
`execution.json`, `cognition.json`, and the complete `transcript.txt`. The run used
local Ollama `qwen3.5:4b-q4_K_M`, temperature 0, thinking disabled, and 2048 requested
output tokens. It took 30 minutes 20 seconds with deliberately sequential analysis:
13 routing requests, 12 public replies and 15 observer-analysis requests.

Assertions verified three speaking NPCs, three Continue operations, both explicit
addressees, distinct committed observer states consumed in later prompts, no
private Memory in routing, additive contributor isolation, and zero new replies
at the player's explicit decision pause. Native checks passed 133 tests across
the affected inference/provider/execution/Memory/narrative crates; WASM clippy,
TypeScript and template checks passed. Earlier failed attempts remain evidence;
they exposed malformed model UUIDs and malformed unconstrained analysis JSON.

This run used manual Memory owner API processing, not the scene setup button or
automatic scheduling. Scene setup has unit coverage; its full automatic browser
workflow is not established by this run. First-content-delta measurements come
from the provider proxy, not browser paint. The local context window and CPU
latency remain practical constraints. The transcript contains both coherent
emotional replies and awkward, repetitive or misdirected prose, including gender
errors. No same-model before/after competitor benchmark was run; neither this
transport success nor the architecture example proves equivalent literary quality.
