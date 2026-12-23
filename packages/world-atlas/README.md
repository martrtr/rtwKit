# World Atlas

World Atlas owns native lore and locations. Its location catalog is available to the generic Scenes extension, which owns contextual membership and can reference locations alongside other World items.

## Location artwork

A location may include a `background` asset reference with `digest`, decimal
string `size` and `mediaType`. Choose a PNG, JPEG or WebP image up to 64 MiB
and 64 megapixels in the location editor. Saving without the reference clears
the artwork. The reference travels with the location in a World export.
Chat uses the first non-archived location with artwork, in current scene
selection order and then membership order.

## Native lore

Each note is an ordinary World object with `rintawa.world-atlas.lore@2`: revision, name, text/plain content AssetRef, primary/secondary keys, enabled, constant, selective, caseSensitive, priority, order, position, scanDepth and tokenBudget. The old inline-body lore schema and its single conversation scope are retired. Native lore is portable; Core does not understand its rules.

The owner provides `begin-create-lore`, `begin-update-lore` and `begin-ensure-native-lore` at `rintawa/world-atlas/v1`. The ensure method accepts `{itemId,lore}` with revision `"1"` and is idempotent only when the same item already has the exact same native record. A different record at that ID fails. World setup may use it for imported lore; the editor uses create/update. A note may be disabled with null content, but enabled notes require a valid text asset. The limit is 1024 notes, including disabled ones. Content is bounded to 64 KiB per entry; larger imported entries require explicit editing or rejection during setup.

For bulk changes, send up to 64 unique `{itemId, expectedRevision, patch}` entries to `begin-edit-lore` with the `begin-update-lore` permission. Each patch sets one field — `mode` (`disabled`, `keyword`, `always`), `keys` or `secondaryKeys`. The separately authorized `begin-remove-lore` takes entries without patches and removes only the lore property. Each batch commits atomically within 64 KiB. Multi-item operations return an empty `itemIds` list.

Selection considers the recent `scanDepth` messages for each note. `constant` matches independently of keys. Otherwise a primary key must match, and `selective` also requires a secondary key. Matching uses literal substrings with the note's case setting. Matches sort by priority descending, insertion order ascending and item ID. The declared `tokenBudget` is enforced using UTF-8 bytes as a conservative token bound; omitted entries are counted and reported. No arbitrary first-N lore limit applies. If the selected native content exceeds the execution contribution budget, the owner fails explicitly before inference. The execution contribution `rintawa.context.lore@1` exposes `beforeCharacter`, `afterCharacter` and source IDs to the policy; revalidation checks the selected source records again before publication.

Search by name or either keyword set, or filter by activation. Translation edits the draft. Save before previewing which notes match a context. Preview uses no AI. Lore is author-approved context, not proof of a character's private knowledge. Regex, recursive scans and source-specific decorators are not interpreted here; external adapters must report those semantics during setup.
