# Ai Provider

One optional RTW has two attested roles. In baseline its ordinary backend owns a
non-secret local catalog; the sibling settings component edits it. In a World,
the backend reads the explicitly published catalog with a separate local grant,
uses that instance's World-saved choice, and owns its own HTTP/operation/secret resources.
The baseline role does not generate. Model discovery uses its own HTTP/key-read
approvals, independently of every World.

Settings provides Ollama and OpenAI-compatible templates. Each World instance chooses its
connection and approves its own exact local origin or credential path. Copies of one
verified artifact share World policy data; their exact target checks, Host grants and
operation pools remain separate. Opening settings checks the model list with its
exact backend.
The provider form always shows an optional API key field, including for Ollama.
An empty field uses no authentication; entering or selecting a key enables it.
Clear key disables authentication while retaining the provider’s saved keys.
There is no separate authentication selector. Saving creates a managed secret
named after the provider (`OpenAI`, `OpenAI 2`, etc.) and selects it for the exact
backend. `Use an existing key` lists only that connection's keys, with names,
masked suffixes, selection, editing, deletion and custom-named creation. Saved
values are never returned to settings. New values pass through the settings UI
and authenticated runtime to the selected Host secret backend, never the catalog.
Changing a destination requires selecting credentials for the new connection.
Provider and credential saves are separate commits; a credential failure keeps
the saved provider available for correction without creating it again.

Inline key management requires the settings component's `credential-manage` grant.
Each installed instance owns its backend-slot collections; updating that instance
preserves them. Saved API keys explicitly opt into a four-character suffix hint.
Other secrets disclose no value characters by default. “Choose shared key…” uses
the separate `secret-prompt` grant and trusted Host picker. A shared selected key
is usable here, while editing and deletion remain with its owner. Each World keeps
its own exact backend binding.
The diagnostic may read an explicitly approved credential; no generation occurs. Mutations after unknown acknowledgements
are reconciled through Refresh, never automatically retried.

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

Model discovery accepts JSON catalogs up to 4 MiB and 4096 records. Only model IDs are retained; provider metadata is ignored. Sorted, deduplicated choices use a 48 KiB JSON budget so the complete response fits the transport envelope; any omitted IDs are counted in the UI.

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
