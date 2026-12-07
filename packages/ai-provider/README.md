# Ai Provider

The same verified AI Provider artifact runs in baseline and Worlds. The baseline
publisher owns the global catalog; each scope has a separate local catalog.
Providers are shared by default. Check **For this World only** or
**For baseline only** when creating a provider to restrict its visibility to
that scope. All copies in the same scope share its local providers. Scope is
fixed at creation. A local primary overrides the shared primary in that scope.

A provider has one saved key selection, shared across every instance that can
see it. The optional API key field works for Ollama too; clearing a selection
disables authentication without deleting saved values. Saved values stay in
the Host credential database; settings receive only write-only metadata and
masked suffixes. The scoped key manager uses explicit `credential-manage`;
backends use the `shared-credential-read` grant. The trusted shared-key picker
still requires `secret-prompt`. HTTP permissions and per-instance model choices
remain independent.

Changing the destination rotates the connection identity and requires selecting
a new key. Catalog and credential saves are separate commits; a failed key
save leaves the provider editable. Unconfirmed mutations are reconciled, not
automatically replayed.

For a newly typed API key, model discovery uses that transient value immediately,
before saving the provider or choosing a model. It sends only `GET <base>/models`
under the backend's HTTP permission. Discovery does not save the provider or key;
credential persistence still requires Save provider. Saved-key discovery retains
the exact destination and credential-read checks.

See the [execution protocol](../../crates/execution-contracts/src/protocol.rs) and
[Core API guide](https://github.com/martrtr/rintawa/blob/main/docs/engineering/public-api-guide.md).
The same exact package runs in both scopes.

Psychology processing invokes `generate` over `rintawa/execution-call/v1` on the
selected exact AI backend. Status/cancel/release remain bound to the initiating principal.
Psychology owns disclosure consent, settings, prompt and interpretation; AI Provider
has no psychological state or analysis-specific request fields.

The current neutral `rintawa.inference.text@2` / `rintawa.inference.request@3`
generate request requires nullable `maxOutputTokens` (null uses the saved ceiling; a number requests a smaller ceiling) and `responseSchema`: null for plain text or a
consumer-owned JSON Schema with an object root and at most 8192 encoded bytes.
For a non-null schema this adapter requests strict `json_schema` response_format
from the configured OpenAI-compatible endpoint. Unsupported schemas or endpoint
rejections fail explicitly, with no retry as prose. The output remains
`rintawa.inference.result@1` streamed text; domain consumers are responsible for
strict completed-output validation. No @1 input reader or migration is retained.
See [structured inference](../../docs/specs/structured-inference.md).

Model discovery accepts JSON catalogs up to 4 MiB and 4096 records. Model IDs and optional model names, owners and context lengths are retained for search. Sorted, deduplicated choices use a 48 KiB JSON budget, prioritizing IDs over optional metadata; any omitted IDs are counted in the UI.

Gemini and BotHub presets use their official OpenAI-compatible endpoints; catalog
availability does not establish inference access or available account quota.

Advanced connection settings expose `requestTimeoutSeconds` (1–300, default 90).
This is the total HTTP duration, including streaming, and is captured for each
admitted generation. Execution's total turn budget may expire earlier. Model-list
probes retain their own short read-only timeout; they are not generations.

Generation HTTP 429 applies a short monotonic cooldown to that saved connection
in the active provider instance. Numeric Retry-After seconds are bounded to
1–300 seconds; missing or unsupported values use five seconds. Foreground and
background inference share this admission check. During the cooldown a new
generation is explicitly not submitted, and no automatic retry is scheduled.
Other connections remain independent. This ephemeral state is not a global
cross-World rate limiter or a durable quota counter.

Automatic consumers may use the separately granted `generate-background`
operation. The stock provider limits concurrent background generation per
saved connection and gives recent interactive work a bounded preference.
No preemption or automatic replay of submitted HTTP calls is implied;
`background-deferred` and `provider-cooldown` are explicit zero-admission
outcomes. See [inference scheduling](../../docs/specs/inference-scheduling.md).
