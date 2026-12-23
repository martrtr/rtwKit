//! Bounded Tavern V2/V3 JSON and PNG decoding.
//!
//! This library performs no World mutation, Host activation or UI composition.
//! The `tavern_card` API accepts supported V2 and V3 JSON/PNG cards.
//! The original source is preserved separately; V3 asset URI resolution and
//! CHARX containers are outside this codec.

#![forbid(unsafe_code)]
#![warn(missing_docs, rustdoc::broken_intra_doc_links)]

mod card_codec;
mod model;

pub use card_codec::{
    MAX_TAVERN_CARD_BYTES, TavernCardArtwork, TavernCardDecodedSource, TavernCardError,
    TavernCardImport, TavernCardResult, decode_tavern_card_source, import_tavern_card,
    import_tavern_card_with_artwork, normalize_tavern_card_source,
};
pub use model::{
    CharacterAssets, CharacterMetadata, CharacterTemplate, CharacterTemplateError,
    CompatibilityPayload, NarrationHints, SessionInitializationHints, TavernCardCompatibility,
};
