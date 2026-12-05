//! Retire only original query handles. A transient close rejection retains the
//! handle; new admissions wait for retirement instead of exhausting native quota.
use super::transport;
use std::{cell::RefCell, collections::BTreeSet};
thread_local! {static RETIRED:RefCell<BTreeSet<u64>>=const { RefCell::new(BTreeSet::new()) };}
/// Close an observation; retain the original handle if the Host asks us to retry.
pub fn close(handle: u64) {
    match transport::close_query(handle) {
        Err(transport::Error::Unavailable | transport::Error::LimitExceeded) => {
            RETIRED.with_borrow_mut(|set| {
                set.insert(handle);
            });
        }
        _ => {
            RETIRED.with_borrow_mut(|set| {
                set.remove(&handle);
            });
        }
    }
}
/// Retry pending retirements. New queries can proceed once this returns true.
pub fn flush() -> bool {
    let handles = RETIRED.with_borrow(|set| set.iter().copied().collect::<Vec<_>>());
    for handle in handles {
        close(handle)
    }
    RETIRED.with_borrow(|set| set.is_empty())
}
