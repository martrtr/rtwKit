//! Shared execution envelopes. These types contain no narrative domain concepts.
pub mod codec;
pub mod configuration;
pub mod context;
pub mod protocol;
pub use codec::{decode, encode, required_option};
pub use configuration::*;
pub use protocol::*;

pub const MAINTENANCE_CONTRACT: &str = "rintawa.execution-maintenance";
pub const MAINTENANCE: &str = "rintawa/execution-maintenance/v1";
pub const MAINTENANCE_LEASE_MILLIS: u64 = 45_000;
pub const MAINTENANCE_MAX_MILLIS: u64 = 60_000;

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "method", rename_all = "lowercase", deny_unknown_fields)]
pub enum MaintenanceRequest {
    Acquire { token: uuid::Uuid },
    Renew { token: uuid::Uuid },
    Release { token: uuid::Uuid },
}
pub const EXECUTION: &str = "rintawa/execution/v3";
pub const POLICY: &str = "rintawa/execution-policy/v1";
pub const CALL: &str = "rintawa/execution-call/v1";
pub const PROFILE: &str = "rintawa.execution.profile@2";
pub const MAX_MESSAGE: usize = 64 * 1024;

pub fn decimal(s: &str) -> Option<u64> {
    s.parse::<u64>().ok().filter(|n| n.to_string() == s)
}
pub fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub fn schema(s: &str) -> bool {
    s.rsplit_once('@').is_some_and(|(id, version)| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && decimal(version).is_some_and(|v| v > 0 && v <= u32::MAX as u64)
    })
}

#[cfg(target_arch = "wasm32")]
pub mod guest_admission;
#[cfg(target_arch = "wasm32")]
pub mod guest_call;
#[cfg(target_arch = "wasm32")]
pub mod guest_context;
