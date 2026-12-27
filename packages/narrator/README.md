# Narrator and World setup

## Create a story

Start from scratch or drop one [Tavern card](../tavern/README.md) into **Source**.
The editor saves changes automatically. For a generated draft, click the die or
focus it to add a prompt.

- **Analysis** optionally sends card text and your instructions to AI. Review source
  excerpts, edit suggestions and check the objects to create at story start.
  Running analysis again replaces the suggestions.
- **Story → Lorebook** lets you search by name, number or keyword, filter by
  activation and edit entries. **Import limitations** links warnings to affected entries.
- New drafts use the local name and portrait if the profile is available and
  access was granted. Use **Player → Use local profile** to copy them again.
- **Player → Copy from another World** copies the name, portrait, description and
  personality. Identical profiles appear once. Edits stay in the new World.
- **Opening** offers a choice when the card has multiple usable greetings.

Analysis uses up to 24,000 bytes of deduplicated source text and requests up to
1,800 output tokens for 12 objects. Large books may receive partial analysis.
Atlas imports supported lore independently of AI.

## Translation

Use **Translate** beside a text field for its current contents, or **Analysis →
Translate card** for selected sections. Compare the preview before applying.
Card translation clears previous analysis and preserves the original file, names,
keywords, player and custom greeting. Pause and resume while the setup tab stays open.

Set a shared default in **General settings → Translator** or choose a connection
for one translation. **Check** sends “Hello” for translation into Russian and may incur charges.

- Google Translate and Yandex Translate work without keys and may rate-limit requests.
- Google Cloud, Yandex Cloud, DeepL and Microsoft Translator require keys.
  Yandex may need a folder ID and Azure a region. The Host stores keys per server.
- LibreTranslate defaults to `http://127.0.0.1:5000`. Start the server separately.
- **AI Provider** uses the current model unless you choose a dedicated model in
  Translator. Models must preserve placeholders and return ordered JSON arrays.

## Extension contracts

Narrator provides `rintawa.narrator@1` at `rintawa/narrator/v1` and
`rintawa.roleplay.workflow@2` at `rintawa/roleplay/v2`. Both roles use Character
profiles. The storyteller also has `rintawa.narrator.profile@1`.
`rintawa.narrator.world@1` binds roles, premise and initial conversation.
Scenes owns membership and Chat owns history. For a new conversation,
`begin-create` accepts an optional `members` array of up to 510 additional
World object UUIDs. The player is included automatically. New conversations include the narrator
unless `includeNarrator` is false, which also skips the opening. Forks retain scene membership. The world's
`narration` setting (also returned by `get-roles`) defaults to `classic`.
One generation can produce several separate Chat messages for active speakers.
Choose `group` for speaker selection and separate, private generation contexts.
A manual speaker choice restricts that turn to the selected participant.

Sources at `rintawa/world-setup/sources/v1` supply native drafts.
[Discovery enrichers](../../docs/extension-development.md#adding-fields-to-another-extensions-objects)
can add fields such as initial psychology. Setup tracks nested assets for export.
Finalization freezes the draft and reserves IDs. Resume reuses them and verifies
each owner's writes. Ready Worlds allow edits but close source import.

Each World publishes its player with `published-preference-write`. Start a source
World once after updating. The same Narrator build can then read its persona
even while stopped, with `world-session-read` and `published-preference-read`.
No baseline installation is needed.

Build with `bash packages/narrator/build.sh`. Test with `scripts/execution-roleplay-smoke.mjs`.
