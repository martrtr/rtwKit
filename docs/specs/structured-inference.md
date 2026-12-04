# Structured analysis requests

Status: approved internal contract amendment, 2026-12-01. Memory needs
provider-enforced JSON shape after a completed small-model response returned
malformed nested cognition JSON. Prompt wording and integer target references
remain useful but do not enforce syntax.

- Replace `rintawa.inference.text@1` with `rintawa.inference.text@2`. The
  `generate` operation accepts `rintawa.inference.request@3`: exactly
  `{messages,modelChoice,maxOutputTokens,responseSchema}`. The nullable responseSchema field
  is required: null means ordinary text; a JSON Schema object with root
  `type:"object"` requests structured output. Its serialized size is
  at most 8192 bytes. Existing bounded JSON decoding, message/request
  budgets and ACLs apply. No old request reader, second operation or migration.
- Recovery amendment (2026-12-02): `maxOutputTokens` is required and nullable.
  Null uses the connection's saved output ceiling; an integer 1–8192 requests
  no more than that many completion tokens, further bounded by the saved
  connection ceiling. Invalid values are rejected before HTTP. The neutral
  provider must enforce the effective cap, not recognize a specific consumer.
  Direction requests 256 tokens for its small decision object (prior measured
  output 126 tokens over 13 calls), prose and Memory retain configured cap.
  This reduces the declared generation reserve, not necessarily actual billed
  input tokens or provider quota. Reasoning tokens may count against the cap;
  exhaustion is an explicit failure, never hidden automatic retry. New template
  binds request schema @3; no @2 compatibility reader or World rewrite.
- The consumer owns the schema. The inference provider must apply the
  requested response constraint or explicitly fail; it cannot silently
  ignore it or retry without it. Provider validation checks the root object
  and byte bound, not a new JSON Schema interpreter. The OpenAI-compatible
  adapter sends `response_format:{type:"json_schema",json_schema:{name:"rtwkit_response",strict:true,schema:<provided schema>}}`.
  Null omits the HTTP property. Endpoint/schema dialect or model refusal,
  transport failure, and output limits retain existing failure/outcome/receipt
  semantics. Invalid schema is rejected before HTTP starts.
- Output remains `rintawa.inference.result@1` with the same provisional
  streamed text, status/cancel/release/receipt behavior. The response
  constraint is not an assertion of valid semantics: domain callers still
  strictly decode completed text, validate identities, bounds and revisions,
  and commit only valid results. No repair/fuzzy parsing/retry/extra model call.
  A replaceable provider implements this neutral contract independently of
  any Memory-specific schema or API.
- Memory generates its actual mode's model-only schema (disabled affect and
  cognition null, disabled recollections empty, integer target-table entries,
  zero-based source indices, explicit no-change or replacement). Cycle-only
  analysis uses its existing appraisal shape. Persisted owner DTOs, cognition,
  source and transaction formats do not change. Existing prose and director
  requests send null in this amendment; director model wire is unchanged.
- Acceptance: strict v3 input required, omitted/invalid token limit rejected, effective cap is min(requested, configured); null does not emit HTTP response_format;
  exact structured schema forwarded with strict true; non-object/oversize
  fails before HTTP; mode schemas preserve model-only references and disabled
  branches; malformed successful result cannot bypass domain validators or
  advance Memory checkpoint. Verify with current real provider from new
  template, preserving raw request/output evidence. No unsupported-schema
  fallback, backwards reader, or saved World rewrite.

Provider-reported usage is observable even if a stream later fails, exceeds
output limits, or is cancelled after its usage packet. Such usage is accounting
only, never evidence of a completed reply. Completed and interrupted inference
receipts include optional usage; absent usage remains null. HTTP terminal
telemetry records outcome, model, first-content/elapsed time and reported counts
without request text, keys or fabricated token estimates.
