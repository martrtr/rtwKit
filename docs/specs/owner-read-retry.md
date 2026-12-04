# Bounded selected-owner read retries

Character context collection/page/revalidation and Memory owner-backed reading
(including automatic enrollment and extraction) depend on pure selected-owner
requests. The host's bounded query can expire before the owner replies during
concurrent activity. A missing reply does not establish a domain error.

The read lifecycle allows at most three attempts per logical request. An
unavailable host admission/poll or an empty response may retry on a subsequent
cooperative tick. Every completed or failed poll retires its original handle;
a transient handle-close failure uses existing deferred retirement. Retrying
does not reset the caller's deadline or cancellation, alter the requested
contract/operation, or override the host's selected-owner pin. A reply payload,
multiple replies, non-transient host rejection, or malformed response is not
retried. Character reports the validated domain error code from negative reply
envelopes; Memory logs it alongside its existing source-unavailable failure.

Only these concrete pure reads use the lifecycle. Inference, owner writes,
World command submissions, and unknown mutation outcomes must not use it.
Existing authorization and revision/revalidation checks remain unchanged.
No persistence or public wire changes.

Acceptance: injected unavailable poll and empty reply retire both handles,
third valid reply succeeds; exhausted attempts and non-transient rejection
terminate. Cancel/deadline retire an in-flight read. A negative domain reply
terminates without admission replay. Run the existing default psychology
multi-burst smoke to check the integrated behavior under concurrent load.

## Browser query admission

A separate failure mode is a *definite pre-admission* host query rejection.
The existing engine WIT guarantees that begin-query, begin-query-to and
begin-query-peer errors dispatch nothing. Web Runtime labels those host errors
`not-started`. The bridge and raw smoke fixture may repeat a begin request up to
three times (50 ms between attempts) only on explicit `not-started` unavailable
or limit-exceeded errors. An RPC timeout or lost acknowledgement is unknown,
not an admission rejection. Neither that failure nor any failure after a
handle was returned permits mutation replay. No transport deadline is extended.
The bridge's signal stops retry admission; a signal after successful admission
stops observation and releases the receiver as before.

Acceptance: inject explicit admission rejection, then admit identical request;
assert at most three attempts. Unknown begin rejection and rejected/lost poll
after admission never trigger a second begin. Exercise broadcast and both
directed begin operations with unchanged target and payload.
