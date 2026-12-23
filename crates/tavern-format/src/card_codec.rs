//! Character Card V2/V3 JSON/PNG import and compatibility-preserving V2 JSON export.

use std::{collections::BTreeMap, io::Read};

use base64::{
    Engine as _, alphabet,
    engine::{DecodePaddingMode, GeneralPurpose, general_purpose::GeneralPurposeConfig},
};
use flate2::read::ZlibDecoder;
use rintawa_artifacts::{AssetDigest, AssetRef};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::{
    CharacterMetadata, CharacterTemplate, CompatibilityPayload, NarrationHints,
    SessionInitializationHints, TavernCardCompatibility,
};

/// Maximum accepted JSON payload after decoding PNG/base64/zlib carriage layers.
pub const MAX_TAVERN_CARD_BYTES: usize = 4 * 1024 * 1024;
const MAX_PNG_BYTES: usize = 16 * 1024 * 1024;
const MAX_PORTRAIT_SIDE: u32 = 4096;
// Keep the decoded browser cover within 64 MiB even for 16-bit RGBA.
const MAX_PORTRAIT_PIXELS: u64 = 8 * 1024 * 1024;
const CARD_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const TAVERN_PNG_MEDIA_TYPE: &str = "image/png";

/// Tavern V2/V3 import/export failure.
#[derive(Debug, Error)]
pub enum TavernCardError {
    /// Input exceeds the bounded JSON/PNG limits.
    #[error("Tavern card input exceeds package bounds")]
    InputTooLarge,
    /// PNG structure/chunk integrity is invalid.
    #[error("invalid Tavern card PNG: {0}")]
    InvalidPng(&'static str),
    /// No supported Character Card metadata payload exists in the PNG.
    #[error("PNG does not contain a Tavern `chara` or Character Card `ccv3` metadata chunk")]
    MissingPngCardPayload,
    /// Metadata payload is neither supported base64/raw JSON nor bounded zlib data.
    #[error("invalid Tavern card metadata payload")]
    InvalidMetadataPayload,
    /// A portrait reference does not identify the exact extracted artwork bytes.
    #[error("portrait AssetRef does not match the extracted Tavern PNG artwork")]
    PortraitAssetMismatch,
    /// A portrait binding was requested for a source without PNG artwork.
    #[error("Tavern source does not contain PNG artwork")]
    MissingPngArtwork,
    /// JSON syntax is invalid.
    #[error("invalid Tavern V2 JSON: {0}")]
    InvalidJson(#[from] serde_json::Error),
    /// Input is not a Character Card V2 envelope.
    #[error("unsupported Tavern card spec `{0}`")]
    UnsupportedSpec(String),
    /// V2 spec version is not supported by this importer.
    #[error("unsupported Tavern V2 spec version `{0}`")]
    UnsupportedVersion(String),
    /// A required V2 structural field has the wrong JSON type.
    #[error("Tavern V2 field `{field}` must be {expected}")]
    InvalidFieldType {
        /// Dot-separated source field path.
        field: &'static str,
        /// Required JSON type.
        expected: &'static str,
    },
    /// Imported normalized template violates package invariants.
    #[error(transparent)]
    InvalidTemplate(#[from] crate::model::CharacterTemplateError),
}

/// Result type used by Tavern V2 compatibility operations.
pub type TavernCardResult<T> = Result<T, TavernCardError>;

/// Sanitized portrait artwork extracted from a Tavern PNG card.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TavernCardArtwork {
    bytes: Vec<u8>,
}

impl TavernCardArtwork {
    /// Returns the exact sanitized PNG bytes to publish through the generic asset store.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Returns the canonical media type expected for the extracted portrait.
    pub const fn media_type(&self) -> &'static str {
        TAVERN_PNG_MEDIA_TYPE
    }

    fn matches_reference(&self, reference: &AssetRef) -> bool {
        let Ok(size) = u64::try_from(self.bytes.len()) else {
            return false;
        };
        reference.digest == AssetDigest::sha256(&self.bytes)
            && reference.size == size
            && reference.media_type.as_str() == TAVERN_PNG_MEDIA_TYPE
    }
}

/// Transport-decoded Tavern source awaiting semantic Character normalization.
///
/// Separating transport decoding from semantic normalization lets cooperative runtimes
/// perform bounded heavy work across separate task callbacks without changing the
/// normalized Character model or trusting partially decoded data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TavernCardDecodedSource {
    json: Vec<u8>,
    portrait: Option<TavernCardArtwork>,
    fallback: Option<Vec<u8>>,
}

impl TavernCardDecodedSource {
    /// Separates the raw alternate-greetings value from the remaining semantic
    /// input. Cooperative consumers can validate each string and derive their
    /// bounded index in separate callbacks, without first allocating a large
    /// `Value` tree and then cloning its strings into a second vector.
    /// The caller must validate the returned array before accepting the card.
    /// Duplicate object fields retain the same last-value semantics as the
    /// full JSON normalization path. Original transport bytes stay untouched.
    pub fn take_alternate_greetings(&mut self) -> TavernCardResult<Vec<u8>> {
        use serde_json::value::RawValue;
        if let Some(fallback) = self.fallback.take()
            && import_tavern_card_json(&self.json).is_err()
        {
            self.json = fallback;
        }
        let mut root: BTreeMap<String, &RawValue> = serde_json::from_slice(&self.json)?;
        let data = root.get("data").ok_or(TavernCardError::InvalidFieldType {
            field: "data",
            expected: "an object",
        })?;
        let mut data: BTreeMap<String, &RawValue> = serde_json::from_str(data.get())?;
        let alternatives = data
            .remove("alternate_greetings")
            .filter(|raw| raw.get() != "null")
            .map_or_else(|| b"[]".to_vec(), |raw| raw.get().as_bytes().to_vec());
        let data = RawValue::from_string(serde_json::to_string(&data)?)?;
        root.insert("data".into(), &data);
        self.json = serde_json::to_vec(&root)?;
        Ok(alternatives)
    }
}

/// Normalized Tavern import plus optional PNG artwork awaiting generic asset publication.
#[derive(Debug, Clone, PartialEq)]
pub struct TavernCardImport {
    /// Normalized reusable Character content with no fabricated asset references.
    pub template: CharacterTemplate,
    /// Sanitized portrait bytes when the source was a PNG Character Card.
    pub portrait: Option<TavernCardArtwork>,
}

impl TavernCardImport {
    /// Returns the normalized template without binding a portrait asset.
    pub fn into_template(self) -> CharacterTemplate {
        self.template
    }

    /// Binds a Host-issued immutable asset reference to the extracted portrait.
    ///
    /// The reference must identify the exact sanitized PNG bytes returned in
    /// [`Self::portrait`], including digest, size, and canonical media type.
    ///
    /// # Errors
    ///
    /// Returns [`TavernCardError::MissingPngArtwork`] for JSON-only imports or
    /// [`TavernCardError::PortraitAssetMismatch`] for a mismatched asset reference.
    pub fn bind_portrait(mut self, reference: AssetRef) -> TavernCardResult<CharacterTemplate> {
        let artwork = self
            .portrait
            .as_ref()
            .ok_or(TavernCardError::MissingPngArtwork)?;
        if !artwork.matches_reference(&reference) {
            return Err(TavernCardError::PortraitAssetMismatch);
        }
        self.template.assets.portrait = Some(reference);
        self.template.validate()?;
        Ok(self.template)
    }
}

/// Imports Tavern V2/V3 content and preserves bounded PNG artwork for generic asset publication.
///
/// The portrait uses the static image and omits both embedded card payloads.
/// Every scanned chunk is CRC-validated first.
///
/// # Errors
///
/// Returns [`TavernCardError`] for malformed/oversized transport, unsupported card
/// spec/version, typed-field mismatch, or invalid normalized template state.
pub fn import_tavern_card_with_artwork(bytes: &[u8]) -> TavernCardResult<TavernCardImport> {
    normalize_tavern_card_source(decode_tavern_card_source(bytes)?)
}

/// Decodes Tavern JSON/PNG carriage without normalizing Character semantics.
///
/// The returned source contains only bounded, CRC-validated transport data. Call
/// [`normalize_tavern_card_source`] in a later cooperative step to validate and build
/// the normalized [`CharacterTemplate`].
///
/// # Errors
///
/// Returns [`TavernCardError`] for malformed/oversized JSON or PNG transport, invalid
/// PNG CRCs, or unsupported metadata carriage.
pub fn decode_tavern_card_source(bytes: &[u8]) -> TavernCardResult<TavernCardDecodedSource> {
    if bytes.starts_with(PNG_SIGNATURE) {
        extract_png_card(bytes)
    } else {
        Ok(TavernCardDecodedSource {
            json: bounded_json(bytes)?,
            portrait: None,
            fallback: None,
        })
    }
}

/// Normalizes one bounded transport-decoded Tavern source into reusable Character content.
///
/// # Errors
///
/// Returns [`TavernCardError`] when the decoded JSON has an unsupported spec/version,
/// invalid typed fields, or produces a [`CharacterTemplate`] that violates package bounds.
pub fn normalize_tavern_card_source(
    source: TavernCardDecodedSource,
) -> TavernCardResult<TavernCardImport> {
    let template = import_tavern_card_json(&source.json).or_else(|error| {
        source
            .fallback
            .as_deref()
            .map_or(Err(error), import_tavern_card_json)
    })?;
    Ok(TavernCardImport {
        template,
        portrait: source.portrait,
    })
}

/// Imports a Character Card V2/V3 JSON document or a PNG carrying `chara` or `ccv3` metadata.
///
/// PNG reads are bounded and verify every scanned chunk CRC. `tEXt`, `zTXt`, and
/// `iTXt` carriage are accepted. Metadata payloads may be raw JSON, base64(JSON),
/// or the older base64(zlib(JSON)) form.
///
/// # Errors
///
/// Returns [`TavernCardError`] for malformed/oversized transport, unsupported card
/// spec/version, typed-field mismatch, or invalid normalized template state.
pub fn import_tavern_card(bytes: &[u8]) -> TavernCardResult<CharacterTemplate> {
    Ok(import_tavern_card_with_artwork(bytes)?.into_template())
}

fn import_tavern_card_json(json: &[u8]) -> TavernCardResult<CharacterTemplate> {
    if json.len() > MAX_TAVERN_CARD_BYTES {
        return Err(TavernCardError::InputTooLarge);
    }
    let root: Value = serde_json::from_slice(json)?;
    let root = root.as_object().ok_or(TavernCardError::InvalidFieldType {
        field: "$",
        expected: "an object",
    })?;
    let spec = string_required(root, "spec", "spec")?;
    let spec_version = match root.get("spec_version") {
        Some(Value::Number(n)) if spec == "chara_card_v2" && n.as_f64() == Some(2.0) => "2.0",
        Some(Value::Number(n)) if spec == "chara_card_v3" && n.as_f64() == Some(3.0) => "3.0",
        _ => string_required(root, "spec_version", "spec_version")?,
    };
    match spec {
        "chara_card_v2" if spec_version == "2.0" => {}
        "chara_card_v3" if is_supported_v3_version(spec_version) => {}
        "chara_card_v2" | "chara_card_v3" => {
            return Err(TavernCardError::UnsupportedVersion(
                spec_version.to_string(),
            ));
        }
        _ => return Err(TavernCardError::UnsupportedSpec(spec.to_string())),
    }
    let data =
        root.get("data")
            .and_then(Value::as_object)
            .ok_or(TavernCardError::InvalidFieldType {
                field: "data",
                expected: "an object",
            })?;

    let extensions = object_default(data, "extensions", "data.extensions")?;
    let alternate_greetings =
        string_array_default(data, "alternate_greetings", "data.alternate_greetings")?;
    let tags = string_array_default(data, "tags", "data.tags")?;
    let character_book = data
        .get("character_book")
        .filter(|value| !value.is_null())
        .cloned();

    let template = CharacterTemplate {
        name: string_default(data, "name", "data.name")?,
        description: string_default(data, "description", "data.description")?,
        personality: string_default(data, "personality", "data.personality")?,
        narration: NarrationHints {
            scenario: string_default(data, "scenario", "data.scenario")?,
            system_prompt: string_default(data, "system_prompt", "data.system_prompt")?,
            post_history_instructions: string_default(
                data,
                "post_history_instructions",
                "data.post_history_instructions",
            )?,
            message_examples: string_default(data, "mes_example", "data.mes_example")?,
            character_book,
        },
        session: SessionInitializationHints {
            greeting: string_default(data, "first_mes", "data.first_mes")?,
            alternate_greetings,
        },
        metadata: CharacterMetadata {
            creator_notes: string_default(data, "creator_notes", "data.creator_notes")?,
            tags,
            creator: string_default(data, "creator", "data.creator")?,
            character_version: string_default(data, "character_version", "data.character_version")?,
        },
        assets: Default::default(),
        compatibility: CompatibilityPayload {
            tavern_card: Some(TavernCardCompatibility {
                spec_version: spec_version.to_string(),
                top_level_unknown: unknown_fields(root, &["spec", "spec_version", "data"]),
                data_unknown: unknown_fields(
                    data,
                    &[
                        "name",
                        "description",
                        "personality",
                        "scenario",
                        "first_mes",
                        "mes_example",
                        "creator_notes",
                        "system_prompt",
                        "post_history_instructions",
                        "alternate_greetings",
                        "character_book",
                        "tags",
                        "creator",
                        "character_version",
                        "extensions",
                    ],
                ),
                extensions: btree_from_map(&extensions),
            }),
        },
    };
    template.validate()?;
    Ok(template)
}

fn is_supported_v3_version(version: &str) -> bool {
    let Some((major, rest)) = version.split_once('.') else {
        return false;
    };
    major == "3"
        && rest
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum PngCardMetadataKind {
    TavernV2,
    CharacterCardV3,
}

fn extract_png_card(bytes: &[u8]) -> TavernCardResult<TavernCardDecodedSource> {
    if bytes.len() > MAX_PNG_BYTES {
        return Err(TavernCardError::InputTooLarge);
    }
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err(TavernCardError::InvalidPng("invalid PNG signature"));
    }

    let mut cursor = PNG_SIGNATURE.len();
    let mut chunk_index = 0_usize;
    let mut v2 = None;
    let mut v3 = None;
    let mut portrait_fits = false;
    let mut saw_iend = false;
    let mut image_bytes = 0_usize;
    let mut saw_image = false;
    let mut image_ended = false;
    let mut saw_palette = false;
    let mut color_type = 0;
    let mut artwork = PNG_SIGNATURE.to_vec();
    while cursor < bytes.len() {
        let chunk_start = cursor;
        if bytes.len().saturating_sub(cursor) < 12 {
            return Err(TavernCardError::InvalidPng("truncated PNG chunk"));
        }
        let length = u32::from_be_bytes(
            bytes[cursor..cursor + 4]
                .try_into()
                .map_err(|_| TavernCardError::InvalidPng("invalid chunk length"))?,
        ) as usize;
        if length > MAX_PNG_BYTES {
            return Err(TavernCardError::InputTooLarge);
        }
        let chunk_type_start = cursor + 4;
        let data_start = chunk_type_start + 4;
        let data_end = data_start
            .checked_add(length)
            .ok_or(TavernCardError::InvalidPng("chunk length overflow"))?;
        let crc_end = data_end
            .checked_add(4)
            .ok_or(TavernCardError::InvalidPng("chunk CRC overflow"))?;
        if crc_end > bytes.len() {
            return Err(TavernCardError::InvalidPng("truncated PNG chunk data"));
        }
        let chunk_type = &bytes[chunk_type_start..data_start];
        let data = &bytes[data_start..data_end];
        if chunk_index == 0 && (chunk_type != b"IHDR" || data.len() != 13) {
            return Err(TavernCardError::InvalidPng(
                "first PNG chunk must be a 13-byte IHDR",
            ));
        }
        if !chunk_type.iter().all(u8::is_ascii_alphabetic) || chunk_type[2] & 0x20 != 0 {
            return Err(TavernCardError::InvalidPng("invalid PNG chunk type"));
        }
        match chunk_type {
            b"IHDR" => {
                if chunk_index != 0 {
                    return Err(TavernCardError::InvalidPng("duplicate IHDR"));
                }
                portrait_fits = validate_portrait_header(data)?;
                color_type = data[9];
            }
            b"PLTE" => {
                if saw_palette
                    || saw_image
                    || matches!(color_type, 0 | 4)
                    || data.is_empty()
                    || data.len() > 768
                    || !data.len().is_multiple_of(3)
                {
                    return Err(TavernCardError::InvalidPng("invalid PLTE structure"));
                }
                saw_palette = true;
            }
            b"IDAT" => {
                if image_ended || (color_type == 3 && !saw_palette) {
                    return Err(TavernCardError::InvalidPng("invalid IDAT order"));
                }
                saw_image = true;
                image_bytes += data.len();
            }
            b"IEND" => {}
            _ if chunk_type[0].is_ascii_uppercase() => {
                return Err(TavernCardError::InvalidPng(
                    "unsupported critical PNG chunk",
                ));
            }
            _ => {}
        }
        if saw_image && chunk_type != b"IDAT" {
            image_ended = true;
        }
        verify_crc(chunk_type, data, &bytes[data_end..crc_end])?;
        if let Some(kind) = text_chunk_kind(chunk_type, data)? {
            let slot = match kind {
                PngCardMetadataKind::TavernV2 => &mut v2,
                PngCardMetadataKind::CharacterCardV3 => &mut v3,
            };
            *slot = Some((chunk_type, data));
        } else if portrait_fits && portrait_chunk_allowed(chunk_type, data.len()) {
            artwork.extend_from_slice(&bytes[chunk_start..crc_end]);
        }

        cursor = crc_end;
        chunk_index = chunk_index.saturating_add(1);
        if chunk_type == b"IEND" {
            if !data.is_empty() || cursor != bytes.len() {
                return Err(TavernCardError::InvalidPng(
                    "IEND must be empty and terminate the PNG",
                ));
            }
            saw_iend = true;
            break;
        }
    }
    if !saw_iend {
        return Err(TavernCardError::InvalidPng("PNG is missing IEND"));
    }
    if image_bytes == 0 {
        return Err(TavernCardError::InvalidPng("PNG is missing image data"));
    }
    let decode = |(kind, data)| decode_text_chunk(kind, data);
    let (json, fallback) = match (v3.map(decode), v2.map(decode)) {
        (Some(Ok(json)), fallback) => (json, fallback.and_then(Result::ok)),
        (_, Some(Ok(json))) => (json, None),
        (Some(Err(error)), _) | (_, Some(Err(error))) => return Err(error),
        (None, None) => return Err(TavernCardError::MissingPngCardPayload),
    };
    Ok(TavernCardDecodedSource {
        json,
        portrait: portrait_fits.then_some(TavernCardArtwork { bytes: artwork }),
        fallback,
    })
}

/// Check the container header and whether the static portrait is safe to publish.
fn validate_portrait_header(data: &[u8]) -> TavernCardResult<bool> {
    if data.len() != 13 {
        return Err(TavernCardError::InvalidPng("invalid IHDR length"));
    }
    let width = u32::from_be_bytes(data[..4].try_into().unwrap());
    let height = u32::from_be_bytes(data[4..8].try_into().unwrap());
    if width == 0 || height == 0 || width > i32::MAX as u32 || height > i32::MAX as u32 {
        return Err(TavernCardError::InvalidPng("invalid portrait dimensions"));
    }
    let valid_depth = match data[9] {
        0 => matches!(data[8], 1 | 2 | 4 | 8 | 16),
        2 | 4 | 6 => matches!(data[8], 8 | 16),
        3 => matches!(data[8], 1 | 2 | 4 | 8),
        _ => false,
    };
    if !valid_depth || data[10] != 0 || data[11] != 0 || data[12] > 1 {
        return Err(TavernCardError::InvalidPng("unsupported IHDR encoding"));
    }
    Ok(width <= MAX_PORTRAIT_SIDE
        && height <= MAX_PORTRAIT_SIDE
        && u64::from(width) * u64::from(height) <= MAX_PORTRAIT_PIXELS)
}

fn portrait_chunk_allowed(kind: &[u8], length: usize) -> bool {
    matches!(kind, b"IHDR" | b"PLTE" | b"IDAT" | b"IEND" | b"tRNS")
        || (length <= MAX_TAVERN_CARD_BYTES
            && matches!(
                kind,
                b"gAMA" | b"cHRM" | b"sRGB" | b"pHYs" | b"sBIT" | b"bKGD" | b"hIST" | b"tEXt"
            ))
}

fn text_chunk_kind(
    chunk_type: &[u8],
    data: &[u8],
) -> TavernCardResult<Option<PngCardMetadataKind>> {
    if !matches!(chunk_type, b"tEXt" | b"zTXt" | b"iTXt") {
        return Ok(None);
    }
    let keyword = &data[..data
        .iter()
        .position(|&b| b == 0)
        .ok_or(TavernCardError::InvalidPng("malformed PNG text keyword"))?];
    if keyword.eq_ignore_ascii_case(b"chara") {
        Ok(Some(PngCardMetadataKind::TavernV2))
    } else if keyword.eq_ignore_ascii_case(b"ccv3") {
        Ok(Some(PngCardMetadataKind::CharacterCardV3))
    } else {
        Ok(None)
    }
}

fn decode_text_chunk(chunk_type: &[u8], data: &[u8]) -> TavernCardResult<Vec<u8>> {
    let text = after_nul(data)?;
    match chunk_type {
        b"tEXt" => decode_metadata_payload(text),
        b"zTXt" => {
            let bytes = text
                .strip_prefix(&[0])
                .ok_or(TavernCardError::InvalidMetadataPayload)?;
            decode_metadata_payload(&decompress_bounded(bytes, MAX_ENCODED_METADATA_BYTES)?)
        }
        b"iTXt" => {
            let (flags, rest) = text
                .split_at_checked(2)
                .ok_or(TavernCardError::InvalidMetadataPayload)?;
            let bytes = after_nul(after_nul(rest)?)?;
            match flags {
                [0, 0] => decode_metadata_payload(bytes),
                [1, 0] => {
                    decode_metadata_payload(&decompress_bounded(bytes, MAX_ENCODED_METADATA_BYTES)?)
                }
                _ => Err(TavernCardError::InvalidMetadataPayload),
            }
        }
        _ => Err(TavernCardError::InvalidMetadataPayload),
    }
}

fn after_nul(bytes: &[u8]) -> TavernCardResult<&[u8]> {
    let separator = bytes
        .iter()
        .position(|byte| *byte == 0)
        .ok_or(TavernCardError::InvalidPng("malformed iTXt text fields"))?;
    Ok(&bytes[separator + 1..])
}

fn verify_crc(chunk_type: &[u8], data: &[u8], expected: &[u8]) -> TavernCardResult<()> {
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(chunk_type);
    hasher.update(data);
    let actual = hasher.finalize().to_be_bytes();
    if expected != actual {
        return Err(TavernCardError::InvalidPng("PNG chunk CRC mismatch"));
    }
    Ok(())
}

// Outer compressed PNG text can contain base64, whose size exceeds decoded JSON.
const MAX_ENCODED_METADATA_BYTES: usize = MAX_TAVERN_CARD_BYTES.div_ceil(3) * 4 + 64 * 1024;

fn decode_metadata_payload(payload: &[u8]) -> TavernCardResult<Vec<u8>> {
    let payload = trim_json_prefix(payload);
    if payload.starts_with(b"{") {
        return bounded_json(payload);
    }
    if payload.len() > MAX_ENCODED_METADATA_BYTES {
        return Err(TavernCardError::InputTooLarge);
    }
    let compact: Vec<u8> = payload
        .iter()
        .copied()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    let decoded = CARD_BASE64
        .decode(compact)
        .map_err(|_| TavernCardError::InvalidMetadataPayload)?;
    if trim_json_prefix(&decoded).starts_with(b"{") {
        return bounded_json(&decoded);
    }
    bounded_json(&decompress_bounded(&decoded, MAX_TAVERN_CARD_BYTES)?)
}

fn decompress_bounded(bytes: &[u8], maximum: usize) -> TavernCardResult<Vec<u8>> {
    let mut output = Vec::new();
    ZlibDecoder::new(bytes)
        .take(maximum as u64 + 1)
        .read_to_end(&mut output)
        .map_err(|_| TavernCardError::InvalidMetadataPayload)?;
    if output.len() > maximum {
        return Err(TavernCardError::InputTooLarge);
    }
    Ok(output)
}

fn bounded_json(bytes: &[u8]) -> TavernCardResult<Vec<u8>> {
    if bytes.len() > MAX_TAVERN_CARD_BYTES {
        return Err(TavernCardError::InputTooLarge);
    }
    Ok(trim_json_prefix(bytes).to_vec())
}

fn trim_json_prefix(bytes: &[u8]) -> &[u8] {
    let start = bytes.trim_ascii_start();
    start
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(start)
        .trim_ascii_start()
}

fn string_required<'a>(
    object: &'a Map<String, Value>,
    key: &str,
    field: &'static str,
) -> TavernCardResult<&'a str> {
    object
        .get(key)
        .and_then(Value::as_str)
        .ok_or(TavernCardError::InvalidFieldType {
            field,
            expected: "a string",
        })
}

fn string_default(
    object: &Map<String, Value>,
    key: &str,
    field: &'static str,
) -> TavernCardResult<String> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(TavernCardError::InvalidFieldType {
            field,
            expected: "a string",
        }),
    }
}

fn string_array_default(
    object: &Map<String, Value>,
    key: &str,
    field: &'static str,
) -> TavernCardResult<Vec<String>> {
    let Some(value) = object.get(key).filter(|value| !value.is_null()) else {
        return Ok(Vec::new());
    };
    let array = value.as_array().ok_or(TavernCardError::InvalidFieldType {
        field,
        expected: "an array of strings",
    })?;
    array
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .ok_or(TavernCardError::InvalidFieldType {
                    field,
                    expected: "an array of strings",
                })
        })
        .collect()
}

fn object_default(
    object: &Map<String, Value>,
    key: &str,
    field: &'static str,
) -> TavernCardResult<Map<String, Value>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(value)) => Ok(value.clone()),
        Some(_) => Err(TavernCardError::InvalidFieldType {
            field,
            expected: "an object",
        }),
    }
}

fn unknown_fields(object: &Map<String, Value>, known: &[&str]) -> BTreeMap<String, Value> {
    object
        .iter()
        .filter(|(key, _)| !known.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn btree_from_map(values: &Map<String, Value>) -> BTreeMap<String, Value> {
    values
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

#[cfg(test)]
mod cooperative_alternates_tests {
    use super::*;
    #[test]
    fn extraction_keeps_effective_duplicate_field_and_remaining_card_validation() {
        let source=br#"{"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"Original","alternate_greetings":["old"],"alternate_greetings":["new","new",""],"first_mes":"primary"}}"#;
        let mut decoded = decode_tavern_card_source(source).unwrap();
        let raw = decoded.take_alternate_greetings().unwrap();
        assert_eq!(
            serde_json::from_slice::<Vec<String>>(&raw).unwrap(),
            ["new", "new", ""]
        );
        let result = normalize_tavern_card_source(decoded).unwrap();
        assert_eq!(result.template.name, "Original");
        assert_eq!(result.template.session.greeting, "primary");
        assert!(result.template.session.alternate_greetings.is_empty());
        assert_eq!(
            import_tavern_card(source)
                .unwrap()
                .session
                .alternate_greetings,
            ["new", "new", ""]
        );
    }
    #[test]
    fn extraction_preserves_wrong_types_for_cooperative_validation() {
        let source=br#"{"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"Original","alternate_greetings":[true]}}"#;
        let mut decoded = decode_tavern_card_source(source).unwrap();
        assert!(
            serde_json::from_slice::<Vec<String>>(&decoded.take_alternate_greetings().unwrap())
                .is_err()
        );
        assert!(import_tavern_card(source).is_err());
    }
}
