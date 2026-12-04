//! Selected-owner pure reads; callers must restrict operation names to reads.
use super::{queries, runtime_context, transport};
use rintawa_domain_operations::{ReadFailure, ReadQuery};

fn classify(error: transport::Error) -> ReadFailure {
    match error {
        transport::Error::Unavailable => ReadFailure::Unavailable,
        _ => ReadFailure::Rejected,
    }
}

pub fn advance(
    query: &mut ReadQuery,
    contract: &str,
    version: u32,
    point: &str,
    bytes: &[u8],
) -> Result<Option<Vec<u8>>, ReadFailure> {
    query.advance(
        || {
            let providers = runtime_context::selected_providers(contract, version).map_err(
                |error| match error {
                    runtime_context::Error::Unavailable => ReadFailure::Unavailable,
                    _ => ReadFailure::Rejected,
                },
            )?;
            if providers.len() != 1 {
                return Err(ReadFailure::Rejected);
            }
            transport::begin_query_to(point, bytes, &providers[0]).map_err(classify)
        },
        |handle| transport::poll_query(handle).map_err(classify),
        queries::close,
    )
}
