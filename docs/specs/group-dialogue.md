# Scene-backed group dialogue correction

Scenes alone owns membership; Character supplies the eligible native cast. Each
publication is guarded against changes to Chat history, scene membership, roles,
and all required Character/Narrator contributions. Later replies use the owner's
successor capture; no mutation or paid inference is replayed after lost admission.

Stock composition adds a required Character contributor in the existing direction
phase. It supplies all eligible actors' descriptions and personalities, plus player
identity, as descriptive facts, with exact profile/role fingerprints. The selected
output actor receives its own output context and the Narrator preset as descriptive
story context; only Narrator receives that preset as system instructions. Agency
and routing boundaries are defined in [NPC agency](npc-agency.md).
Missing/oversized facts fail explicitly. Existing data is not migrated.

The generic profile admits up to 128 steps (default remains 64); the stock
composition explicitly selects 128. The stock runner's step budget must support the advertised four-output turn,
including all required pre/post-inference validations. This remains a bounded turn;
the direction provider can end early and must never use mechanical rotation.

A completed model analysis with an invalid direction is a known failed analysis,
not an unknown publication. Preserve its completed analysis receipt and report a
partial outcome with the precise code. Lost inference acknowledgement remains
unknown and is never retried. Chat must display the underlying failure code even
for unknown outcomes. The UUID in the existing unknown notice is the conversation,
not evidence of a newly committed message.

Acceptance: actual Core/browser fixture publishes two different actors then ends;
four replies fit the default budget; personality reaches direction; invalid second
analysis retains exactly the first reply and reports a known partial failure;
unknown inference stays unknown. Logs retain commands, source revision, and replies.

## Provider failures and conversational routing

A helper inference must preserve the terminal provider's error code, effect
outcome and receipt, including immediate failed admission. A known HTTP rejection,
truncated output or failed completed request must not become `analysis-failed` /
unknown. Transport acknowledgement loss remains unknown; no automatic replay of
inference or publication. Provider failures are safe to log as codes only, never
prompts, credentials or provider response bodies. Empty failed output must produce
a policy failure, not reject the policy protocol request with `inference-failed`.

Routing follows direct address, unanswered questions, requested reactions and
personality; characters speak independently using the common scene context and
committed preceding replies. End on player decisions or a natural pause. Do not
invent a guaranteed round-robin or copy Soul-of-Waifu's silent PLAYER fallback on
malformed routing. Accept a single JSON code fence as model output formatting;
invalid objects / ineligible identities still fail explicitly.

Acceptance extends to realistic HTTP 429, terminal provider failures, lost
acknowledgement, a token-limit finish and an empty failed inference after the first
publication: preserve the original cause and exactly the known publications;
never replay a paid request. Two manually authored actors (in addition to Narrator)
can address each other over multiple attributed messages in one turn.
