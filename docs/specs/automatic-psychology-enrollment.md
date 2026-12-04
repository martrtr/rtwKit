# Automatic psychology defaults

Status: implemented; focused native/frontend checks and isolated browser
enrollment acceptance passed on 2026-12-01.

A standalone manually created Character has no conversation-scoped Memory
subscription. Default readiness is policy, not a new actor property. New stock
roleplay templates that include Memory explicitly seed Memory's World-owned
`rintawa.memory.enrollment-policy@1` on the configuration root, enabled with
revision 1. Absent policy means off in other compositions or existing Worlds;
the Psychology panel displays it and allows a revision-guarded enable/disable.
Changing policy does not alter already existing subscription settings; this is
not a migration, Character creation hook, or data import.

When enabled, Memory's bounded background reconciliation eventually discovers
each absent pair of selected-conversation UUID and eligible non-player Character
UUID in its effective Scene membership, including newly created or forked
conversations. It reads the selected Chat list/source-state, Scenes
get-context-members, Character get-actors and roleplay workflow get-roles
contracts, not their storage or package identities. Membership revisions and
roles are revalidated before admission; the Character owner confirms identity.
Unavailable/changed reads stop that attempt; the next bounded sweep can recover.
A standalone Character without such membership gets no synthetic conversation.

One Memory-owned transaction `rintawa.memory.enroll-pair@1` validates the
captured enabled policy revision, source identity and unique absent pair against
the pinned Memory snapshot, creates a fresh native subscription, and saves
empty enabled cognition revision 1, narration enabled, automatic enabled
with afterEntryId equal to the captured Chat head, and targetMessages 8.
New pairs also enable bounded recollection extraction in the same joint
analysis call as cognition (no separate per-memory inference). This matches
the explicit scene psychology defaults for newly created pairs. Extraction
and cycle affect remain independently configurable; old pairs are untouched. Subscription lastEntryId is
null: setup performs no inference and no checkpoint advance; later eligible
assistant heads use existing bounded processing (which may process backlog).
There is no hidden synchronous barrier to replies. Strict atomic creation makes
concurrent creation mutually exclusive; unknown outcomes are reconciled by exact
pair readback before a later sweep considers another attempt. No blind retry of
a paid operation. No copied psychology across branches.

An existing pair is always preserved, including disabled state, authored
settings and checkpoint, after profile/scene edits, policy toggles, activation,
restart, departure and rejoin. Membership removal does not delete or rewrite
saved psychology. Explicit per-pair/scene controls remain the user's authority.
Automatic analysis can disclose private cognition to the configured model and
make one paid analysis call per eligible actor/batch, as the panel explains.
Enrollment is eventual while Memory is active and the selected owners available;
there are no new extension-to-extension callbacks, queues or storage access.

Acceptance: atomically create all new defaults only when policy enabled;
duplicate/changed policy creates nothing; manual Character creation without
Scene membership produces no subscription, adding it produces one without
opening Psychology; player excluded, non-Character members ignored; no
inference during initialization, no overwrite of disabled pair or source head;
independent branch; bounded scan recovers from missed notifications/restart.

## Verification

Evidence: `target/test-evidence/npc-default-psychology/`. The native Memory and
narrative policy suites passed 82 tests; bridge/frontend tests passed 69; type,
WASM clippy, template, and fullkit build checks passed. `enrollment-only.json`
records a successful Core/browser fixture: a manually authored standalone NPC
has no artificial subscription, joining creates defaults without opening the
Psychology panel or calling inference, rejoin preserves a paused pair, and a fork
gets independent defaults.

The broader `default-three-burst-attempt2` fixture verified the stock three-reply
cap with exactly three direction and three output requests, then failed in a
later provider-error scenario before any AI request: required
`character-direction.collect` returned `owner-unavailable` on its nested Narrator
role lookup. This is an unresolved broader integration limitation, not a passed
full smoke run; the available diagnostics do not establish its underlying cause
or a causal link to enrollment. Earlier failed fixture assertions/syntax checks
are retained alongside the corrected attempts.
