#[cfg(target_arch = "wasm32")]
mod wasm;

/// Each row represents one project, regardless of how many scopes use it.
#[cfg(any(target_arch = "wasm32", test))]
fn needs_batch(projects: impl Iterator<Item = (bool, bool)>) -> bool {
    let mut changed = false;
    for (pending, blocked) in projects {
        if blocked || pending && changed {
            return true;
        }
        changed |= pending;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::needs_batch;

    #[test]
    fn automatic_selection_waits_for_coordinated_updates() {
        let unchanged = (false, false);
        let changed = (true, false);
        let blocked = (false, true);
        for (rows, review) in [
            ([unchanged, changed, unchanged], false),
            ([changed, unchanged, changed], true),
            ([changed, blocked, unchanged], true),
            ([blocked, unchanged, changed], true),
        ] {
            assert_eq!(needs_batch(rows.into_iter()), review);
        }
    }
}
