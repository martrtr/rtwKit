//! Converts a validated external card into a draft for the native World owners.
use rintawa_tavern_format::{CharacterTemplate, TavernCardImport};
use serde_json::{Value, json};

pub struct Upload {
    pub path: Vec<String>,
    pub bytes: Vec<u8>,
    pub media_type: &'static str,
}

pub struct Prepared {
    pub draft: Value,
    pub uploads: Vec<Upload>,
}

#[derive(Default)]
struct ImportReport {
    entries: Vec<String>,
    seen: std::collections::HashSet<String>,
}
impl ImportReport {
    fn push(&mut self, mut item: String) {
        if self.entries.len() >= 1024 {
            return;
        }
        item.truncate(item.floor_char_boundary(item.len().min(512)));
        if self.seen.insert(item.clone()) {
            if self.entries.len() == 1023 {
                self.entries.push(
                    "Additional import limitations are recorded in the original card.".into(),
                );
            } else {
                self.entries.push(item);
            }
        }
    }
}

fn native_text(value: &str, path: &str, unsupported: &mut ImportReport) -> String {
    let mut out = String::with_capacity(value.len());
    let mut remaining = value;
    while let Some(start) = remaining.find("{{") {
        out.push_str(&remaining[..start]);
        let after = &remaining[start + 2..];
        let Some(end) = after.find("}}") else {
            unsupported.push(format!("{path}:unterminated-macro"));
            out.push_str(&remaining[start..]);
            return out;
        };
        let token = &after[..end];
        match token.trim().to_ascii_lowercase().as_str() {
            "char" => out.push_str("{{narrator.name}}"),
            "user" => out.push_str("{{player.name}}"),
            "original" => out.push_str("{{defaults}}"),
            _ => {
                unsupported.push(format!("{path}:{{{{{}}}}}", truncate_utf8(token, 400)));
                out.push_str(&remaining[start..start + 2 + end + 2]);
            }
        }
        remaining = &after[end + 2..];
    }
    out.push_str(remaining);
    out
}
fn text(
    uploads: &mut Vec<Upload>,
    unsupported: &mut ImportReport,
    path: &[&str],
    value: &str,
) -> Value {
    if value.is_empty() {
        Value::Null
    } else {
        let path_label = path.join(".");
        let native = native_text(value, &path_label, unsupported);
        uploads.push(Upload {
            path: path.iter().map(|s| (*s).to_owned()).collect(),
            bytes: native.into_bytes(),
            media_type: "text/plain",
        });
        Value::Null
    }
}

fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key).filter(|value| !value.is_null())
}

fn optional_bool(v: &Value, key: &str, default: bool) -> Result<bool, &'static str> {
    field(v, key).map_or(Ok(default), |value| value.as_bool().ok_or("invalid-lore"))
}

fn optional_object(v: &Value, key: &str) -> Result<bool, &'static str> {
    field(v, key).map_or(Ok(false), |value| {
        value
            .as_object()
            .map(|map| !map.is_empty())
            .ok_or("invalid-lore")
    })
}

fn lore_keys(
    row: &Value,
    key: &str,
    path: &str,
    unsupported: &mut ImportReport,
) -> Result<Vec<String>, &'static str> {
    let Some(value) = field(row, key) else {
        return Ok(vec![]);
    };
    let mut keys = Vec::new();
    let mut limited = false;
    for value in value.as_array().ok_or("invalid-lore")? {
        let term = value.as_str().ok_or("invalid-lore")?;
        if term.trim().is_empty() {
            continue;
        }
        if keys.len() == 32 || term.len() > 256 {
            limited = true;
        } else {
            keys.push(term.to_owned());
        }
    }
    if limited {
        unsupported.push(format!("{path}.{key}:limit"));
    }
    Ok(keys)
}

fn lore_number(
    object: &Value,
    key: &str,
    default: i64,
    min: i64,
    max: i64,
    path: &str,
    unsupported: &mut ImportReport,
) -> Result<i64, &'static str> {
    let Some(value) = field(object, key) else {
        return Ok(default);
    };
    let value = value.as_f64().ok_or("invalid-lore")?;
    let fitted = value.trunc().clamp(min as f64, max as f64);
    if fitted != value {
        unsupported.push(format!("{path}.{key}:adjusted"));
    }
    Ok(fitted as i64)
}

fn lore_position(row: &Value, path: &str, unsupported: &mut ImportReport) -> &'static str {
    let position = field(row, "position");
    let portable = match position {
        Some(v) if v == "before_char" || v == "0" || v.as_f64() == Some(0.0) => "before-character",
        Some(v) if v == "after_char" || v == "1" || v.as_f64() == Some(1.0) || v == "" => {
            "after-character"
        }
        None => "after-character",
        _ => {
            unsupported.push(format!("{path}.position"));
            "after-character"
        }
    };
    match field(&row["extensions"], "position") {
        Some(v) if v == "0" || v.as_f64() == Some(0.0) => "before-character",
        Some(v) if v == "1" || v.as_f64() == Some(1.0) => "after-character",
        _ => portable,
    }
}

fn truncate_utf8(value: &str, max_bytes: usize) -> &str {
    &value[..value.floor_char_boundary(value.len().min(max_bytes))]
}

fn v3_unknown(template: &CharacterTemplate, field: &str) -> Option<Value> {
    template
        .compatibility
        .tavern_card
        .as_ref()?
        .data_unknown
        .get(field)
        .cloned()
}
fn lore(
    template: &CharacterTemplate,
    uploads: &mut Vec<Upload>,
    unsupported: &mut ImportReport,
) -> Result<Vec<Value>, &'static str> {
    let Some(book) = template.narration.character_book.as_ref() else {
        return Ok(vec![]);
    };
    let rows = book
        .get("entries")
        .and_then(Value::as_array)
        .ok_or("invalid-lore")?;
    let path = "character_book";
    if rows.len() > 1024 {
        unsupported.push(format!("{path}.entries:limit"));
    }
    let scan = lore_number(book, "scan_depth", 2, 0, 256, path, unsupported)?;
    let budget = lore_number(book, "token_budget", 2048, 0, 65536, path, unsupported)?;
    if budget == 0 {
        unsupported.push("character_book.zero-token-budget".into());
    }
    if optional_bool(book, "recursive_scanning", false)? {
        unsupported.push("character_book.recursive_scanning".into());
    }
    if optional_object(book, "extensions")? {
        unsupported.push("character_book.extensions".into());
    }
    let mut result = Vec::with_capacity(rows.len().min(1024));
    for (index, row) in rows.iter().take(1024).enumerate() {
        if !row.is_object() {
            return Err("invalid-lore");
        }
        // The native identity is positional. Source IDs (numeric or textual)
        // stay in the original and never decide whether a lore entry can load.
        let path = format!("character_book.entries[{index}]");
        let content = field(row, "content").map_or(Ok(""), |v| v.as_str().ok_or("invalid-lore"))?;
        let keys = lore_keys(row, "keys", &path, unsupported)?;
        let secondary = lore_keys(row, "secondary_keys", &path, unsupported)?;
        let default_name = format!("Entry {}", index + 1);
        let name = ["name", "comment"]
            .into_iter()
            .find_map(|key| row[key].as_str().filter(|name| !name.trim().is_empty()))
            .unwrap_or(&default_name);
        let short_name = truncate_utf8(name, 256);
        if short_name != name {
            unsupported.push(format!("{path}.name:limit"));
        }
        let priority = lore_number(row, "priority", 0, -10000, 10000, &path, unsupported)?;
        let order = lore_number(
            row,
            "insertion_order",
            index as i64,
            -1000000,
            1000000,
            &path,
            unsupported,
        )?;
        let position = lore_position(row, &path, unsupported);
        let native = native_text(content, &format!("{path}.content"), unsupported);
        let fits = native.len() <= 65536;
        if !fits {
            unsupported.push(format!("{path}.content:limit"));
        }
        let enabled = optional_bool(row, "enabled", true)? && !native.is_empty() && fits;
        let entry = json!({
            "id":index.to_string(),"name":short_name,
            "content":null,"keys":keys,"secondaryKeys":secondary,
            "enabled":enabled,"constant":optional_bool(row,"constant",false)?,
            "selective":optional_bool(row,"selective",false)?,"caseSensitive":optional_bool(row,"case_sensitive",false)?,
            "priority":priority,"order":order,
            "position":position,"scanDepth":scan,"tokenBudget":budget
        });
        if fits && !native.is_empty() {
            if content
                .lines()
                .any(|line| line.trim_start().starts_with("@@"))
            {
                unsupported.push(format!("{path}.decorators"));
            }
            uploads.push(Upload {
                path: vec!["lore".to_owned(), index.to_string(), "content".to_owned()],
                bytes: native.into_bytes(),
                media_type: "text/plain",
            });
        }
        if optional_object(row, "extensions")? {
            unsupported.push(format!("{path}.extensions"));
        }
        if optional_bool(row, "use_regex", false)? {
            unsupported.push(format!("{path}.use_regex"));
        }
        result.push(entry);
    }
    Ok(result)
}

pub fn prepare(imported: TavernCardImport, original: Vec<u8>) -> Result<Prepared, &'static str> {
    let t = &imported.template;
    let mut uploads = vec![];
    let mut unsupported = ImportReport::default();
    let description = text(
        &mut uploads,
        &mut unsupported,
        &["narrator", "description"],
        &t.description,
    );
    let personality = text(
        &mut uploads,
        &mut unsupported,
        &["narrator", "personality"],
        &t.personality,
    );
    let instructions = text(
        &mut uploads,
        &mut unsupported,
        &["narrator", "instructions"],
        &t.narration.system_prompt,
    );
    let post = text(
        &mut uploads,
        &mut unsupported,
        &["narrator", "postHistoryInstructions"],
        &t.narration.post_history_instructions,
    );
    let examples = text(
        &mut uploads,
        &mut unsupported,
        &["narrator", "dialogueExamples"],
        &t.narration.message_examples,
    );
    let scenario = text(
        &mut uploads,
        &mut unsupported,
        &["scenario"],
        &t.narration.scenario,
    );
    let mut openings = vec![];
    openings.push(json!({"id":"primary","text":text(&mut uploads,&mut unsupported,&["openings","0","text"],&t.session.greeting),"groupOnly":false}));
    if t.session.alternate_greetings.len() >= 1024 {
        unsupported.push("alternate_greetings:limit".into());
    }
    for (i, g) in t.session.alternate_greetings.iter().take(1023).enumerate() {
        openings.push(json!({"id":format!("alternate:{i}"),"text":text(&mut uploads,&mut unsupported,&["openings",&(i+1).to_string(),"text"],g),"groupOnly":false}));
    }
    if let Some(group) = v3_unknown(t, "group_only_greetings").filter(|value| !value.is_null()) {
        let arr = group.as_array().ok_or("invalid-card")?;
        let available = 1024 - openings.len();
        if arr.len() > available {
            unsupported.push("group_only_greetings:limit".into());
        }
        for (i, g) in arr.iter().take(available).enumerate() {
            let s = g.as_str().ok_or("invalid-card")?;
            let idx = openings.len();
            openings.push(json!({"id":format!("group:{i}"),"text":text(&mut uploads,&mut unsupported,&["openings",&idx.to_string(),"text"],s),"groupOnly":true}));
        }
    }
    let book = lore(t, &mut uploads, &mut unsupported)?;
    let nickname = v3_unknown(t, "nickname")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let prompt_name = truncate_utf8(&nickname, 512);
    if prompt_name != nickname {
        unsupported.push("nickname:limit".into());
    }
    if let Some(assets) = v3_unknown(t, "assets")
        && !assets.as_array().is_some_and(Vec::is_empty)
    {
        unsupported.push("assets".into());
    }
    for field in ["extensions", "depth_prompt"] {
        if v3_unknown(t, field).is_some() {
            unsupported.push(field.into());
        }
    }
    if let Some(compat) = t.compatibility.tavern_card.as_ref() {
        if !compat.extensions.is_empty() {
            unsupported.push("extensions".into());
        }
        for key in compat.data_unknown.keys() {
            if ![
                "nickname",
                "group_only_greetings",
                "assets",
                "creator_notes_multilingual",
                "source",
                "creation_date",
                "modification_date",
                "depth_prompt",
            ]
            .contains(&key.as_str())
            {
                unsupported.push(format!("data.{key}"));
            }
        }
    }
    if uploads
        .iter()
        .any(|upload| upload.media_type == "text/plain" && upload.bytes.len() > 4 * 1024 * 1024)
    {
        return Err("source-too-large");
    }
    let media_type = if original.starts_with(b"\x89PNG\r\n\x1a\n") {
        if imported.portrait.is_none() {
            unsupported.push("portrait:dimensions".into());
        }
        "image/png"
    } else {
        "application/json"
    };
    uploads.push(Upload {
        path: vec!["source".into(), "original".into()],
        bytes: original,
        media_type,
    });
    if let Some(portrait) = imported.portrait {
        uploads.push(Upload {
            path: vec!["narrator".into(), "portrait".into()],
            bytes: portrait.bytes().to_vec(),
            media_type: "image/png",
        });
    }
    let version = t
        .compatibility
        .tavern_card
        .as_ref()
        .map(|c| c.spec_version.clone())
        .unwrap_or_default();
    let format = if version.starts_with('3') {
        "chara_card_v3"
    } else {
        "chara_card_v2"
    };
    let mut source = json!({"format":format,"version":version,"original":null});
    // Reserve space for the final original asset reference and only project
    // display metadata that fits the Narrator source property. Full values
    // are always available in the immutable original.
    let mut metadata_bytes = 0;
    for (key, value) in [
        ("creator", json!(t.metadata.creator)),
        ("creatorNotes", json!(t.metadata.creator_notes)),
        (
            "creatorNotesMultilingual",
            v3_unknown(t, "creator_notes_multilingual")
                .filter(|v| {
                    v.as_object()
                        .is_some_and(|m| m.values().all(Value::is_string))
                })
                .unwrap_or(Value::Null),
        ),
        (
            "sourceLines",
            v3_unknown(t, "source")
                .filter(|v| v.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
                .unwrap_or(Value::Null),
        ),
        (
            "creationDate",
            v3_unknown(t, "creation_date")
                .filter(Value::is_number)
                .unwrap_or(Value::Null),
        ),
        (
            "modificationDate",
            v3_unknown(t, "modification_date")
                .filter(Value::is_number)
                .unwrap_or(Value::Null),
        ),
        ("tags", json!(t.metadata.tags)),
        ("characterVersion", json!(t.metadata.character_version)),
    ] {
        let cost = value.to_string().len() + key.len() + 4;
        if metadata_bytes + cost <= 31 * 1024 {
            source[key] = value;
            metadata_bytes += cost;
        } else {
            unsupported.push(format!("source.{key}:limit"));
        }
    }
    let unsupported = unsupported.entries;
    let draft = json!({
        "narrator":{"name":t.name,"description":description,"personality":personality,"portrait":null,"promptName":prompt_name,
            "instructions":instructions,"postHistoryInstructions":post,"dialogueExamples":examples},
        "scenario":scenario,"openings":openings,"lore":book,"source":source,
        "report":{"unsupported":unsupported,"requiresReview":!unsupported.is_empty()}
    });
    Ok(Prepared { draft, uploads })
}

pub fn set_path(root: &mut Value, path: &[String], value: Value) -> Result<(), &'static str> {
    let mut current = root;
    for part in &path[..path.len() - 1] {
        current = if let Ok(i) = part.parse::<usize>() {
            current.get_mut(i)
        } else {
            current.get_mut(part)
        }
        .ok_or("invalid-draft")?;
    }
    let last = path.last().ok_or("invalid-draft")?;
    current = if let Ok(i) = last.parse::<usize>() {
        current.get_mut(i)
    } else {
        current.get_mut(last)
    }
    .ok_or("invalid-draft")?;
    *current = value;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rintawa_tavern_format::import_tavern_card_with_artwork;
    fn card(data: Value, version: &str) -> Prepared {
        let spec = if version.starts_with('3') {
            "chara_card_v3"
        } else {
            "chara_card_v2"
        };
        let bytes =
            serde_json::to_vec(&json!({"spec":spec,"spec_version":version,"data":data})).unwrap();
        prepare(import_tavern_card_with_artwork(&bytes).unwrap(), bytes).unwrap()
    }
    #[test]
    fn story_and_companion_cards_share_one_narrator_draft() {
        for description in [
            "A city and an omniscient guide",
            "A single virtual companion",
        ] {
            let p = card(
                json!({"name":"Guide","description":description,"scenario":"The port is closed","first_mes":"Welcome, {{user}}"}),
                "2.0",
            );
            assert_eq!(p.draft["narrator"]["name"], "Guide");
            assert!(p.draft.get("characters").is_none());
            assert!(
                p.uploads
                    .iter()
                    .any(|u| u.path == ["scenario"] && u.bytes == b"The port is closed")
            );
            assert!(
                p.uploads.iter().any(|u| u.path == ["openings", "0", "text"]
                    && u.bytes == b"Welcome, {{player.name}}")
            );
            assert!(p.uploads.iter().any(|u| u.path == ["source", "original"]));
        }
    }
    #[test]
    fn v3_alias_and_group_greetings_are_explicit() {
        let p = card(
            json!({"name":"A","nickname":"B","group_only_greetings":["Group hello"]}),
            "3.0",
        );
        assert_eq!(p.draft["narrator"]["name"], "A");
        assert_eq!(p.draft["narrator"]["promptName"], "B");
        assert_eq!(p.draft["openings"][1]["groupOnly"], true);
        assert_eq!(p.draft["report"]["requiresReview"], false);
    }
    #[test]
    fn lore_preserves_supported_conditions_and_flags_recursion() {
        let p = card(
            json!({"name":"A","character_book":{"name":"Lore","description":"","scan_depth":4,"token_budget":100,"recursive_scanning":true,"extensions":{},"entries":[{"keys":["castle"],"content":"Royal court","extensions":{},"enabled":true,"insertion_order":2,"case_sensitive":true,"name":"Court","priority":3,"id":9,"comment":"","selective":true,"secondary_keys":["king"],"constant":false,"position":"before_char"}]}}),
            "2.0",
        );
        assert_eq!(p.draft["lore"][0]["position"], "before-character");
        assert_eq!(p.draft["lore"][0]["secondaryKeys"][0], "king");
        assert_eq!(p.draft["report"]["requiresReview"], true);
        assert!(
            p.uploads
                .iter()
                .any(|u| u.path == ["lore", "0", "content"] && u.bytes == b"Royal court")
        );
    }
    #[test]
    fn minimal_v2_character_book_uses_native_defaults() {
        let p = card(
            json!({"name":"A","character_book":{"entries":[{"keys":["castle"],"content":"Royal court"}]}}),
            "2.0",
        );
        let lore = &p.draft["lore"][0];
        assert_eq!(lore["id"], "0");
        assert_eq!(lore["name"], "Entry 1");
        assert_eq!(lore["scanDepth"], 2);
        assert_eq!(lore["tokenBudget"], 2048);
        assert_eq!(lore["position"], "after-character");
        assert_eq!(lore["enabled"], true);
        assert_eq!(lore["priority"], 0);
        assert_eq!(lore["secondaryKeys"], json!([]));
        assert_eq!(p.draft["report"]["requiresReview"], false);
    }
    #[test]
    fn supplied_wrong_lore_types_fail_during_decode() {
        for book in [
            json!({"entries":[{"keys":["a"],"content":"A","case_sensitive":"false"}]}),
            json!({"scan_depth":"2","entries":[{"keys":["a"],"content":"A"}]}),
            json!({"entries":[{"keys":["a"],"content":"A","extensions":[]}]}),
        ] {
            let bytes = serde_json::to_vec(&json!({"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"A","character_book":book}})).unwrap();
            let import = import_tavern_card_with_artwork(&bytes).unwrap();
            assert!(prepare(import, bytes).is_err());
        }
        let bytes = serde_json::to_vec(&json!({"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"A","first_mes":"x".repeat(16385)}})).unwrap();
        let import = import_tavern_card_with_artwork(&bytes).unwrap();
        assert!(prepare(import, bytes).is_ok());
    }
    #[test]
    fn legacy_lore_positions_and_empty_entries_are_importable() {
        let entries = [json!(0), json!("0"), json!(1), json!("1"), json!(""), Value::Null]
            .into_iter().map(|position|json!({"position":position,"id":"external-id","comment":"Label","keys":["", "term", " "],"content":""})).collect::<Vec<_>>();
        for version in ["2.0", "3.0"] {
            let p = card(
                json!({"name":"A","character_book":{"entries":entries,"scan_depth":300}}),
                version,
            );
            let rows = p.draft["lore"].as_array().unwrap();
            for (index, row) in rows.iter().enumerate() {
                assert_eq!(row["name"], "Label");
                assert_eq!(row["enabled"], false);
                assert_eq!(row["scanDepth"], 256);
                assert_eq!(row["keys"], json!(["term"]));
                assert_eq!(
                    row["position"],
                    if index < 2 {
                        "before-character"
                    } else {
                        "after-character"
                    }
                );
            }
            assert_eq!(
                p.draft["report"]["unsupported"],
                json!(["character_book.scan_depth:adjusted"])
            );
        }
    }

    #[test]
    fn report_and_source_metadata_keep_the_draft_within_native_bounds() {
        let description = (0..2000)
            .map(|i| format!("{{{{unknown-{i}}}}}"))
            .collect::<String>();
        let p = card(
            json!({"name":"A","description":description,"creator_notes":"a".repeat(40*1024)}),
            "2.0",
        );
        assert_eq!(
            p.draft["report"]["unsupported"].as_array().unwrap().len(),
            1024
        );
        assert!(p.draft["source"].to_string().len() < 32 * 1024);
        let original = p
            .uploads
            .iter()
            .find(|u| u.path == ["source", "original"])
            .unwrap();
        let original: Value = serde_json::from_slice(&original.bytes).unwrap();
        assert_eq!(
            original["data"]["creator_notes"].as_str().unwrap().len(),
            40 * 1024
        );
    }
    #[test]
    fn macro_conversion_is_single_pass_and_reports_unknown_syntax() {
        let p = card(
            json!({"name":"A","description":"{{char}} and {{user}} and {{original}} and {{roll:d6}}"}),
            "2.0",
        );
        let description = p
            .uploads
            .iter()
            .find(|u| u.path == ["narrator", "description"])
            .unwrap();
        assert_eq!(
            description.bytes,
            b"{{narrator.name}} and {{player.name}} and {{defaults}} and {{roll:d6}}"
        );
        assert_eq!(p.draft["report"]["requiresReview"], true);
        assert!(
            p.draft["report"]["unsupported"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v.as_str().unwrap().contains("roll:d6"))
        );
    }
}
