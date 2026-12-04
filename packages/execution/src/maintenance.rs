//! Cooperative, activation-owned admission gate. No authority over foreign data.
use rintawa_domain_operations::Caller;
use rintawa_execution_contracts::{MAINTENANCE_LEASE_MILLIS, MAINTENANCE_MAX_MILLIS};
use uuid::Uuid;

struct Lease {
    caller: Caller,
    token: Uuid,
    expires: u64,
    maximum: u64,
}

#[derive(Default)]
pub(crate) struct Maintenance(Option<Lease>);
impl Maintenance {
    pub fn busy(&mut self, now: u64) -> bool {
        if self.0.as_ref().is_some_and(|lease| lease.expires <= now) {
            self.0 = None;
        }
        self.0.is_some()
    }
    pub fn acquire(&mut self, caller: Caller, token: Uuid, now: u64, running: bool) -> Option<u64> {
        self.busy(now);
        if let Some(lease) = &self.0 {
            return (lease.caller == caller && lease.token == token).then_some(lease.expires);
        }
        if running || token.is_nil() {
            return None;
        }
        let expires = now.saturating_add(MAINTENANCE_LEASE_MILLIS);
        self.0 = Some(Lease {
            caller,
            token,
            expires,
            maximum: now.saturating_add(MAINTENANCE_MAX_MILLIS),
        });
        Some(expires)
    }
    pub fn renew(&mut self, caller: &Caller, token: Uuid, now: u64) -> Option<u64> {
        self.busy(now);
        let lease = self
            .0
            .as_mut()
            .filter(|l| &l.caller == caller && l.token == token)?;
        lease.expires = now
            .saturating_add(MAINTENANCE_LEASE_MILLIS)
            .min(lease.maximum);
        Some(lease.expires)
    }
    pub fn release(&mut self, caller: &Caller, token: Uuid, now: u64) -> bool {
        self.busy(now);
        if self
            .0
            .as_ref()
            .is_some_and(|l| &l.caller == caller && l.token == token)
        {
            self.0 = None;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn caller(activation: u64) -> Caller {
        Caller {
            instance_id: "observer".into(),
            component_id: "backend".into(),
            activation,
        }
    }
    #[test]
    fn exclusive_bounded_activation_owned_lease() {
        let mut gate = Maintenance::default();
        let a = caller(1);
        let b = caller(2);
        let token = Uuid::from_u128(1);
        assert_eq!(gate.acquire(a.clone(), token, 0, true), None);
        let expiry = gate.acquire(a.clone(), token, 1, false).unwrap();
        assert!(gate.busy(2));
        assert_eq!(gate.acquire(a.clone(), token, 2, false), Some(expiry));
        assert_eq!(gate.acquire(b.clone(), token, 2, false), None);
        assert_eq!(gate.renew(&b, token, 2), None);
        assert!(!gate.release(&b, token, 2));
        let renewed = gate.renew(&a, token, expiry - 1).unwrap();
        assert_eq!(renewed, 1 + MAINTENANCE_MAX_MILLIS);
        assert!(!gate.busy(renewed));
        assert_eq!(gate.renew(&a, token, renewed), None);
        assert!(gate.acquire(b.clone(), token, renewed, false).is_some());
        assert!(gate.release(&b, token, renewed));
        assert!(!gate.busy(renewed));
    }
}
