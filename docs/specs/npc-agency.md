# NPC agency and conversation routing

Character owns its identity and traits. Narrator owns the story preset and world
context; its Character represents its own persona, not every other actor.
Scenes remains the authority for membership. No storage or service DTO changes.

Each generated message belongs to one selected participant. An NPC controls its
own speech, actions and reactions. It may attempt to affect another participant,
but cannot decide that participant's response, silence, choices or thoughts.
Third-person description of the selected character is allowed. Narrator controls
world events, surroundings and its own persona; it cannot substitute for an NPC's
answer or invent their voluntary reactions. Player decisions remain the player's.

Direction receives explicit descriptive narrator/actor/player roles. A request
for NPC conversation calls for an actual exchange, including an answer to a
pending NPC question, before a natural pause. Narrator is eligible for its own
relevant beat or direct address, not filler between NPC question and answer.
An explicit latest-speaker/utterance projection helps resolve indirect address
(«ты», «давай») to the interlocutor. A pending interpersonal response takes
precedence over another beat from the same speaker. There is no fixed rotation,
forced minimum reply count or additional critic call.

Narrator preset instructions and examples remain story context for actor outputs,
not system identity instructions for those actors. Narrator's own output retains
its preset instructions. Fixed identity and agency rules take precedence. Follow
the player's requested language, otherwise the latest player's language.

An unavailable execution service/configuration must produce an actionable error,
not a bare code or an automatic repeated generation. Retired Worlds are not
migrated or silently adopted.

Acceptance: prompt tests distinguish actor versus narrator instruction authority;
role facts reach direction; real Ollama with player Март, narrator and manually
created Кая (дерзкая, любит перебивать), Кор (вечно грустная) receives «А теперь
поговорите пожалуйста друг с другом». Inspect the actual attributed transcript
for reciprocal dialogue and agency, then run Continue on the same fresh World.
Record actual timings, results and limitations. Counting messages alone is not
proof of narrative quality.

## Actor-relative transcript projection

The selected subject UUID determines the model's conversation perspective. Prior
assistant entries belonging to that UUID become assistant messages containing the
original prose. Every other participant, including Narrator, stays an externally
attributed user message. Display names never determine ownership. Missing/null
subjects do not imply ownership. Structured source history remains unchanged and
all prompt budgeting uses the resulting messages. This preserves the character's
own conversational voice without teaching it to perform the entire transcript.

Observable checks: identical names with distinct UUIDs remain distinct; switching
selected subject swaps the assistant perspective; unattached entries remain
external; subjective memories are beliefs, not knowledge granted to everyone.

## Model-only direction candidate numbers

The public direction provider still receives and returns canonical subject UUIDs.
Only its private prompt/reply format uses one-based integer candidate numbers:
the candidate table is constructed in exact eligible-subject order, with optional
descriptive labels. The model returns `{"kind":"subject","candidate":1}` or
`{"kind":"end"}`. The owner maps the selected integer to its original UUID,
rejects malformed/out-of-range values and never repairs or guesses a UUID.
Duplicate names cannot change this mapping. Policy budget estimation and the
actual direction provider use the same prompt layout.

## Bounded public conversation bursts

Every explicit player message or Continue starts a fresh bounded execution run.
The stock roleplay template sets the existing policy `maxOutputs` to three
public replies per run. Every committed assistant message counts, including a
Narrator beat; this is not a count of distinct speakers. Direction may end the
run earlier at a natural pause, player decision, or exhausted useful responses;
the player may also Stop. On reaching the cap the policy ends the run without
another direction or generation call. It never automatically starts Continue.
The next explicit Message or Continue starts with a fresh budget. Existing
policy configuration admits one to four replies; no extra counter, persistence
schema, or settings contract is introduced. Time/step budgets and failures may
also end a run early.
