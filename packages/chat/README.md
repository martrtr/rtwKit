# Chat

Chat owns conversation titles/revisions, immutable message bodies, occurrence
relations, and per-message speaker attribution. It does not own a cast. Scenes is
the sole owner of context membership; Character resolves members to native
profiles. The stock Narrator workflow creates or forks a Scene and then attaches
Chat history to the same item. A generic Chat may also exist without a Scene.

Send an empty message to advance the scene. For a saved interrupted reply,
choose **Continue** in its menu. Arrows switch between message variants.
Chat remembers the selected variant for each conversation in the World and
restores the last open conversation after reopening or resetting the layout.
Select the conversation title to open the chat picker. After deleting a message
or truncating the chat, choose **Restore previous messages** in chat settings
to return to the conversation before the change.
**Fork here** creates a separate chat. The scene control mounts a contributed
editor on the left. Use the message menu to bookmark a reply and the header
menu to adjust reading preferences or export the selected conversation as
plain text. The view stores up to 18 bookmark IDs. Load earlier pages to
include older bookmarks in the list.

**Next turn** applies to one send in the current chat. Choosing a character
requests that participant through the narrative policy's `requestedSubject`
field with one output. Eligibility is rechecked by the policy. **No reply**
saves the player's message without starting generation.

**Move to trash** hides the root chat and all its implicit variants. Restore
it from **Choose chat → Trash**. Explicit forks, shared messages, attachments
and Scenes stay intact. Trash is a listing preference for the World, so
existing references and reads still work. The Chat panel submits
`begin-set-trash` with the root `conversationId`, `trashed` boolean and
`expectedTrashRevision` string. The root conversation's optional `trash`
object holds `trashed` and `revision` (initially absent, revision `"0"`).
The System rejects stale changes. Successful moves advance the trash
revision independently of transcript revisions.

The current conversation property is `rintawa.chat.conversation@2`
(`title,lastEntryId,revision`, optional `version`). Attribution `rintawa.chat.attribution@2` stores a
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
Web UI caches downloads under a URL hash scoped to this World and Chat instance.
The host still authorizes HTTP on misses. Chat hands off bounded chunks to the panel and
releases the operation. A cache-only streaming read never starts HTTP. Remote media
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
to a new history. Narrator prepares the Scene. Implicit versions record
`root`, `parent`, `action`, `target` and nullable `alternative` message ID.
`resume` requires an interrupted assistant message at the current head.
Source and capture formats are `rintawa.chat.source@4` and
`rintawa.chat.capture@2`. Every source-window row contains a required nullable
`attribution` with `subject` (actor UUID), `label` (immutable historical name),
and `kind` (`player` or `actor`); null means genuinely unattributed. Attribution
must match the message role. It participates in exact source revalidation.
Execution history pages include each committed row's `entryId` so a policy
can apply observer-specific history boundaries across pages.
Capture `subjects` is empty; the current Chat item is
returned in `contextRefs` for scene-cast collection by Character.

Cross-owner scene/profile revalidation occurs in the RP policy before admission;
Chat atomically guards its own history revision and head. No cross-owner atomic
transaction is claimed. Generic Chat operations remain available through explicit
owner ACLs. Old internal participant, card, persona, greeting, and scene-sync
schemas have been removed; old Worlds are unsupported without migration.

## Reading character expressions

With [structured character replies](../../crates/narrative-policy/README.md#structured-character-expressions)
enabled, Chat commits the optional `rintawa.chat.expression@1` property on
the message item in the same transaction as the assistant text. History,
Markdown rendering and the model transcript keep plain message text. In this
mode Chat waits for publication instead of rendering partial JSON previews.

An extension can observe `rintawa/chat/changed/v1` and read the affected
conversation with `recent`. Use the returned row identifiers and
`message.revision` to query `rintawa/chat/v1` as shown below.

```json
{
  "method": "get-message",
  "conversationId": "c29d7261-84b4-45ef-ac7e-7b6dc94d4c51",
  "entryId": "fb7f111d-3e59-4402-92e3-e469dcffca52",
  "messageId": "88cde0b0-7853-4bed-a79f-46a1ad185b98",
  "expectedRevision": "1"
}
```

The result contains `text`, `attribution` and, when available, a sibling
`expression` object. Use `attribution.actorId` to identify the speaker and
deduplicate notifications by message ID. All expression fields are optional.
For example, `{"text":"Hi","expression":{"custom":["ear_twitch"]}}` needs no
emotion or voice cues. Empty expressions are omitted.

| Field | Meaning |
| --- | --- |
| `emotion`, `intensity` | Emotion tag and strength from 0 to 1 |
| `face` | `expression` and `gaze` tags, `blush` from 0 to 1 |
| `body` | `gesture`, `posture` and `headMovement` tags |
| `attention.target` | Focus of attention, independent of gaze direction |
| `voice` | `style` tag, `rate` and `pitch` multipliers from 0.25 to 4 (1 is normal), `volume` from 0 to 1 |
| `nonverbal` | Vocal cue such as `giggle` or `sigh` |
| `extensions` | Up to 16 unique `{schema,name,value}` entries for contributed fields. Values are tags, numbers or booleans. |
| `custom` | Up to 16 additional tags per reply, deduplicated in first-seen order |

Tags use 1–64 ASCII letters, digits, dots, underscores or hyphens. Map known
tags to local presentation choices. Ignore unknown tags. Never execute tags
as commands or interpret them as paths. These hints apply to one message and
do not modify the character's persistent psychological state.

A `rintawa/ui/context-views/v1` tool accepting `rintawa.chat.entry-ref@1` can pass its supplied message
context identifiers to `get-message`. Only interpret schemas and values
your renderer understands. For example, look up `example.tail@1` and
`speed` together. These are model suggestions, never proof of origin or
permission. Forked occurrences of an immutable message share its cues.
Editing or regenerating creates a different message with no inherited cues.
