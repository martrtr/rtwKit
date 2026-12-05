# Inline Character editor and profile removal

A card's disclosure opens its own native editor in place. Only one editor is
expanded; New Character remains the same editor in create mode. A confirmed
save updates the card and closes the editor. Portrait thumbnails are clipped
to their fixed square and use cover scaling. Delete is available from the
expanded editor, confirms the exact character, and never deletes history.

`begin-delete-profile {itemId,expectedRevision}` belongs to the selected
Character owner's own UI with the existing profile edit grant
(`begin-update-profile`). It uses the usual bounded operation status/release
protocol. No new foreign write permission or migration. If a roleplay workflow
is selected, read its authoritative get-roles before submitting; reject deletion
of its current player/narrator and fail closed on unavailable/invalid roles.
The stock workflow's role identities are fixed after initialization.

The atomic Character write is revision-guarded removal of its own profile
property, not deletion of the generic World item. This retains foreign
relations, Memory, and committed Chat attribution; Character catalogs and
candidate projection already exclude objects without a Character profile.
No foreign storage access, no cascade or silent reassign. A later intentional
owner ensure at an empty identity follows the native existing ensure contract.
Errors and unknown outcomes are surfaced, not retried automatically.
