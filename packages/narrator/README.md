# Narrator and World setup

Narrator owns the storyteller configuration and the standard roleplay workflow. The generic execution runner lives in `packages/execution`.

One item N has both `rintawa.character.profile@1` (owned by Character) and `rintawa.narrator.profile@1` (owned by Narrator). The player P uses the same native Character profile. `rintawa.narrator.world@1` on the World service root binds N, P, the initial Chat/Scene C and the story premise. Scenes owns membership; Chat stores immutable messages, speaker snapshots and history. There is no Chat participant cache or special imported Character.

The backend provides `rintawa.narrator@1` at `rintawa/narrator/v1` and `rintawa.roleplay.workflow@2` at `rintawa/roleplay/v2`. Normal New Chat/Fork actions go through the workflow, which prepares a new Scene then asks Chat to create/copy history. Scene copy preserves generic non-Character members too.

The stock template seeds an explicit `draft` setup marker. The setup UI offers custom authoring or a discovered source at `rintawa/world-setup/sources/v1`, then Narrator, story/lore, player and opening editors. Sources convert into native text/JSON assets; gameplay never rereads the external card. Each Character editor consumes the Character owner's field descriptor.

Setup retains an explicit dependency closure of its JSON draft assets in native property data, so portable exports include nested opening/lore text assets. AssetRefs use the existing `browser-v1` serialization declaration. The UI reads a bounded setup summary.

Use the die in the custom story, new Character or new location editor to generate an editable draft. Hover or focus to enter a prompt, then press Enter or click the die. Leave the prompt empty for a surprise.

After importing a card, open **Analysis → Translate card**. Select languages and which sections to send. Use **Pause** and **Resume** to continue from the last completed passage. If a provider hits its quota, you can resume when it becomes available. Progress is kept while the story setup tab is open. Compare the original and translated passages before applying them. Applying replaces the selected draft text and clears the previous analysis. It keeps the original card, names, trigger keys, player and custom greeting intact. Run analysis after translation to use the translated source.

In **General settings → Translator**, add a connection and choose a default shared across Worlds. When saving a new destination, you can approve access for this build across Worlds. Configured local servers without reusable access are included in the normal World creation review. **Check** sends “Hello” for translation into Russian, which can incur provider charges. Select a different connection in the card dialog without changing the default. API keys live in the host credential store. Changing server address requires a new key binding.

- **Google Translate** and **Yandex Translate** are included and use public service endpoints without an account or API key. These endpoints can impose rate limits or change without notice.
- **Yandex Cloud**, **Google Cloud Translation Basic**, **DeepL Free / Pro** and **Microsoft Translator** use API keys. Supply a Yandex folder ID or Azure region if your account requires it.
- **LibreTranslate** accepts an optional key. The initial address is `http://127.0.0.1:5000`. Run the server separately.
- **AI Provider** uses the current model by default. To select a dedicated translation model, add a shared connection in **Settings → AI Provider** (including Ollama or LM Studio), then edit the **AI Provider** row in Translator or select it through **Add connection**. Selecting a connection shows its cached models and refreshes the list. You can also refresh manually or enter a model ID. Saving this choice affects AI translation across Worlds. Models must return ordered JSON arrays and preserve placeholders. Requests already sent may incur charges.

After importing a card, **Analysis** offers one optional request to the selected AI provider. Hover or focus the analysis button to specify which objects to include or how to adapt them. These instructions apply to the suggestions and their extension fields. The imported source text stays unchanged. Review the proposed objects, expand the source excerpts, edit descriptions and select which objects should exist in the opening scene. Starting the story creates the checked objects through their owning extensions. Repeating analysis replaces the suggestions. Importing another card clears them.

Extensions can contribute editable fields to matching objects via [discovery enrichers](../../docs/extension-development.md#adding-fields-to-another-extensions-objects). Psychology uses this for the initial Character state.

The request uses the card name, selected opening, description, personality, scenario and enabled lore texts in order, deduplicated by asset digest. It sends up to 24,000 bytes of source and requests up to 1,800 output tokens for 12 objects. Large books receive a partial analysis. All supported lore entries are imported separately through Atlas, even when analysis is skipped.

The setup editor saves changes automatically after a short pause and flushes
pending edits before advancing or starting the story. The opening selector is
shown when an imported story has multiple usable greetings.

In the Player step, **Copy from another World** lists player personas published
by the shared Narrator library, including published personas from stopped
Worlds. Identical profiles appear together. The new World gets its own Character
with a copy of the selected name, description, personality and portrait.

Like AI Provider, the library requires the matching Narrator artifact in the
Host baseline. The stock launcher adds it in new profiles. Existing profiles
can select the same Narrator RTW in the Host baseline and grant `background-task`
to its UI component, which declines to display a tab at the Host level. The World Narrator
requires the reviewed `world-session-read`, `published-preference-read` and
`published-preference-write` grants. A prior World appears once its updated
Narrator has published the player persona.

Setup proceeds `draft -> finalizing -> ready`. Finalizing freezes a validated draft and reserves object/message/lore IDs once. Native owner ensure operations are exact and idempotent. Resume repeats those operations with the same IDs, verifies owner reads and publishes a chosen opening once. A partial failure keeps the World non-ready. New roleplay conversations seed the first usable non-group native opening; Chat can request another opening only until its initial greeting is followed by another message. This is recovery of the current format, not migration. Owner commits are separate; no cross-owner atomic snapshot is promised.

Ready permanently closes source import and reapplication in the backend and UI. Native profiles, instructions and lore remain editable. Unknown old Worlds are unsupported; there are no converters, compatibility readers or automatic data deletion.

Narrator context contributes native instructions, post-history directives, examples and story premise. Its capture revalidates its World/profile and the Character names it consumed. Candidate membership comes from Character through Scenes, independently from Chat history, and is revalidated before inference and publication.

Build: `bash packages/narrator/build.sh`. Integration: `scripts/execution-roleplay-smoke.mjs` with a real Core and freshly built artifacts.
