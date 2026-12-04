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

fn native_text(value: &str, path: &str, unsupported: &mut Vec<String>) -> String {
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
        match token.to_ascii_lowercase().as_str() {
            "char" => out.push_str("{{narrator.name}}"),
            "user" => out.push_str("{{player.name}}"),
            "original" => out.push_str("{{defaults}}"),
            _ => {
                unsupported.push(format!("{path}:{{{{{token}}}}}"));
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
    unsupported: &mut Vec<String>,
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

fn typed<'a>(v: &'a Value, key: &str) -> Result<&'a Value, &'static str> {
    v.get(key).ok_or("invalid-lore")
}
fn as_strings(v: &Value, key: &str) -> Result<Vec<String>, &'static str> {
    typed(v, key)?
        .as_array()
        .ok_or("invalid-lore")?
        .iter()
        .map(|e| e.as_str().map(str::to_owned).ok_or("invalid-lore"))
        .collect()
}
fn optional_i64(v: &Value, key: &str, default: i64) -> Result<i64, &'static str> {
    match v.get(key) {
        Some(value) => value.as_i64().ok_or("invalid-lore"),
        None => Ok(default),
    }
}
fn optional_bool(v: &Value, key: &str, default: bool) -> Result<bool, &'static str> {
    match v.get(key) {
        Some(value) => value.as_bool().ok_or("invalid-lore"),
        None => Ok(default),
    }
}
fn optional_strings(v: &Value, key: &str) -> Result<Vec<String>, &'static str> {
    if v.get(key).is_some() {
        as_strings(v, key)
    } else {
        Ok(vec![])
    }
}
fn optional_str<'a>(v: &'a Value, key: &str) -> Result<Option<&'a str>, &'static str> {
    match v.get(key) {
        Some(value) => value.as_str().map(Some).ok_or("invalid-lore"),
        None => Ok(None),
    }
}
fn optional_object(v: &Value, key: &str) -> Result<bool, &'static str> {
    match v.get(key) {
        Some(value) => value
            .as_object()
            .map(|m| !m.is_empty())
            .ok_or("invalid-lore"),
        None => Ok(false),
    }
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
    unsupported: &mut Vec<String>,
) -> Result<Vec<Value>, &'static str> {
    let Some(book) = template.narration.character_book.as_ref() else {
        return Ok(vec![]);
    };
    let rows = book
        .get("entries")
        .and_then(Value::as_array)
        .ok_or("invalid-lore")?;
    if rows.len() > 1024 {
        return Err("lore-limit-exceeded");
    }
    let _ = optional_str(book, "name")?;
    let _ = optional_str(book, "description")?;
    let scan = optional_i64(book, "scan_depth", 2)?;
    let budget = optional_i64(book, "token_budget", 2048)?;
    if !(0..=256).contains(&scan) || !(0..=65536).contains(&budget) {
        return Err("invalid-lore");
    }
    if budget == 0 {
        unsupported.push("character_book.zero-token-budget".into());
    }
    if optional_bool(book, "recursive_scanning", false)? {
        unsupported.push("character_book.recursive_scanning".into());
    }
    if optional_object(book, "extensions")? {
        unsupported.push("character_book.extensions".into());
    }
    let mut result = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        // Native source-local identity follows the stable source ordinal. V2's
        // optional numeric id remains intact in the immutable original card.
        if row.get("id").is_some_and(|value| !value.is_number()) {
            return Err("invalid-lore");
        }
        let _ = optional_str(row, "comment")?;
        let content = typed(row, "content")?.as_str().ok_or("invalid-lore")?;
        let keys = as_strings(row, "keys")?;
        let secondary = optional_strings(row, "secondary_keys")?;
        if keys.len() > 32
            || secondary.len() > 32
            || keys
                .iter()
                .chain(secondary.iter())
                .any(|s| s.is_empty() || s.len() > 256)
        {
            return Err("invalid-lore");
        }
        let default_name = format!("Entry {}", index + 1);
        let name = optional_str(row, "name")?.unwrap_or(&default_name);
        let priority = optional_i64(row, "priority", 0)?;
        let order = optional_i64(row, "insertion_order", index as i64)?;
        if name.len() > 256
            || !(-10000..=10000).contains(&priority)
            || !(-1000000..=1000000).contains(&order)
        {
            return Err("invalid-lore");
        }
        let enabled = optional_bool(row, "enabled", true)?;
        if content.is_empty() && enabled {
            return Err("invalid-lore");
        }
        let position = match optional_str(row, "position")?.unwrap_or("after_char") {
            "before_char" => "before-character",
            "after_char" => "after-character",
            _ => return Err("unsupported-lore-position"),
        };
        let entry = json!({
            "id":index.to_string(),"name":name,
            "content":null,"keys":keys,"secondaryKeys":secondary,
            "enabled":enabled,"constant":optional_bool(row,"constant",false)?,
            "selective":optional_bool(row,"selective",false)?,"caseSensitive":optional_bool(row,"case_sensitive",false)?,
            "priority":priority,"order":order,
            "position":position,"scanDepth":scan,"tokenBudget":budget
        });
        let path = vec!["lore".to_owned(), index.to_string(), "content".to_owned()];
        if !content.is_empty() {
            let native = native_text(content, &format!("lore[{index}].content"), unsupported);
            if native.len() > 65536 {
                return Err("invalid-lore");
            }
            if content
                .lines()
                .any(|line| line.trim_start().starts_with("@@"))
            {
                unsupported.push(format!("character_book.entries[{index}].decorators"));
            }
            uploads.push(Upload {
                path,
                bytes: native.into_bytes(),
                media_type: "text/plain",
            });
        }
        if optional_object(row, "extensions")? {
            unsupported.push(format!("character_book.entries[{index}].extensions"));
        }
        if optional_bool(row, "use_regex", false)? {
            unsupported.push(format!("character_book.entries[{index}].use_regex"));
        }
        result.push(entry);
    }
    Ok(result)
}

pub fn prepare(imported: TavernCardImport, original: Vec<u8>) -> Result<Prepared, &'static str> {
    let t = &imported.template;
    let mut uploads = vec![];
    let mut unsupported = vec![];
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
    for (i, g) in t.session.alternate_greetings.iter().enumerate() {
        openings.push(json!({"id":format!("alternate:{i}"),"text":text(&mut uploads,&mut unsupported,&["openings",&(i+1).to_string(),"text"],g),"groupOnly":false}));
    }
    if let Some(group) = v3_unknown(t, "group_only_greetings") {
        let arr = group.as_array().ok_or("invalid-card")?;
        for (i, g) in arr.iter().enumerate() {
            let s = g.as_str().ok_or("invalid-card")?;
            let idx = openings.len();
            openings.push(json!({"id":format!("group:{i}"),"text":text(&mut uploads,&mut unsupported,&["openings",&idx.to_string(),"text"],s),"groupOnly":true}));
        }
    }
    if openings.len() > 1024
        || uploads.iter().any(|upload| {
            upload.path.first().is_some_and(|part| part == "openings")
                && upload.bytes.len() > 4 * 1024 * 1024
        })
    {
        return Err("invalid-opening");
    }
    let book = lore(t, &mut uploads, &mut unsupported)?;
    let prompt_name = v3_unknown(t, "nickname")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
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
    if unsupported.len() > 1024
        || unsupported.iter().any(|entry| entry.len() > 512)
        || uploads.iter().any(|upload| {
            upload.media_type == "text/plain"
                && upload.path.first().is_none_or(|part| part != "lore")
                && upload.bytes.len() > 4 * 1024 * 1024
        })
    {
        return Err("invalid-card");
    }
    let media_type = if original.starts_with(b"\x89PNG\r\n\x1a\n") {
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
    let multilingual_notes = v3_unknown(t, "creator_notes_multilingual");
    let source_lines = v3_unknown(t, "source");
    let creation_date = v3_unknown(t, "creation_date");
    let modification_date = v3_unknown(t, "modification_date");
    let draft = json!({
        "narrator":{"name":t.name,"description":description,"personality":personality,"portrait":null,"promptName":prompt_name,
            "instructions":instructions,"postHistoryInstructions":post,"dialogueExamples":examples},
        "scenario":scenario,"openings":openings,"lore":book,
        "source":{"format":format,"version":version,"original":null,"creator":t.metadata.creator,"creatorNotes":t.metadata.creator_notes,
            "creatorNotesMultilingual":multilingual_notes,"sourceLines":source_lines,"creationDate":creation_date,"modificationDate":modification_date,
            "tags":t.metadata.tags,"characterVersion":t.metadata.character_version},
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
    fn supplied_wrong_types_and_out_of_native_bounds_fail_during_decode() {
        for book in [
            json!({"entries":[{"keys":["a"],"content":"A","case_sensitive":"false"}]}),
            json!({"scan_depth":"2","entries":[{"keys":["a"],"content":"A"}]}),
            json!({"scan_depth":257,"entries":[{"keys":["a"],"content":"A"}]}),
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
