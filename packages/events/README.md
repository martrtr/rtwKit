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
    {"subject":{"instanceId":"settings","componentId":"backend"},"operations":["subscribe","unsubscribe"]},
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

Each (recipient, source) has one replaceable filter with 1–32 types. The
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
`subscribed` boolean. The component holds up to 256 filters and 256 pending
observations, returning `subscription-limit` or `inbox-full` on overflow.
Both reset on component restart. Controllers must reapply subscriptions.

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
