# Independent fictional actor state

This is an additive architecture fixture, not a mental-health model. The example
owns a revisioned private note and a baseline fictional stress score for exactly
one authored (observer UUID, conversation UUID) pair. It derives a small reaction
from committed public transcript entries using the existing Output context
projection. It does not read or write Memory, Character, Scenes, or Chat storage,
and it makes no inference requests.

The score is `min(10, baseline + 2 * eventRows)`, where eventRows counts
attributed public player entries containing the literal `[ACTOR_STATE_EVENT]`
once per entry in the bounded captured history. Assistant text does not trigger
the event. This deterministic fold is recomputed on each read; neither score nor
event cursor is persisted, and older events can fall out of the captured window.
Only the explicitly authored baseline/note is durable. Repeated collection does
not add stress or write any data.

## Build and compose

Starting with the stock built artifacts, including the execution portability
descriptor, run from the repository root:

```sh
bash examples/execution-actor-state/build.sh
python3 examples/execution-actor-state/template.py \
  /path/to/TextRoleplay.rtw \
  examples/execution-actor-state/build/actor-state.rtw \
  /path/to/TextRoleplay-actor-state.rtw
```

The recipe creates a new **unpublished** template and adds the artifact, portable
schemas, background-task permission request, explicit execution/backend owner ACL,
profile binding and required selected-subject Output contributor. It never edits
an installed World or stock extension artifact. The stock template may include
Memory: both contributors use independent bindings. The example has no Memory
dependency, migration, registry, privileged writes to stock data, or UI package.
Grant the ordinary template runtime permissions on import.

## Owner authoring

After creating a fresh fixture World and two characters, use the Host's existing
administrative command ingress to create the example's private state. Obtain the
actual actor-state backend owner principal from the World composition/Host,
not from a package-name assertion. The command is
`example.actor-state.configure@1` and its JSON payload is:

```json
{
  "itemId": "c0e36869-031b-4340-9ebf-c85078eb5ef3",
  "expectedRevision": null,
  "config": {
    "revision": "1",
    "observerId": "ACTUAL-ACTOR-UUID",
    "conversationId": "ACTUAL-CONVERSATION-UUID",
    "enabled": true,
    "privateNote": "PRIVATE_ACTOR_STATE_SENTINEL: hesitant around sudden noises",
    "baseline": 3
  }
}
```

Replace the placeholder UUID strings (the owner requires canonical UUIDs). The
fixed item ID is a fixture-owned object. The administrative author chooses the
existing actor and conversation; this minimal fixture does not enumerate/check
their existence via other owners. An update requires the exact current
`expectedRevision` and successor `config.revision`; disable by setting
`enabled:false`. Non-administrative command origin is rejected.

In the browser bridge acceptance harness one may reuse the administrative pattern
from `scripts/multiple-ai-instances-smoke.mjs::configure`: call
`world-sessions.begin-command {worldId,owner,schema,payload:JSON.stringify(payload)}`,
poll `world-sessions.poll-command {handle}` to committed. Terminal polling consumes
the handle; call `world-sessions.close-command` only when abandoning a still-pending
command. Closing an already consumed handle returns `invalid-handle`.

## Contract and acceptance

`example.actor-state@1` serves `rintawa/execution-call/v1` operations
`collect` and `revalidate` as read effects. The owner ACL admits only the
configured execution/backend identity. Its input/output contracts are
`rintawa.context.request@1` and `rintawa.context.result@1`.
The template requests `subjects:true,contextRefs:true,history:true` and no
related refs or capture; collection rejects multiple subjects or non-single
conversation refs and contributes nothing for a different or absent subject,
different conversation, disabled state, or no state. Matching collection uses a
bounded `rintawa.context.facts@1` with one actor source reference.
Revalidation recomputes the exact relevant projection fingerprint from the
current owner revision, IDs, and count and rejects changes. Chat's separate source
guard revalidates public history. There is no cross-owner atomic snapshot.

A read-only contribution is available in the next selected actor prompt without
waiting for a background processing cycle. The fixture deliberately does not
persuade the model to run a counter or place durable writes inside a read.

For real integration, use the roleplay smoke's existing local HTTP fixture and
point it at the new template with `RTWKIT_TEMPLATE_FILE`. Before its group turn
(after `actorId`, `secondActorId`, and `conversationId` are known), author
the above state for `actorId` only; insert `[ACTOR_STATE_EVENT]` once into the
ordinary attributed player message requesting group dialogue. Ensure the fixture
selects both actors and captures every AI payload. Assert:

- Only actor A's output includes `PRIVATE_ACTOR_STATE_SENTINEL` and fictional
  stress score 5/10. Neither B's output nor any public direction request includes
  that sentinel; compare output selected UUID, not display name. In a no-event
  capture score is 3/10.
- Continue/capture again while the same single event remains: score stays 5/10,
  not 7/10 (there is no read-time mutation or replay). Add a second matching
  committed player entry and score becomes 7/10 in the window.
- A different conversation/branch, other actor, or disabled state receives no
  contribution. A stale author revision fails; an updated baseline appears on
  a future fresh capture.
- In a template without this extension/binding, ordinary Chat/Character/Memory
  behavior still works. Existing extension digests are unchanged by composition.
  This isolates additive code ownership rather than merely testing a replacement.

The fixture demonstrates selected-actor prompt isolation in trusted configured
composition, not confidentiality from arbitrary trusted same-World code or
administrators. Keep this contributor in Output only. This is not a live
subscription system, provider registry, automatic state updater, or real-life
psychological diagnosis.
