//! One bounded, cooperative discovery pass; existing subscriptions are never edited.
use super::*;
use std::collections::{BTreeSet, VecDeque};

#[derive(Clone, Copy, Default)]
enum Phase {
    #[default]
    List,
    Roles,
    Members,
    Existing,
    Actor,
    Perspective,
    CheckRoles,
    CheckMembers,
    Source,
    Commit,
}
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Members {
    revision: String,
    items: Vec<Uuid>,
}
impl Members {
    fn read(v: Value) -> Result<Self> {
        let s: Self = model::decode(v, "invalid-members")?;
        if s.revision.is_empty()
            || s.revision.len() > 128
            || s.items.len() > 512
            || s.items.iter().collect::<BTreeSet<_>>().len() != s.items.len()
        {
            return Err("invalid-members");
        }
        Ok(s)
    }
}

#[derive(Default)]
pub(super) struct Worker {
    phase: Phase,
    at: u64,
    deadline: u64,
    query: ReadQuery,
    ticket: Option<u64>,
    chats_after: Option<Uuid>,
    chats: VecDeque<Uuid>,
    conversation: Option<Uuid>,
    policy_revision: String,
    roles: Option<Value>,
    members: Option<Members>,
    candidates: VecDeque<Uuid>,
    existing_after: Option<Uuid>,
    allocated: Option<Uuid>,
    after_entry_id: Option<Uuid>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.close();
    }
}
impl Worker {
    fn close(&mut self) {
        self.query.close(queries::close);
        if let Some(t) = self.ticket.take() {
            let _ = world_data::close(t);
        }
    }
    fn next_chat(&mut self, now: u64) {
        self.close();
        self.roles = None;
        self.members = None;
        self.candidates.clear();
        self.existing_after = None;
        self.allocated = None;
        self.conversation = self.chats.pop_front();
        self.deadline = now.saturating_add(150_000);
        if self.conversation.is_some() {
            self.phase = Phase::Roles;
            self.at = now.saturating_add(100);
        } else {
            self.phase = Phase::List;
            self.at = now.saturating_add(if self.chats_after.is_none() {
                5000
            } else {
                100
            });
        }
    }
    fn actor_done(&mut self, now: u64) {
        self.candidates.pop_front();
        self.allocated = None;
        if self.candidates.is_empty() {
            self.next_chat(now);
        } else {
            self.phase = Phase::Actor;
        }
    }
    pub(super) fn tick(&mut self, now: u64) {
        if now < self.at {
            return;
        }
        if let Err(reason) = self.advance(now) {
            // Unavailable/change/conflict: no retry of this admission. Revisit
            // via a later owner scan (including exact pair lookup).
            if matches!(self.phase, Phase::List) || reason == "enrollment-disabled" {
                self.chats.clear();
                self.chats_after = None;
            }
            self.next_chat(now);
            self.at = self.at.max(now.saturating_add(1000));
        }
    }
    fn advance(&mut self, now: u64) -> Result<()> {
        if matches!(self.phase, Phase::List) {
            if self.query.is_idle() {
                if !enrollment::policy(&Live)?.is_some_and(|p| p.enabled) {
                    self.chats_after = None;
                    self.chats.clear();
                    self.at = now.saturating_add(5000);
                    return Ok(());
                }
                self.deadline = now.saturating_add(15_000);
            }
            if now >= self.deadline {
                return Err("enrollment-timeout");
            }
            let Some(v) = owner_query(
                &mut self.query,
                "rintawa.chat",
                1,
                "rintawa/chat/v1",
                json!({"method":"list","after":self.chats_after}),
            )?
            else {
                return Ok(());
            };
            let rows = v["items"]
                .as_array()
                .filter(|a| a.len() <= 32)
                .ok_or("invalid-chat-list")?;
            let mut previous = self.chats_after;
            let mut page = VecDeque::new();
            for row in rows {
                let id: Uuid = model::decode(row["id"].clone(), "invalid-chat-list")?;
                if previous.is_some_and(|last| last >= id) {
                    return Err("invalid-chat-list");
                }
                page.push_back(id);
                previous = Some(id);
            }
            let next: Option<Uuid> = model::decode(v["next"].clone(), "invalid-chat-list")?;
            if next.is_some() && (rows.is_empty() || next != previous) {
                return Err("invalid-chat-list");
            }
            self.chats = page;
            self.chats_after = next;
            self.next_chat(now);
            return Ok(());
        }
        if now >= self.deadline {
            return Err("enrollment-timeout");
        }
        let conversation = self.conversation.ok_or("invalid-enrollment")?;
        match self.phase {
            Phase::List => unreachable!(),
            Phase::Roles => {
                if self.query.is_idle() {
                    self.policy_revision = enrollment::policy(&Live)?
                        .filter(|p| p.enabled)
                        .ok_or("enrollment-disabled")?
                        .revision;
                }
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.roleplay.workflow",
                    2,
                    "rintawa/roleplay/v2",
                    json!({"method":"get-roles"}),
                )?
                else {
                    return Ok(());
                };
                let _: Uuid = model::decode(v["playerId"].clone(), "invalid-roles")?;
                let _: Uuid = model::decode(v["narratorId"].clone(), "invalid-roles")?;
                if v["revision"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > 128)
                {
                    return Err("invalid-roles");
                }
                self.roles = Some(v);
                self.phase = Phase::Members;
            }
            Phase::Members => {
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.scenes",
                    2,
                    "rintawa/scenes/v2",
                    json!({"method":"get-context-members","itemId":conversation}),
                )?
                else {
                    return Ok(());
                };
                let members = Members::read(v)?;
                let player: Uuid = model::decode(
                    self.roles.as_ref().unwrap()["playerId"].clone(),
                    "invalid-roles",
                )?;
                let narrator: Uuid = model::decode(
                    self.roles.as_ref().unwrap()["narratorId"].clone(),
                    "invalid-roles",
                )?;
                self.candidates = members
                    .items
                    .iter()
                    .copied()
                    .filter(|id| *id != player && *id != narrator)
                    .collect();
                self.members = Some(members);
                self.phase = Phase::Existing;
            }
            Phase::Existing => {
                // One existing-property page per tick, rather than a full live
                // catalog scan in the background task.
                let page = Live.page(SUBSCRIPTION, self.existing_after)?;
                for id in &page {
                    let s = model::subscription(&Live, *id)?;
                    if s.conversation_id == conversation {
                        self.candidates
                            .retain(|observer| *observer != s.observer_id);
                    }
                    self.existing_after = Some(*id);
                }
                if self.candidates.is_empty() {
                    self.next_chat(now);
                } else if page.len() < model::PAGE as usize {
                    self.phase = Phase::Actor;
                }
            }
            Phase::Actor => {
                let observer = *self.candidates.front().ok_or("invalid-enrollment")?;
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.character",
                    2,
                    "rintawa/character/v2",
                    json!({"method":"get-actors","itemIds":[observer]}),
                )?
                else {
                    return Ok(());
                };
                let rows = v["items"].as_array().ok_or("invalid-actors")?;
                if rows.is_empty() {
                    self.actor_done(now);
                } else if rows.len() == 1
                    && rows[0]["actorId"] == json!(observer)
                    && rows[0]["name"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    self.after_entry_id = None;
                    // An uninstalled optional contract is reported as Rejected.
                    // A selected but unavailable owner must not expose earlier history.
                    self.phase = match runtime_context::selected_providers("rintawa.discovery", 1) {
                        Ok(peers) if peers.len() == 1 => Phase::Perspective,
                        Ok(peers) if peers.is_empty() => Phase::CheckRoles,
                        Err(runtime_context::Error::Rejected) => Phase::CheckRoles,
                        _ => return Err("owner-unavailable"),
                    };
                } else {
                    return Err("invalid-actors");
                }
            }
            Phase::Perspective => {
                let observer = *self.candidates.front().ok_or("invalid-enrollment")?;
                let Some(value) = owner_query(
                    &mut self.query,
                    "rintawa.discovery",
                    1,
                    "rintawa/discovery/v1",
                    json!({"method":"perspective","subject":observer,"contextRefs":[conversation]}),
                )?
                else {
                    return Ok(());
                };
                let view: discovery::introductions::Perspective =
                    model::decode(value, "invalid-perspective")?;
                self.after_entry_id = view.after_entry_id;
                self.phase = Phase::CheckRoles;
            }
            Phase::CheckRoles => {
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.roleplay.workflow",
                    2,
                    "rintawa/roleplay/v2",
                    json!({"method":"get-roles"}),
                )?
                else {
                    return Ok(());
                };
                if self.roles.as_ref() != Some(&v) {
                    return Err("roles-changed");
                }
                self.phase = Phase::CheckMembers;
            }
            Phase::CheckMembers => {
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.scenes",
                    2,
                    "rintawa/scenes/v2",
                    json!({"method":"get-context-members","itemId":conversation}),
                )?
                else {
                    return Ok(());
                };
                if self.members.as_ref() != Some(&Members::read(v)?) {
                    return Err("members-changed");
                }
                self.phase = Phase::Source;
            }
            Phase::Source => {
                let observer = *self.candidates.front().ok_or("invalid-enrollment")?;
                let Some(v) = owner_query(
                    &mut self.query,
                    "rintawa.chat",
                    1,
                    "rintawa/chat/v1",
                    json!({"method":"source-state","conversationId":conversation}),
                )?
                else {
                    return Ok(());
                };
                let captured: SourceState = model::decode(v, "invalid-source-response")?;
                captured.validate(&Subscription::new(observer, conversation))?;
                let id = world_data::new_item_ids(1)
                    .map_err(err)?
                    .first()
                    .and_then(|s| Uuid::parse_str(s).ok())
                    .ok_or("unavailable")?;
                self.allocated = Some(id);
                let command = enrollment::Enroll {
                    subscription_id: id,
                    observer_id: observer,
                    conversation_id: conversation,
                    expected_policy_revision: self.policy_revision.clone(),
                    captured,
                    after_entry_id: self.after_entry_id,
                };
                self.ticket = Some(
                    world_data::submit(
                        enrollment::ENROLL,
                        &serde_json::to_string(&command).map_err(|_| "invalid-command")?,
                    )
                    .map_err(err)?,
                );
                self.phase = Phase::Commit;
            }
            Phase::Commit => {
                let t = self.ticket.ok_or("invalid-enrollment")?;
                let status = world_data::poll(t);
                if matches!(&status, Ok(world_data::TicketStatus::Pending)) {
                    return Ok(());
                }
                let _ = world_data::close(t);
                self.ticket = None;
                let id = self.allocated.ok_or("invalid-enrollment")?;
                let observer = *self.candidates.front().ok_or("invalid-enrollment")?;
                // For an ambiguous receipt, confirm exact pair if the known
                // allocated item is present; absence is not a failure proof.
                // A later discovery scan checks all exact pairs before creating.
                if matches!(&status, Ok(world_data::TicketStatus::Committed))
                    || model::subscription(&Live, id).is_ok_and(|s| {
                        s.observer_id == observer && s.conversation_id == conversation
                    })
                {
                    self.actor_done(now);
                } else {
                    return Err("enrollment-unconfirmed");
                }
            }
        }
        Ok(())
    }
}
