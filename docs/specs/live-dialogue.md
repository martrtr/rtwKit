# Attributed live dialogue

The narrative policy selects one subject for each publication. Generation sees
an explicit currentResponse identity and a structured public transcript, rather
than assistant messages prefixed with bracketed names. A fixed final turn guard
has precedence over story instructions for identity and output shape: one brief
utterance/action by the selected actor, no identity header, no other participant's
speech, decisions or private thoughts. Narrator contributes world beats without
puppeting other eligible participants. Other actors answer in subsequent calls.
Original stored messages and historical attribution are never rewritten.

Execution remains domain-neutral. Its existing open progress stream adds `kind:
call`, `schema: rintawa.execution.call@1`, `value: {binding,operation}` under the
planned callId. This is observation metadata, not input or authority. It obeys the
existing bounded progress retention/cursors. Direction completion receipts include
`selection` (the existing Selection DTO), including on the one-subject fast path.
The current operation admission budget and profile version are defined in
`execution-time-budget.md`; no migration paths are introduced.

Chat consumes call metadata, direction receipts, inference cumulative `text`
snapshots and output publication receipts using its configured binding keys. It
shows preparation/routing status immediately, then a separate provisional bubble
per inference call with Character-owned display name. Only inference text is
shown; internal routing analysis and prompts remain hidden. Publication receipts
map previews to canonical messageIds; visible history replaces the preview without
duplication. Failure/cancel discards uncommitted previews after rereading history.
A stream is never a committed message until Chat's guarded write succeeds.

The configured total execution deadline remains authoritative. Reserve bounded
cleanup time (up to 10 seconds) for cancellation and receipt reconciliation.
Explicit Stop permits guard reads and final publication of an observed prefix;
those recovery calls are not canceled merely because the run was stopped.
Deadline failure preserves already committed replies and does not start new writes. After canceling a helper inference, observe its terminal
provider result before release: confirmed cancellation retains the provider's
known outcome/receipt; lost acknowledgement remains unknown. Never replay inference
or publication. A slow upstream cannot guarantee instant first text; the UI must
show its current stage while awaiting it.

Acceptance: real Core/Chromium shows a held response prefix before completion,
under the correct Character name; next actor uses a new bubble; committed messages
replace previews exactly once. Two manual actors plus Narrator converse separately;
real-model prompts resist old bracketed, multi-speaker history. Cancel nested
routing and output inference after the first reply without false unknown, preserve
committed history, honor the total deadline and retain genuine unknown writes.

The model may echo an exact own-name header (`[Name]`, `[Name]:`, `Name:`). Remove only that header for preview/canonical output. Ordinary prose is retained. An explicit header for another eligible actor is a `speaker-mismatch`, never silently relabeled or committed.
