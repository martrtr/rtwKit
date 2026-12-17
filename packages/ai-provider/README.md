# Ai Provider

The same verified AI Provider artifact runs in baseline and Worlds. The baseline
publisher owns the global catalog; each scope has a separate local catalog.
Providers are shared by default. Check **For this World only** or
**For baseline only** when creating a provider to restrict its visibility to
that scope. All copies in the same scope share its local providers. Scope is
fixed at creation. Click a provider card in Home to select it. In a World, the active card has an accent stripe. Click another card to use it in that World, or click the card tagged **Default** to follow future Home changes.

A provider has one saved key selection, shared across every instance that can
see it. The optional API key field works for Ollama too; clearing a selection
disables authentication without deleting saved values. Saved values stay in
the Host credential database; settings receive only write-only metadata and
masked suffixes. The scoped key manager uses explicit `credential-manage`;
backends use the `shared-credential-read` grant. The trusted shared-key picker
still requires `secret-prompt`. When adding a shared provider, you can approve
access here or remember it for this build in Home and all Worlds. Each AI
instance can choose its own model.

Changing the destination rotates the connection identity and requires selecting
a new key. Catalog and credential saves are separate commits; a failed key
save leaves the provider editable. Unconfirmed mutations are reconciled, not
automatically replayed.

Paste an API key to load models before saving. Each AI instance keeps the last
successful list across restarts, so you can search and select a model while
it refreshes or the server is offline. Changing the URL or key, or deleting
the provider, clears its list.

See the [execution protocol](../../crates/execution-contracts/src/protocol.rs) and
[Core API guide](https://github.com/martrtr/rintawa/blob/main/docs/engineering/public-api-guide.md).
The same exact package runs in both scopes.

Psychology processing invokes `generate` over `rintawa/execution-call/v1` on the
selected exact AI backend. Status/cancel/release remain bound to the initiating principal.
Psychology owns disclosure consent, settings, prompt and interpretation; AI Provider
has no psychological state or analysis-specific request fields.

The current neutral `rintawa.inference.text@2` / `rintawa.inference.request@3`
generate request requires nullable `maxOutputTokens` (null uses the active preset or connection ceiling; a number requests a smaller ceiling) and `responseSchema`: null for plain text or a
consumer-owned JSON Schema with an object root and at most 8192 encoded bytes.
For a non-null schema this adapter requests strict `json_schema` response_format
from the configured OpenAI-compatible endpoint. Unsupported schemas or endpoint
rejections fail explicitly, with no retry as prose. The caller receives the accumulated text in
`rintawa.inference.result@1` and validates the completed result. Only plain
text requests emit displayable `text` or `text-delta` progress. Requests with a
response schema keep fragments out of the progress stream, including on recovery. No @1 input reader or migration is retained.

The execution provider offers the read operation `active-preset` to callers
authorized for generation. It returns the active preset and revision, effective
context window and response reserve. A planning consumer can pin that revision
with `presetRevision` on generation. Pass exactly one of inline `messages` or
`messagesResource` containing the encoded JSON message array. The reference is
single-use. The stock provider accepts an HTTP request body up to 8 MiB and a
reply text of up to 44 KiB encoded as a JSON string. Its terminal receipt
includes the applied limits, estimated prompt size, model and optional measured
provider usage. The public `rintawa/inference/context/v1` point accepts
`{"method":"context-meter"}` and returns `contextTokens`, `responseTokens` and
`model` for the instance default. Zero context tokens means unspecified.

Model discovery starts after 700 ms of unchanged draft input, or immediately through Refresh models. Enter a key and choose a model before saving the provider. Typed keys are used transiently for discovery; a key chosen through the native picker can also be used before Save. Model discovery accepts JSON catalogs up to 4 MiB and 4096 records. Model IDs and optional model names, owners and context lengths are retained for search. Sorted, deduplicated choices use a 48 KiB JSON budget, prioritizing IDs over optional metadata; any omitted IDs are counted in the UI. Large cached lists may show fewer choices until the next refresh.

Gemini and BotHub presets use their official OpenAI-compatible endpoints; catalog
availability does not establish inference access or available account quota.
At BotHub's preset endpoint, requests to `deepseek-v4.1-flash` with a limit
of at most 1024 output tokens use `reasoning_effort: none` when thinking
is off. This leaves room for a visible response or structured analysis.
Larger budgets keep the provider's reasoning default.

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
outcomes.

**Generation presets** are a shared library and active selection in Home and
Worlds. A preset can set context and output token limits (up to 2,147,483,647),
sampling values, stop sequences, and an ordered prompt list independently of
the connection. The connection's advanced output and temperature values
remain the defaults when the preset leaves them unspecified. Model discovery's
reported context length is informational, not a guarantee of acceptance.

Import accepts Tavern Chat Completion JSON. It explicitly extracts the
supported preset fields and does not import connection, account, key or
extension metadata. Export writes the sanitized Chat Completion fields.
Temperature, top P, frequency/presence penalties, nonnegative seed and stop
sequences are sent to the generation API. The official OpenRouter endpoint also
receives nonnegative top K, min P, top A and repetition penalty up to 2
([documented parameters](https://openrouter.ai/docs/api_reference/parameters)).
Ollama's [OpenAI-compatible endpoint](https://docs.ollama.com/api/openai-compatibility)
accepts the standard sampling fields and uses `max_tokens`. Other sampler
options are retained for editing/export only. Actual support depends on the
chosen API/model. Streaming defaults to on; turning it off requests a complete
JSON Chat Completions response and displays text once it arrives. The export dialog also provides copyable JSON; downloading uses the existing trusted asset download workflow and requires file import/read permission.

The Text Roleplay template binds the policy's `preset` configuration to the
same provider instance as its `inference` binding. In custom execution profiles,
bind `active-preset` with read effect, input `rintawa.inference.request@3`
and output `rintawa.inference.preset@1` to enable preset prompt assembly.
The generating provider also enforces the effective window and output settings.

The narrative workflow applies enabled plain-text prompts and supported native
sections in order, preserving required identity, latest event and response
constraints. The global order profile (100001), or a single profile, is used.
The ordinary `{{char}}` and `{{user}}` placeholders resolve to the selected
speaker and native player names. Unknown or unresolved macros stay literal and
are reported as unsupported. In-chat prompts (position 1) use message depth and
order for ordinary single-speaker history; group transcripts are compact data
blocks and support only depth zero, after the latest event. Native response
selection and guards remain after depth injections. Other unsupported
markers/injection behavior is reported rather than executed. Import and export
are not a complete Tavern runtime compatibility layer.

**Active preset** starts at **From provider**. The six built-in profiles use the generation settings from [NativeTavern](https://github.com/miaoxworld/NativeTavern/blob/91fef761825c088107a8946b584c9809e80a0978/lib/data/models/ai_preset.dart#L463-L578). Search the list and open **…** beside any named preset to edit, export or delete it. Sampler support depends on the provider, including export-only Mirostat settings.
