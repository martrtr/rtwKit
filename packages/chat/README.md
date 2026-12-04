# Chat

Chat owns conversation titles/revisions, immutable message bodies, occurrence
relations, and per-message speaker attribution. It does not own a cast. Scenes is
the sole owner of context membership; Character resolves members to native
profiles. The stock Narrator workflow creates or forks a Scene and then attaches
Chat history to the same item. A generic Chat may also exist without a Scene.

The current conversation property is `rintawa.chat.conversation@2`
(`title,lastEntryId,revision`). Attribution `rintawa.chat.attribution@2` stores a
Character UUID and a snapshot of its name. Generated replies may record the
Narrator UUID and configuration revision in `generatedBy`. Renaming a Character
never rewrites historical messages. No roster or role binding is persisted by
Chat, and reading Chat never writes World data.

The owner point remains `rintawa/chat/v1`. `begin-ensure-create` can attach Chat
to an existing Scene item and returns a completed result on an exact repeat.
`begin-ensure-attributed-append` provides an exact repeat for initial openings.
Normal `begin-attributed-append` stores an immutable message and speaker snapshot
atomically with the history link. `begin-fork` copies retained message bodies and
attribution to a new Chat property; the Narrator workflow prepares the new Scene.
Source and capture formats are `rintawa.chat.source@3` and
`rintawa.chat.capture@2`. Every source-window row contains a required nullable
`attribution` with `subject` (actor UUID), `label` (immutable historical name),
and `kind` (`player` or `actor`); null means genuinely unattributed. Attribution
must match the message role. It participates in exact source revalidation.
Capture `subjects` is empty; the current Chat item is
returned in `contextRefs` for scene-cast collection by Character.

Cross-owner scene/profile revalidation occurs in the RP policy before admission;
Chat atomically guards its own history revision and head. No cross-owner atomic
transaction is claimed. Generic Chat operations remain available through explicit
owner ACLs. Old internal participant, card, persona, greeting, and scene-sync
schemas have been removed; old Worlds are unsupported without migration.
