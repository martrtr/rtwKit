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

Message bodies (`rintawa.chat.message@2`) contain raw Markdown text and an ordered
`attachments` array. An attachment has a UUID `id`, filename `name`, and browser
`AssetRef` `reference`; file bytes remain in Asset Store (up to 512 MiB per file).
A message may contain only attachments (up to 16 files). Append requests and edit replacements
must supply the attachments array, including an empty array for text-only messages.
Markdown supports CommonMark/GFM; saved and streaming messages display unfinished inline formatting while keeping the stored text intact. Local images use `![alt](attachment:<id>)`.
External HTTPS (or explicitly granted local HTTP) images load under the host HTTP policy.
Remote raster images and MP4/WebM embeds share the same cache and permission gate.
Successful remote loads are cached by URL hash in the Chat owner’s local World preferences,
with a bounded index of 128 references to immutable Asset Store bytes. Cached images need
no HTTP request when the World is reopened. Chat loads the bounded URL-hash index alongside the initial transcript so cached media can read the existing asset directly. A bounded channel-local cache also retains recently
shown media object URLs so switching conversations does not reread their bytes. Remote media
uses the host’s 32 MiB response bound (16 MiB if an exact size is unavailable). Ordinary files can be downloaded through the root UI. Automatic image previews are limited to
64 MiB and 64 megapixels; larger originals remain downloadable. Inference receives only message text.

The circular Send button shows estimated window use including the response reserve.
Select the adjacent token count to inspect the loaded conversation, draft, and
World provider limits. After a reply, the inspector also shows the submitted
input estimate and provider-reported input, output, and cache usage when available.
When the previous reply still appears in the conversation and its model and
limits match, the ring projects from that request's measured or estimated input
and the text added since. Otherwise it estimates from the loaded chat. Older
unloaded history, scene data and speaker instructions can change the final count.

Narrator selects the native initial greeting through Chat’s guarded `begin-select-opening`
operation. Chat owns the optional `rintawa.chat.opening@1` marker; the selector is
valid only while the marked initial entry is the sole transcript entry. Switching
creates a fresh immutable message and occurrence atomically without rewriting a
message shared by another branch. Advancement of the chat head closes selection.

The owner point remains `rintawa/chat/v1`. `begin-ensure-create` can attach Chat
to an existing Scene item and returns a completed result on an exact repeat.
`begin-ensure-attributed-append` provides an exact repeat for initial openings.
Normal `begin-attributed-append` stores an immutable message and speaker snapshot
atomically with the history link. `begin-fork` links retained immutable messages, including attachments,
to a new Chat history; the Narrator workflow prepares the new Scene.
Source and capture formats are `rintawa.chat.source@4` and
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
