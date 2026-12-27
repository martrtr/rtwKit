# Default narrative dataflow policy

This independent component selects operations through the execution runner. It does
not call domain transports or read World state. Sources, contributors, direction,
inference and publication are bound owner operations. Replacements implement the
same generic contract and are explicitly rebound in the profile; package IDs are
not authority.

The first `rintawa.narrative.request@1` input is `{config,request}`. Config names
allowed binding keys, an ordered contributor list, required/optional status, phase
(`candidates`, `references`, `direction`, `output`), projections and byte budgets. A contributor
receives its own projection, not earlier contributors' output. `relatedRefs` is
separate from original `contextRefs`, so expanded references cannot accidentally
select a different persona. Model choice is opaque and validated by the AI owner.
`allowUnattributed` permits a response without a selected subject; a fixed-speaker
client disables it. `maxOutputs` is between one and four; the stock template
chooses three public replies, including Narrator. Every explicit message or
Continue starts a new bounded run; direction or the run budget can end it
earlier. Reaching the limit never starts another run automatically.

An optional `narration: {mode,narratorId}` on every candidates page selects
the World mode. In `classic` the eligible cast shares one output projection
and one model call. The prompt supplies exact `**Name:**` headings, with
numbered aliases for ambiguous names. Each heading starts a separate message.
An unmarked answer is valid for a solo speaker. All headings and the count
are checked before publication. Each write uses the preceding Chat receipt
and revalidates required sources. A conflict stops the remaining writes and
keeps prior commits. A manually requested turn uses one eligible speaker.
Group mode (also used by providers without a mode) retains speaker routing
and separate output projections. Optional encounter handoffs belong to group mode.

When configured, `introductions` maps `binding` and `perspective` to the
discovery effect and read operation, with `actorKind` and `placeKind`
selecting contributor kinds. On fresh narrator
output, inline Markdown such as `[Gatekeeper](speak "night watch")`,
`[Ada](silent "scribe")` and `[North Hall](place "meeting room")` becomes plain
labels before publication. If the narrator leaves a player action without
a marked speaker and another reply fits the turn, the policy can make one
structured inference to check the draft for missed speakers. When a speaker
is marked but a quoted title shared by the action and narration has no place
link, the same check can supply the place alone. It sends only
the public action, player label and narration. A review may nominate an
individual or place literally present in the narration, or mark an existing
silent role to speak. It cannot supply dialogue or rewrite the story.
Malformed or unavailable reviews leave the draft intact. Stopping during
a review preserves the draft through normal validation without introducing
anyone. Only a successful, uninterrupted publication can submit proposals.
Only `speak` requests a reply. The policy recaptures
from the publication receipt and checks each speaker's ID, label and
eligibility before generation. An exact, unambiguous name can also select
a present NPC. Speakers follow their order of introduction. The same output cap covers the entire turn.
A direct question, a summons from an introduced speaker or an explicit
address in an ongoing exchange can pass the floor once to another eligible
NPC by name using the same checks. Queued speakers take priority.
For a clear first-person arrival such as “I enter the tavern” or “Захожу
в лавку”, the default direction provider can select the sole eligible narrator
directly when the speaker roster is complete and the turn permits multiple
replies. Direct requests to an existing character take precedence. A named pair of
NPCs explicitly discussing a topic can exchange two replies in order.
The direction model sees up to five
recent dialogue entries and explicit data. For discovered speakers, the
policy filters current and older Chat history before output context collection
and generation using the conversation-specific first encounter boundary.
The actor prompt can also skip a separate visit within the available history.
If the player and narrator repeat a quoted destination, a different character
answers there and the observer is absent, the exchange is omitted until the
observer speaks or appears in narration again. The current turn remains
available to its selected speaker. This heuristic cannot determine presence
from unmarked travel or distinguish every quoted phrase from a destination.

To complete an interrupted reply, supply `responsePrefix`, an eligible
`requestedSubject` and `maxOutputs: 1` in config. The policy requests only
the suffix and revalidates before publishing the combined text.

Data flows through source capture/pages, reference and eligibility contributors,
direction contributors, direction, selected-subject contributors, inference,
required source/contributor revalidation and guarded output. Only the destination
owner returns a successor capture after commit. A known interrupted prefix is
revalidated and may be finalized once; an inference failure remains a failure or
partial run after publication. Stop before inference does not schedule paid work.
Release starts no finalization. No round-robin or private group memory is implied.

Generic `rintawa.context.eligibility@1` values restrict subjects in chunks of at most
32. `rintawa.context.references@1` contains a UUID page and opaque cursor; subsequent
pages use the same binding and captured provenance. Related-reference expansion
is byte bounded and omissions are explicit. Candidate eligibility is independently
complete: a large number of unrelated scene members cannot hide an eligible subject
behind a cast scan limit. Required capture revalidations run in ordered bounded
batches before inference and publication (source preflight when there are required
contributors); all checks must complete before the next effect. There is no
cross-owner atomic snapshot guarantee. Independent direction/output
collections may share a batch only if their aggregate configured encoded value
budgets, result envelopes, request and retained reservations fit. Structural
collection and paging remain sequential.

Planning sessions are private memory, bounded and bound to the original World,
caller activation and run. A small sequence continuation avoids repeating history
in every planning reply. Terminal/abandoned sessions retire through the existing
step lifecycle or original deadline; they create no World records.

Contract tests cover a foreign facts provider, replacement reference provider,
paging, projection isolation, interrupted publication and no begin replay. The
independent `examples/execution-weather` WASM package and template recipe exercise
third-party facts without edits to runner, policy or Chat. Reproduce stock integration
with `scripts/execution-roleplay-smoke.mjs`; it records its exact temporary artifacts,
HTTP requests, execution timeline and completed checks. No production external MCP
service or private group-memory implementation is claimed.

## Structured character expressions

Set `characterExpressions: true` in the narrative policy config to request
a JSON Schema response from a compatible inference provider. With the stock
roleplay template builder, pass `--character-expressions` when creating the
template. The selected output must implement the publication contract below. It defaults
to off, preserving ordinary text inference and streaming previews.

The decoder requires `text`. The following example illustrates available cues.
In practice one group or one field is enough.

```json
{
  "text": "Thank you! I love it.",
  "expression": {
    "emotion": "joy",
    "intensity": 0.85,
    "face": {"expression": "gentle_smile", "gaze": "down", "blush": 0.6},
    "body": {"gesture": "wave", "posture": "relaxed", "headMovement": "tilt_left"},
    "attention": {"target": "speaker"},
    "voice": {"style": "warm", "rate": 0.95, "pitch": 1.05, "volume": 0.8},
    "nonverbal": "giggle",
    "custom": ["ear_twitch", "tail_wag"]
  }
}
```

All tag vocabularies are open. To suggest names implemented by an extension,
use the following policy configuration or repeat the template builder option
`--custom-expression ear_twitch --custom-expression tail_wag`. The CLI option
enables structured replies. The list supplies up to 64 hints to the model.
Other valid tags are accepted without prior registration.

```json
{
  "characterExpressions": true,
  "customExpressions": ["ear_twitch", "tail_wag"]
}
```

Strict inference providers require all declared keys. The inference schema
allows null for each unused field or group, including the entire expression.
The decoder also accepts sparse replies. Empty groups and nulls disappear
before publication. Malformed cue groups are discarded independently,
preserving valid text and other groups. Speaker checks and size limits apply to the
decoded text. Invalid envelopes and interrupted structured replies cannot
publish raw JSON. Unattributed turns use text inference. A selected narrator can also
be the speaking character of an imported card. In this case the model receives
the same expression schema and can return null for purely environmental prose.

See [Chat](../../packages/chat/README.md#reading-character-expressions) for
the extension read path, ranges and tag format.

### Output contract

The template builder configures the output binding and grants the runner
the selected operation. A plain profile uses `finalize` with
`rintawa.output.request@1`. With `characterExpressions` enabled, bind
`publish-expression` with `rintawa.output.expression@1` and
`rintawa.output.receipt@1`, classified as an effect. This operation accepts
`{capture,subject,attribution,text,interrupted}` plus optional `expression`.
The destination guards the capture and publishes the message and cues
atomically. It must reject cues on interrupted messages. Policy checks the
descriptor before any inference. An unsupported operation ends the run.
No automatic retry or downgrade occurs. The stock AI provider keeps JSON
out of progress. Replacement providers must do the same for schema requests.

### Contributing presentation fields

An output-phase context binding may return a contribution with schema
`rintawa.context.expression-hints@1`. Use the normal contribution ID,
revision and provenance. Use the selected subject projection to return
only cues relevant to this turn. An example contribution value follows.

```json
{"schema":"example.tail@1","tags":["ear_twitch"],"fields":{"movement":"tag","speed":"number"}}
```

All three keys are required. Supply up to 64 tag suggestions and 16 fields
of type `tag`, `number` or `boolean`, with at least one tag or field.
Names follow the Chat tag syntax. Schema IDs use a tag followed by `@`
and a positive version of up to nine decimal digits without leading zeros.
Each schema has one contributor per turn. A duplicate declaration fails
its collection under the normal required or optional binding rules.
Hints are bounded descriptive data. They cannot supply prompt instructions
or arbitrary JSON Schema. An example reply fragment follows.

```json
{"extensions":[{"schema":"example.tail@1","name":"movement","value":"wag"},{"schema":"example.tail@1","name":"speed","value":0.8}]}
```

The policy considers up to 16 entries, retaining the first valid value per
declared schema and field. Undeclared or mistyped fields are ignored.
Readers should validate domain ranges locally. Hints and cues expire at the
next speaker selection. Committed cues remain attached to their message.

Run `scripts/execution-roleplay-smoke.mjs` with `RTWKIT_EXPRESSIONS_ONLY=1`
and a template built with `--custom-expression ear_twitch` to exercise
publication and a separate component's guarded read.
