# External Events

An optional World component that makes recent observations available to the
selected character on their next narrative turn. A runtime adapter handles the
external protocol and sends JSON queries to `rintawa.events@1`. Publishing does
not start generation, write chat history or directly invoke a model.

## Setup

Build with `bash packages/events/build.sh`. Install the extension as instance
`events` and grant its `backend` the `background-task` permission. Use one owner
per World. The standard owner ACL lives on item
`d855f299-69ac-44a6-85b3-60145af62bdd` under `rintawa.events.admission@1`.
Configure through `rintawa.events.configure-admission@1` or seed the property
when composing a template. Example property data follows.

```json
{
  "revision": "1",
  "entries": [
    {"subject":{"instanceId":"garden","componentId":"sensor"},"operations":["publish"]},
    {"subject":{"instanceId":"settings","componentId":"backend"},"operations":["subscribe","watch","read","unsubscribe"]},
    {"subject":{"instanceId":"execution","componentId":"backend"},"operations":["collect","revalidate"]}
  ]
}
```

Replace the example instance and component IDs with the actual principals.
Access defaults to denied. The owner checks the host-provided caller on each
operation. Only grant subscription management to a trusted controller because it
can manage all recipients. Only grant context access to trusted readers because
they supply the subject projection. Publishers can infer filter matches from
the response. Revoking publish access blocks future writes. Unsubscribe to
also purge queued observations.

## Runtime queries

Send each request to `events/backend` at `rintawa/events/v1`. First subscribe
a character to exact event types from one source.

```json
{
  "op": "subscribe",
  "recipient": "ac1c09a2-e9d4-45de-af86-aa8120dc7bc0",
  "source": "garden",
  "types": ["plant.bloom"],
  "minImportance": 0.5
}
```

Each (controller instance, component, recipient, source) has one replaceable filter with 1–32 types. The
inclusive threshold defaults to zero. Replacing a filter drops pending events
that no longer match. The adapter can then publish an observation.

```json
{
  "op": "publish",
  "event": {
    "type": "plant.bloom",
    "source": "garden",
    "actor": "rose",
    "recipient": "ac1c09a2-e9d4-45de-af86-aa8120dc7bc0",
    "importance": 0.8,
    "payload": {"color": "red"},
    "ttlMs": 60000
  }
}
```

The source must equal the caller's instance ID. Use a canonical character UUID,
a type matching `[A-Za-z0-9._-]{1,64}`, a nonblank actor ID up to 256 bytes,
importance in [0, 1] and a JSON object payload up to 4096 encoded bytes.
Keep secrets out of the payload. Its contents can reach the inference provider.
The optional TTL ranges from 1 to 3600000 milliseconds and defaults to 60000.
Time starts at receipt using the host monotonic clock. Identical events from
the same component within five seconds of the first observation increment
its occurrence count without extending the TTL.

```json
{"op":"unsubscribe","recipient":"ac1c09a2-e9d4-45de-af86-aa8120dc7bc0","source":"garden"}
```

Replies use `{"ok":true,"value":{"status":"accepted"}}` or
`{"ok":false,"error":{"code":"access-denied"}}`. Other publish statuses are
`filtered` and `merged` (includes `count`). Subscription replies contain a
`subscribed` boolean. The component holds up to 256 filters (64 per controller) and 256 pending
observations (128 per source and 64 per recipient), returning `subscription-limit` or `inbox-full` on overflow.
Both reset on component restart. Controllers must reapply subscriptions.

## Independent consumers

Set `context:false` on subscribe for a private watch. This requires `watch`
instead of `subscribe`. A watch alone never sends facts to the model. Another
controller can independently request narrative context for the same source.
Switching modes clears the old backlog for this controller. Narrowing a filter
or unsubscribing removes only this controller's access to excluded events.
A newly installed filter never reads pre-subscription events.

Subscribe returns a decimal string `cursor`. With separate `read` permission,
pass this cursor to read subsequent observations in arrival order.

```json
{"op":"read","source":"garden","recipient":"ac1c09a2-e9d4-45de-af86-aa8120dc7bc0","after":"1"}
```

The value contains up to eight `items` with `event`, publishing `component`,
`occurrences` and `cursor`. Pass the returned top-level `cursor` as the next
`after`. Drain while `more` is true. Omitting `after` starts at the oldest
retained match. Reads are non-destructive. Merging a repeat into an observation
with the same subscribers updates its count in place without a second trigger.
An extension can drive its own game mechanics directly from these pages.
Re-subscribe and reset the cursor on Events restart. This is a short-lived
observation buffer. Important durable changes belong in the domain owner's API.

## Narrative Policy

Append this binding to the Execution profile's bindings.

```json
{
  "key":"events",
  "target":{"instanceId":"events","componentId":"backend","point":"rintawa/execution-call/v1","contract":{"id":"rintawa.events","version":1}},
  "operations":["collect","revalidate"],
  "effect":"read",
  "inputSchema":"rintawa.context.request@1",
  "outputSchema":"rintawa.context.result@1"
}
```

Append this entry to the policy's `config.context`.

```json
{
  "binding":"events","phase":"output","required":false,
  "projection":{"capture":false,"subjects":true,"contextRefs":false,"relatedRefs":false,"history":false},
  "budgetBytes":8192
}
```

An empty subject projection returns no facts. Multiple subjects are rejected.
Reads return up to 32 `rintawa.context.facts@1` contributions ordered by
importance and then newest first. Each text contains JSON with `externalEvent`,
`component` and `occurrences`. Reads leave observations available until expiry.
A partial result reports `complete:false`. For required bindings the policy
rejects partial results and revalidates the captured projection before output.
Changes to the visible set, repeat counts or expiry can invalidate a capture.

## Initiative

Use `scripts/build-roleplay-template.py --events` to include Events and its
optional output binding. Use `--initiative` to include both packages.
Neither option grants a publisher or controller by default. For a trusted
component in the template, `--event-adapter SLOT/COMPONENT` grants all five
Events operations plus Initiative control if installed. For independent
publishers and controllers, configure their individual ACL entries instead.

Initiative provides `rintawa.initiative@1` at `rintawa/initiative/v1`. It needs
background-task, Events subscribe/read/unsubscribe and Execution begin.
Configure the controller's arm/status/disarm permissions in
`rintawa.initiative.admission@1` on the same ACL item. Only arm trusted
controllers. Each run can incur inference cost. No rule starts on installation.

For a Minecraft companion, create the NPC through Character and add it to the
conversation through Scenes. Arm a rule using the actual conversation ID,
character ID and game adapter instance ID.

```json
{
  "method":"arm",
  "plan":{
    "conversationId":"84e755f0-a29e-4459-a540-22602c6a940e",
    "recipient":"ac1c09a2-e9d4-45de-af86-aa8120dc7bc0",
    "event":{"source":"game","types":["minecraft.return"],"minImportance":0.7},
    "cooldownMs":60000,
    "maxRuns":3
  }
}
```

Poll until `phase` is `waiting` before publishing. A successful arm accepts
the rule. The subscription itself is asynchronous.

```json
{"method":"status","conversationId":"84e755f0-a29e-4459-a540-22602c6a940e"}
```

The adapter can now send this observation to Events.

```json
{"op":"publish","event":{"source":"game","recipient":"ac1c09a2-e9d4-45de-af86-aa8120dc7bc0","type":"minecraft.return","actor":"player","importance":0.9,"payload":{"place":"Quartz Village"}}}
```

For a **Desktop Waifu**, use a timer instead of the event field, or combine
both to also greet the user when an adapter reports a return to the desktop.

```json
{"method":"arm","plan":{"conversationId":"84e755f0-a29e-4459-a540-22602c6a940e","recipient":"ac1c09a2-e9d4-45de-af86-aa8120dc7bc0","timer":{"minMs":900000,"maxMs":3600000},"cooldownMs":900000,"maxRuns":2}}
```

The controller can stop future starts. A submitted turn finishes normally.

```json
{"method":"disarm","conversationId":"84e755f0-a29e-4459-a540-22602c6a940e"}
```

- Rules last for this Initiative activation. Up to eight slots, one rule per
  conversation and one event rule per recipient/source pair. The same owner
  can rearm a stopped rule. Status includes `phase`, `remaining`, `completed`
  and `error`, retained for two minutes after stop.
- Set 1–24 runs and 5,000–86,400,000 ms for cooldown and timer bounds.
  A timer samples a new delay on arm and after release. The cooldown applies
  to both triggers. Events are checked roughly once per second while waiting.
  One nonempty page requests one turn. Short-lived observations can expire
  before polling or context collection. The normal optional context budget applies.
- Each turn uses the selected Chat profile and a revision-guarded continuation.
  The optional `requestedSubject` field on `rintawa.narrative.request@1`
  requests an initiative turn for an already eligible speaker. Normal context
  contributors supply the speaker profile, psychology and lore when installed.
  Execution produces at most one public reply. The adapter can read the committed
  entry via Chat. Game actions and write permissions remain with the game adapter.
- A failed operation stops the rule. Check status before rearming, especially
  after an uncertain outcome. The scheduler never repeats an admitted start.

### Host smoke test

Build the current package RTWs including Events, Initiative, Narrative Policy,
Memory, World Atlas and World Discovery into the same artifacts directory.
The smoke test uses a temporary home, a local fixture model and Chat UI as
its trusted adapter. Reserve this grant for the test template.

```sh
python3 scripts/build-roleplay-template.py --artifacts "$RTWKIT_SMOKE_ARTIFACTS" \
  --output "$RTWKIT_SMOKE_ARTIFACTS/Events.rtw" --core "$RINTAWA_BINARY" \
  --initiative --event-adapter chat/ui --memory --world-atlas
RTWKIT_TEMPLATE_FILE=Events.rtw RTWKIT_EVENTS_ONLY=1 node scripts/execution-roleplay-smoke.mjs
```
