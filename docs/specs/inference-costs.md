# Bounded inference cost

AI Provider owns credentials, transport and saved generation settings. Routing
and dialogue retain the user's configured output limit, including hidden reasoning
where the chosen API counts it. A fixed low routing cap is unsuitable for reasoning
models. No new request fields or persisted settings are introduced.
There is no provider rotation, replay of ambiguous work, or retry loop on quota
failure. Provider failures remain explicit and already committed replies survive.

Model-visible context contains schema and descriptive value. Contribution IDs,
revision/provenance, binding names, capture handles and the mechanically used
context-reference index stay in captured execution state for validation and guards;
they are not repeated to the model. Descriptive values and their subject references
remain intact. Routing and dialogue use the same projection for shared context.
The selected identity and direction appear once in the final response instruction.

Gemini and BotHub are presets over the existing OpenAI-compatible implementation:
https://generativelanguage.googleapis.com/v1beta/openai and
https://bothub.chat/api/v2/openai/v1. They introduce no provider-specific persistence type.
Model discovery and actual inference are separate checks: a public model catalog
cannot establish that an API key has inference access or remaining quota.

Acceptance: private metadata never enters model prompts while narrative values
and selected identity stay intact; configured output limits remain authoritative;
existing separate-speaker streaming, Stop and error preservation checks pass.
Compare original and projected prompts with bounded real-provider probes, recording
HTTP status, quota headers, usage and first-content latency without credentials.
Verify a synthetic two-speaker exchange through the actual Core and UI bridge.
Do not modify the user's World or secrets.

### Rate-limit admission and recovery

A genuine HTTP 429 establishes a per-active-provider/per-connection
monotonic cooldown based on Retry-After delta seconds (1–300s, 5s
fallback). The original request is never automatically replayed. A
new invocation during the cooldown is rejected before key access or
HTTP admission with `provider-cooldown` (known not started), distinct
from the remote response `http-status-429`. Consumers explain that no
new request was sent; after expiry an explicit Continue may generate
from the saved conversation. No account-wide quota or durable retry
queue implied. Tests deliberately attempt premature continuation and
then honor the fixture Retry-After; they must not rely on slow local
preparation for recovery.
