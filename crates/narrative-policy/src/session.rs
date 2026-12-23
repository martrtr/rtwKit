//! Ephemeral planning state. The continuation is not a second copy of the prompt.
use crate::{INPUT, State, parse};
use rintawa_domain_operations::Caller;
use rintawa_execution_contracts as x;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;
const MAX_SESSIONS: usize = 16;
pub(super) const MAX_STATE_BYTES: usize = 192 * 1024;
struct Session {
    owner: Caller,
    scope: String,
    sequence: u64,
    expires: u64,
    state: State,
    #[cfg(target_arch = "wasm32")]
    prompt_resource: Option<crate::wasm::PromptResource>,
}
#[derive(Default)]
pub struct Policy {
    sessions: BTreeMap<Uuid, Session>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    sequence: String,
}
impl Policy {
    pub fn expire(&mut self, now: u64) {
        self.sessions.retain(|_, s| s.expires > now);
    }
    pub fn step(
        &mut self,
        owner: &Caller,
        scope: &str,
        now: u64,
        request: x::PolicyRequest,
    ) -> Result<x::PolicyReply, &'static str> {
        x::encode(&request)?;
        if request.method != "step" || request.input_schema != INPUT {
            return Err("unsupported-schema");
        }
        let sequence = x::decimal(&request.sequence).ok_or("invalid-policy-sequence")?;
        self.expire(now);
        if let Some(session) = self.sessions.get(&request.run_id)
            && (&session.owner != owner || session.scope != scope)
        {
            return Err("access-denied");
        }
        // A stopped, exhausted planner has no remaining ordinary work. This also
        // reconciles state when the runner releases after a lost planning reply.
        if request.stop_requested
            && request.budget.steps_left == 0
            && request.budget.millis_left == 0
        {
            self.sessions.remove(&request.run_id);
            return Ok(x::PolicyReply {
                continuation: Value::Null,
                next: x::Next::Fail {
                    code: "cancelled".into(),
                },
            });
        }
        if sequence >= u64::from(x::MAX_STEPS)
            || request.budget.steps_left == 0
            || request.budget.millis_left == 0
        {
            self.sessions.remove(&request.run_id);
            return Ok(x::PolicyReply {
                continuation: Value::Null,
                next: x::Next::Fail {
                    code: "policy-budget-exhausted".into(),
                },
            });
        }
        let mut session = if sequence == 0 {
            if !request.continuation.is_null()
                || !request.results.is_empty()
                || self.sessions.contains_key(&request.run_id)
            {
                return Err("invalid-policy-state");
            }
            if self.sessions.len() >= MAX_SESSIONS {
                return Err("policy-busy");
            }
            Session {
                owner: owner.clone(),
                scope: scope.into(),
                sequence: 0,
                expires: now
                    .checked_add(u64::from(
                        request.budget.millis_left.min(x::MAX_DEADLINE_MILLIS),
                    ))
                    .ok_or("invalid-deadline")?,
                state: State::new(parse(&request.input)?)?,
                #[cfg(target_arch = "wasm32")]
                prompt_resource: None,
            }
        } else {
            if !request.input.is_null() {
                return Err("invalid-policy-state");
            }
            let cursor: Cursor = parse(&request.continuation)?;
            if x::decimal(&cursor.sequence) != Some(sequence)
                || self
                    .sessions
                    .get(&request.run_id)
                    .is_none_or(|s| s.sequence != sequence)
            {
                return Err("invalid-policy-state");
            }
            self.sessions.remove(&request.run_id).unwrap()
        };
        #[cfg(target_arch = "wasm32")]
        {
            session.prompt_resource = None;
        }
        if !(1..=8).contains(&request.budget.batch_limit) {
            return Err("invalid-policy-budget");
        }
        session.state.steps_left = request.budget.steps_left;
        let used: usize = self.sessions.values().map(|s| s.state.history_bytes).sum();
        session.state.history_available = crate::preset::MAX_ALL_HISTORY_BYTES.saturating_sub(used);

        session.state.batch_limit = request.budget.batch_limit as usize;
        session.state.retained_bytes_left = request.budget.retained_bytes_left as usize;
        let next = if sequence == 0 {
            if request.stop_requested {
                x::Next::Fail {
                    code: "cancelled".into(),
                }
            } else {
                session.state.plan()?
            }
        } else {
            session
                .state
                .advance(&request.results, request.stop_requested)?
        };
        if session.state.history_bytes > session.state.history_available
            || session.state.omitted.len() > 64
            || serde_json::to_vec(&session.state)
                .map_err(|_| "invalid-policy-state")?
                .len()
                > MAX_STATE_BYTES
        {
            return Err("policy-state-budget-exhausted");
        }
        session.sequence = sequence + 1;
        let pending = matches!(&next, x::Next::Calls { .. } | x::Next::Check { .. });
        #[allow(unused_mut)]
        let mut reply = x::PolicyReply {
            continuation: if pending {
                json!(Cursor {
                    sequence: session.sequence.to_string()
                })
            } else {
                Value::Null
            },
            next,
        };
        #[cfg(target_arch = "wasm32")]
        {
            session.prompt_resource = crate::wasm::PromptResource::externalize(&mut reply)?;
        }
        x::encode(&json!({"ok":true,"value":&reply}))?;
        if pending {
            self.sessions.insert(request.run_id, session);
        }
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn owner() -> Caller {
        Caller {
            instance_id: "runner".into(),
            component_id: "backend".into(),
            activation: 1,
        }
    }
    pub(super) fn request() -> x::PolicyRequest {
        serde_json::from_value(json!({"method":"step","runId":Uuid::from_u128(1),"sequence":"0","inputSchema":INPUT,"input":{"config":{"source":"source","context":[],"direction":"direction","inference":"inference","output":"output","modelChoice":null,"maxOutputs":1},"request":{}},"continuation":null,"results":[],"budget":{"stepsLeft":64,"batchLimit":8,"retainedBytesLeft":1048576,"millisLeft":120000},"stopRequested":false})).unwrap()
    }
    #[test]
    fn planner_state_honors_the_admitted_budget_beyond_two_minutes() {
        let mut policy = Policy::default();
        let mut request = request();
        request.budget.millis_left = x::MAX_DEADLINE_MILLIS;
        policy.step(&owner(), "world:a", 0, request).unwrap();
        policy.expire(120001);
        assert_eq!(policy.sessions.len(), 1);
        policy.expire(u64::from(x::MAX_DEADLINE_MILLIS));
        assert!(policy.sessions.is_empty());
    }
    #[test]
    fn state_is_owned_by_exact_caller_activation_and_scope() {
        let mut policy = Policy::default();
        let first = policy.step(&owner(), "world:a", 0, request()).unwrap();
        let mut next = request();
        next.sequence = "1".into();
        next.continuation = first.continuation;
        next.input = Value::Null;
        let mut foreign = owner();
        foreign.activation = 2;
        assert_eq!(
            policy
                .step(&foreign, "world:a", 1, next.clone())
                .unwrap_err(),
            "access-denied"
        );
        assert_eq!(
            policy.step(&owner(), "world:b", 1, next).unwrap_err(),
            "access-denied"
        );
        assert_eq!(policy.sessions.len(), 1);
        policy.expire(120000);
        assert!(policy.sessions.is_empty());
    }
    #[test]
    fn stopped_zero_budget_retires_state_even_without_the_lost_continuation() {
        let mut policy = Policy::default();
        policy.step(&owner(), "world:a", 0, request()).unwrap();
        let mut cleanup = request();
        cleanup.sequence = "9".into();
        cleanup.input = Value::Null;
        cleanup.stop_requested = true;
        cleanup.budget = x::Budget {
            steps_left: 0,
            batch_limit: 0,
            retained_bytes_left: 0,
            millis_left: 0,
        };
        policy
            .step(&owner(), "world:a", 1, cleanup.clone())
            .unwrap();
        assert!(policy.sessions.is_empty());
        policy.step(&owner(), "world:a", 2, cleanup).unwrap();
        assert!(policy.sessions.is_empty());
    }
    #[test]
    fn state_capacity_is_bounded_and_expiry_releases_it() {
        let mut policy = Policy::default();
        for id in 1..=16 {
            let mut r = request();
            r.run_id = Uuid::from_u128(id);
            policy.step(&owner(), "world:a", 0, r).unwrap();
        }
        let mut next = request();
        next.run_id = Uuid::from_u128(17);
        assert_eq!(
            policy
                .step(&owner(), "world:a", 1, next.clone())
                .unwrap_err(),
            "policy-busy"
        );
        policy.step(&owner(), "world:a", 120000, next).unwrap();
        assert_eq!(policy.sessions.len(), 1);
    }
}

#[cfg(test)]
mod extended_budget_tests {
    use super::*;
    #[test]
    fn policy_admits_the_profile_step_range_above_sixty_four() {
        let mut policy = Policy::default();
        let mut request = super::tests::request();
        let owner = super::tests::owner();
        policy.step(&owner, "world:a", 0, request.clone()).unwrap();
        policy.sessions.get_mut(&request.run_id).unwrap().sequence = 64;
        request.sequence = "64".into();
        request.input = Value::Null;
        request.continuation = json!({"sequence":"64"});
        request.results = vec![x::CallResult {
            id: "step-0".into(),
            status: x::Status::Completed,
            output_schema: crate::SOURCE.into(),
            value: json!({"capture":{},"subjects":{"items":[Uuid::from_u128(2)],"next":null},"contextRefs":{"items":[],"next":null},"history":{"items":[{"role":"user","subject":null,"label":null,"text":"hello"}],"next":null}}),
            error: None,
            receipt: Value::Null,
        }];
        assert!(matches!(
            policy.step(&owner, "world:a", 1, request).unwrap().next,
            x::Next::Calls { .. }
        ));
    }
}
