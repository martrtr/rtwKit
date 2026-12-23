//! Atomic owner-local preparation/copy and membership replacement for contexts.
use crate::{
    model::{self, CONTEXT, Graph, MEMBER, Result, Scene},
    selection,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;
pub const COMMAND: &str = "rintawa.scenes.prepare-context@1";
#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Edit {
    BeginEnsureContext {
        item_id: Uuid,
        title: String,
        description: String,
        members: Vec<Uuid>,
        copy_from: Option<Uuid>,
    },
    BeginReplaceMembers {
        item_id: Uuid,
        expected_revision: String,
        remove: Vec<Uuid>,
        add: Vec<Uuid>,
    },
}
impl Edit {
    pub fn item(&self) -> Uuid {
        match self {
            Self::BeginEnsureContext { item_id, .. }
            | Self::BeginReplaceMembers { item_id, .. } => *item_id,
        }
    }
}
pub fn schema() -> Value {
    let id = json!({"type":"string","format":"uuid"});
    let ids = json!({"type":"array","maxItems":512,"uniqueItems":true,"items":id});
    json!({"oneOf":[
        {"type":"object","properties":{"method":{"const":"begin-ensure-context"},"itemId":id,"title":{"type":"string","minLength":1,"maxLength":256},"description":{"type":"string","maxLength":8192},"members":ids,"copyFrom":{"type":["string","null"],"format":"uuid"}},"required":["method","itemId","title","description","members","copyFrom"],"additionalProperties":false},
        {"type":"object","properties":{"method":{"const":"begin-replace-members"},"itemId":id,"expectedRevision":{"type":"string"},"remove":ids,"add":ids},"required":["method","itemId","expectedRevision","remove","add"],"additionalProperties":false}
    ]})
}
pub trait ContextGraph: Graph {
    fn members(&self, scene: Uuid) -> Result<Vec<Uuid>>;
}
fn set(id: Uuid, key: &str, data: Value) -> Value {
    json!({"operation":"set-property","item":id,"key":{"id":key.strip_suffix("@1").unwrap(),"version":1},"data":data})
}
pub fn changes(g: &impl ContextGraph, edit: &Edit) -> Result<Value> {
    let id = edit.item();
    let item = g.item(id)?;
    if item.as_ref().is_some_and(|v| v["kind"] != "object") {
        return Err("invalid-context");
    }
    let mut changes = if item.is_none() {
        if matches!(edit, Edit::BeginEnsureContext { .. }) {
            vec![json!({"operation":"create-object","id":id})]
        } else {
            return Err("not-found");
        }
    } else {
        vec![]
    };
    let (scene, remove, add) = match edit {
        Edit::BeginEnsureContext {
            title,
            description: requested_description,
            members,
            copy_from,
            ..
        } => {
            let mut targets: BTreeSet<_> = members.iter().copied().collect();
            let mut description = requested_description.clone();
            if let Some(source) = copy_from {
                let sources = if let Some(binding) = selection::read(g, *source)? {
                    binding.scene_ids
                } else if g.property(*source, CONTEXT)?.is_some() {
                    vec![*source]
                } else {
                    return Err("missing-scene");
                };
                for source in sources {
                    let s = model::scene(g, source)?;
                    if description.is_empty() {
                        description = s.description;
                    }
                    targets.extend(g.members(source)?);
                }
            }
            if let Some(existing) = g.property(id, CONTEXT)? {
                let expected = json!({"revision":"1","title":title,"description":description});
                let current = g.members(id)?.into_iter().collect::<BTreeSet<_>>();
                let binding = selection::read(g, id)?;
                if existing != expected
                    || current != targets
                    || binding.is_none_or(|b| b.scene_ids != vec![id])
                {
                    return Err("conflicting-initialization");
                }
                return Ok(json!({"changes":[set(id,CONTEXT,existing)]}));
            }
            changes.push(set(
                id,
                selection::KEY,
                json!({"revision":"1","sceneIds":[id]}),
            ));
            (
                Scene {
                    revision: "1".into(),
                    title: title.clone(),
                    description,
                },
                vec![],
                targets.into_iter().collect::<Vec<_>>(),
            )
        }
        Edit::BeginReplaceMembers {
            expected_revision,
            remove,
            add,
            ..
        } => {
            let mut scene = model::scene(g, id)?;
            if scene.revision != *expected_revision {
                return Err("stale-context");
            }
            scene.revision = model::revision(&scene.revision)
                .and_then(|n| n.checked_add(1))
                .ok_or("revision-exhausted")?
                .to_string();
            (scene, remove.clone(), add.clone())
        }
    };
    scene.validate()?;
    if add.len() > 512 || remove.len() > 512 {
        return Err("context-too-large");
    }
    for target in remove.into_iter().collect::<BTreeSet<_>>() {
        if let Some(edge) = model::member(g, id, target)? {
            changes.push(json!({"operation":"delete-item","id":edge}));
        }
    }
    for target in add.into_iter().collect::<BTreeSet<_>>() {
        if !g.item(target)?.is_some_and(|v| v["kind"] == "object") {
            return Err("invalid-member");
        }
        if model::member(g, id, target)?.is_none() {
            let edge = model::member_id(id, target);
            if edge == id || edge == target {
                return Err("item-exists");
            }
            changes.push(
                json!({"operation":"create-relation","id":edge,"subject":id,"object":target}),
            );
            changes.push(set(edge, MEMBER, json!({})));
        }
    }
    changes.push(set(id, CONTEXT, json!(scene)));
    let tx = json!({"changes":changes});
    if tx.to_string().len() > 1024 * 1024 {
        return Err("context-too-large");
    }
    Ok(tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Store {
        items: BTreeSet<Uuid>,
        props: BTreeMap<(Uuid, String), Value>,
        members: BTreeMap<Uuid, Vec<Uuid>>,
    }
    impl Graph for Store {
        fn item(&self, id: Uuid) -> Result<Option<Value>> {
            Ok(self.items.contains(&id).then(|| json!({"kind":"object"})))
        }
        fn property(&self, id: Uuid, key: &str) -> Result<Option<Value>> {
            Ok(self.props.get(&(id, key.into())).cloned())
        }
    }
    impl ContextGraph for Store {
        fn members(&self, id: Uuid) -> Result<Vec<Uuid>> {
            Ok(self.members.get(&id).cloned().unwrap_or_default())
        }
    }
    #[test]
    fn prepared_context_copies_all_member_types_and_selects_independent_scene() {
        let ids: Vec<_> = (1..=5).map(Uuid::from_u128).collect();
        let mut g = Store {
            items: ids.iter().copied().collect(),
            ..Store::default()
        };
        g.props.insert(
            (ids[0], CONTEXT.into()),
            json!({"revision":"7","title":"Old","description":"Room state"}),
        );
        g.members.insert(ids[0], vec![ids[2], ids[3]]);
        let tx = changes(
            &g,
            &Edit::BeginEnsureContext {
                item_id: ids[1],
                title: "Fork".into(),
                description: String::new(),
                members: vec![ids[2], ids[4]],
                copy_from: Some(ids[0]),
            },
        )
        .unwrap();
        let rows = tx["changes"].as_array().unwrap();
        let edges: Vec<_> = rows
            .iter()
            .filter(|v| v["operation"] == "create-relation")
            .collect();
        assert_eq!(edges.len(), 3);
        assert!(edges.iter().all(|e| e["subject"] == json!(ids[1])));
        assert_eq!(rows.last().unwrap()["data"]["description"], "Room state");
        assert_eq!(rows.last().unwrap()["data"]["revision"], "1");
        assert_eq!(rows[0]["data"]["sceneIds"], json!([ids[1]]));
        g.props.insert(
            (ids[1], CONTEXT.into()),
            rows.last().unwrap()["data"].clone(),
        );
        assert_eq!(
            changes(
                &g,
                &Edit::BeginEnsureContext {
                    item_id: ids[1],
                    title: "Overwrite".into(),
                    description: String::new(),
                    members: vec![],
                    copy_from: None
                }
            )
            .unwrap_err(),
            "conflicting-initialization"
        );
    }
    #[test]
    fn stale_or_invalid_replacement_cannot_return_partial_changes() {
        let id = Uuid::from_u128(1);
        let target = Uuid::from_u128(2);
        let mut g = Store {
            items: [id].into(),
            ..Store::default()
        };
        g.props.insert(
            (id, CONTEXT.into()),
            json!({"revision":"4","title":"Room","description":""}),
        );
        assert_eq!(
            changes(
                &g,
                &Edit::BeginReplaceMembers {
                    item_id: id,
                    expected_revision: "3".into(),
                    remove: vec![],
                    add: vec![target]
                }
            )
            .unwrap_err(),
            "stale-context"
        );
        assert_eq!(
            changes(
                &g,
                &Edit::BeginReplaceMembers {
                    item_id: id,
                    expected_revision: "4".into(),
                    remove: vec![],
                    add: vec![target]
                }
            )
            .unwrap_err(),
            "invalid-member"
        );
    }
}
