# Psychology

Psychology is the character psychology and recollection extension. Its package
identity remains `rintawa.rtwkit.memory`. Open a character in **Characters** to see the available tabs. A character has one psyche within a World: changing conversation
or the player-controlled character does not create a second psyche. Independent
realities belong in separate Worlds. Chat branching currently creates another
event source, not a psychological snapshot.

## Initial card analysis

During story creation, expand **Psychology** on a proposed Character to review
and edit temperament, traits, values, motives, current goal and beliefs. Lists
use commas or semicolons and keep up to eight entries. Clear all values to
skip initialization. The same analysis request supplies these fields.

Starting the story seeds affect settings and cognition on the imported
Character's ID, including Characters outside the opening scene. Enrollment
later adds source subscriptions according to World settings. Mood axes start
at the default baseline. The player and Narrator are excluded.

## Character inspector

The player sees **Links** with incoming relationships. The Narrator has only
a profile. NPCs have four additional tabs.

- **Emotions** shows the current mood and recent trajectory. Adjust the
  baseline, reaction strength, recovery speeds and automatic analysis here.
  Valence and dominance range from −100 to 100. Arousal (stored as
  `activation`) and stress range from 0 to 100.
- **Psychology** includes temperament, traits, values and cognition.
- **Links** shows directed attitudes toward World objects, including other
  characters. Affinity and trust range from −100 to 100. Attachment, fear
  and significance range from 0 to 100.
  Unknown or inapplicable axes are null, not zero. An author can create or edit
  a connection by searching installed World object catalogs, or by entering a World object ID. Reverse attitudes are independent.
  Hover a marker to inspect its affinity/trust coordinates; click to pin,
  then edit outgoing relationships in the popup. Drag the affinity/trust point or use the axis sliders. Use the mouse wheel to zoom at the pointer, drag empty space with the left or middle button to pan, and drag nodes with the left button. Click a character node (or focus it and press Enter) to select that character in Characters and see their links. Up to 64 sparse outgoing attitudes (32 KiB
  total) are retained. The local and World graphs use the same damped, distance-based simulation during layout and dragging, with node repulsion, centering and release settling. They support
  search, drag, zoom, portraits where available, and generic object markers.
  Local shows only incoming and outgoing links incident to the selected character;
  links between other nodes appear in World.
  The World network reads up to 128 character perspectives, displays up to 256
  nodes, and explicitly marks incomplete results. Filtering exposes additional
  connections from the loaded graph.
- **Memory:** authored recollections and subjective recollections extracted
  from events. Memories can be added without a conversation, corrected,
  suppressed and restored. Evidence remains attached to source-derived records.

The Memory tab’s Event sources section contains conversation selection, scene enrollment, and processing controls. These controls
are separate from author-owned character state. Characters owns the canonical
identity and portrait. Psychology owns its psychological fields. Core does not
interpret them.

## Deterministic simulation

There is one revisioned PAD-like affect property on the character. Author
appraisal and optional event analysis use the same bounded delta transition;
reaction strength scales the delta before clamping. When authoring an appraisal, selecting an explicitly observed object suggests a bounded reaction from that character’s attachment, fear, affinity and trust. The author can adjust and apply these values once for that record.
Automatic affect analysis can also apply those bounded relationship reactions
without an author appraisal: the same analysis may identify an explicit new
perception using a quoted source passage and a known catalog target. Mentioning
a target is only candidate selection, not evidence of perception. The analysis
must distinguish actual experience from references, reports and hypotheticals;
text-only sources cannot independently guarantee that semantic interpretation.
The deterministic reaction is included in the same revision-guarded batch
appraisal, once per selected target, not an extra AI call. Missing or ambiguous
catalog labels are skipped; no relationship reaction is inferred solely from
scene membership.

Manual appraisals retain
their exact record revision and cannot be replayed by editing a record.

Time is explicit simulation seconds, never wall time, a read, or the number of
LLM batches. Each axis approaches its own baseline one point per configured
simulation interval. Advancing time in multiple chunks without an intervening
state/settings change produces the same result. History retains the last 32
distinct sampled states. Disabling automatic inference leaves manual affect and
its state intact. Disabling affect itself stops automatic mood analysis too.

Inference interprets fictional events; Rust applies validated deltas, preserves
untouched state and commits changes. Disabling cognition analysis stops inference, not the disclosure of manually
authored cognition under a separate narration opt-in. Cognition returns a partial field patch;
null leaves a field unchanged and an empty list explicitly clears that list.
For relationship updates, an already-known axis receives a signed delta
−20…20; a previously unknown axis can receive a grounded initial value; null
leaves it unchanged. Rust clamps the resulting values.

## Observations without Chat

A World with Characters and Psychology can record a character's experiences
directly. The source extension decides what the character perceived and when.
For example, a game integration might report the loss of a tool once, instead
of forwarding every simulation tick. No conversation, Scenes, Narrator or
subscription is needed. The Event sources controls appear when Chat is available.

Use `rintawa/memory/v1`. Admit `allocate` and the desired method for the
source component in the World's Memory admission policy. Reserve a unique
`recordId` via `allocate {count:1}` for each character and event. Use the
normal `status` and `release` lifecycle. A component with its own appraisal
logic can commit a reaction without an AI provider.

```json
{
  "method": "begin-observe",
  "characterId": "00780310-c320-40d9-b467-4a37b51074d6",
  "recordId": "0a3a7b75-356e-4932-bfff-a9297e3065e1",
  "elapsedSeconds": 12,
  "reaction": {
    "body": "I found my missing tool.",
    "deltas": {"valence": 8, "activation": 3, "dominance": 2, "stress": -5},
    "focus": "Repair the bridge",
    "tension": null
  }
}
```

Use integer deltas from −20 to 20 and 0–86400 elapsed simulation seconds.
The recollection must be nonblank and fit 4096 UTF-8 bytes. Supply both
focus and tension, using null to retain either field. Each fits 512 bytes.

For model interpretation, separately admit `begin-interpret`. Pass the same
IDs and elapsed time, replacing `reaction` with `event` (nonblank text up to
16384 UTF-8 bytes). This requests one background analysis from the configured
inference provider. Allow Psychology to generate in the provider policy.
It sends the event, observer name, affect projection and enabled focus,
tension and active goal. The resulting recollection is stored as a character
memory. The raw event is not archived by Psychology.

Both paths commit the memory, appraisal and character state together.
Missing affect starts at baseline. Disabled affect rejects the event and
disabled cognition remains untouched. Existing goals, beliefs and links
are preserved. A duplicate record ID or conflicting state revision rejects
the commit. Serialize events per observer and check `get-record` before
retrying an uncertain outcome, since inference may already have been billed.
Read back via `list-records`, `get-affect` and `get-cognition` with separate
admission. The usual authored-memory disclosure rules apply if a conversation
is later enabled. Chatless use requires a Host where absent optional roles
return an empty provider list.

## Event sources and disclosure

Source subscriptions identify an observer and a Chat conversation. They own
the separate source checkpoint, extraction settings, automatic processing
policy and narration opt-in, not the psyche. Authored records have a character
owner without a source subscription; literal and extracted records have both a
character owner and immutable source evidence. Processing a source commits its
observations, optional recollections, cognition, affect and checkpoint in one
revision-guarded World transaction. A concurrent update of the shared state
causes a conflict rather than overwriting the other source.

A source can be processed explicitly or after replies when automatic processing
is enabled. Automatic checks operate in bounded batches; enrolling or
configuring a source itself performs no AI call. Processing one eligible batch
uses at most one combined analysis inference for enabled recollection,
cognition and affect branches. Disabling all inferred branches permits literal
processing without AI. Optional inference sends bounded attributed transcript,
the selected actor profile and enabled analysis state (only relationships to
subjects of the captured batch, and when affect analysis is enabled, labels of
a bounded set of related targets named in that batch) to the configured AI
provider, potentially incurring charges. Model/provider settings belong to the
existing inference configuration.

The model receives a source-local integer table of canonical attributed
subjects, not authority to invent World identities. Existing absent relationship
targets cannot be changed by an unrelated transcript. Author changes can
address valid World objects directly. Model output is strictly validated;
malformed output, failed inference or conflicting revisions cannot silently
consume the source. A paid request can succeed even when its later commit
fails. Do not automatically retry an ambiguous inference or mutation.

Narration opt-in remains explicit for the current conversation source. Enabled
sources can disclose the same character's relevant recollections from other
sources. Group narration supplies one observer per reply. Classic narration
includes the enabled observers' psychology and relevant memories in one prompt,
keyed by actor ID. The model handles knowledge separation in this mode.
Recall excerpts are shortened first when the cast shares a limited budget.
The local recall
ranker bounds candidates and chooses relevant authored/extracted records and
limited literal fallback. With extraction enabled, projected recall restricts
literal fallback to the observer’s own attributed lines. This keeps an
unwitnessed exchange from being retrieved through a keyword alone.
Exact transcript text already present in the model
context is skipped during recall of automatically recorded material, including
complete source quotations appended to a recollection. Empty
cognition fields and transport identities are omitted in the narrative projection.
Narrative mood descriptions are deterministic and
include perceived control; no additional LLM call is used. Context is bounded,
revalidated by fingerprint and not exposed to routing. Disabling narration
affects future requests without deleting stored memories.

World enrollment can be enabled once through Psychology settings. It resolves
non-player Characters in effective Scenes through their owners, initializes
only absent source subscriptions, and never replaces existing character
cognition. With a discovery provider selected, automatic enrollment starts the
new subscription at the observer's first encounter in that conversation,
including visible activity before the first direct exchange. Extraction
uses the character's perspective to interpret inaudible remarks and private
thoughts within the scene. Within a batch, an exchange with someone else
at a new quoted destination identified by both the player and narrator can
be excluded from the observer’s analysis. Named companions and the observer’s
own replies remain visible. This is a heuristic. Source records and checkpoints
still cover the original history. Scene setup preserves existing source settings and stops after a
failed or unconfirmed operation. New branches have independent source progress
but share character state.

## Owner service

Service `rintawa/memory/v1`, contract `rintawa.memory@1`. Calls require explicitly
admitted host-attested caller/method combinations. Status and release are bound
to the original caller activation.

Character-scoped methods (camelCase fields):

- `get-affect {characterId}`, `get-cognition {characterId}` return
  `{characterId,state}`; null means no state yet.
- `list-cognition {after?}` lists character IDs with configured cognition.
- `begin-set-affect {characterId,expectedStateRevision,enabled}`
- `begin-advance-affect {characterId,expectedStateRevision,elapsedSeconds}`
- `begin-appraise {characterId,recordId,expectedStateRevision,expectedRecordRevision,elapsedSeconds,deltas}`
- `get-appraisal {recordId}`
- `begin-configure-cycles {characterId,expectedStateRevision,enabled,settings}`:
  settings include `batchSize`, `interpretation`, `temperament`, `values`,
  `traits`, `reactivityPercent`, `baseline` and `recoverySeconds`.
  This configures the same PAD state, not a separate affect model.
- `begin-configure-cognition {characterId,expectedStateRevision,enabled,value}`:
  null value retains existing data; an explicitly authored value replaces it
  with revision and target checks.
- `list-records {characterId,after?,view}` (all or active-recollections);
  `get-record {recordId}`; `begin-create-authored {characterId,recordId,body}`;
  `begin-update-record {recordId,expectedRevision,body,status}` and
  `begin-update-recollection` with the same update fields.

Source-scoped methods:

- `allocate {count}`, `list-subscriptions {after?}`,
  `get-subscription {subscriptionId}`
- `begin-create-subscription {subscriptionId,observerId,conversationId}`,
  `begin-set-enabled {subscriptionId,expectedRevision,enabled}`,
  `begin-process {subscriptionId,expectedRevision}`
- `get-extraction {subscriptionId}`,
  `begin-configure-extraction {subscriptionId,expectedRevision,settings}`
- `automatic-status {subscriptionId}`,
  `begin-set-automatic {subscriptionId,expectedRevision,enabled}`,
  `begin-set-automatic-policy {subscriptionId,expectedRevision,targetMessages}`
- `begin-set-narration {subscriptionId,expectedRevision,enabled}`
- `get-enrollment-policy {}`, `begin-set-enrollment-policy {expectedRevision,enabled}`
- `narration-context {observerId,conversationId}` for explicitly admitted
  consumers, and the generic Execution collect/revalidate adapter.

New states require null expected revision; subsequent authored changes require
the exact revision. Begin methods return the standard pending operation; use
`status {operation}` and `release {operation}`. Record reads also return pending
operations with empty item IDs; poll for a ready value. A page returns
`{items,next}` (eight matches, bounded scan); even an empty filtered page can
have continuation. Reads never mutate state.

Persistence uses the current owner schemas, including character affect@4,
cognition@4, record@3, recollection@3, subscription@3 and enrollment-policy@2. No legacy psychology schema is read
as current state, no data migrations or conversion readers are provided, and
existing World data is not deleted. Replaced schema versions are unsupported.
Old source checkpoints and automatic enrollment policies are not silently reused.
