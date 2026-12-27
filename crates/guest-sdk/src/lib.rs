//! Shared engine imports for Rust guests. Domain contracts are separate libraries.
#![cfg(target_arch = "wasm32")]
wit_bindgen::generate!({path:"../../wit",world:"guest-api"});
pub use rintawa::engine::{
    files, host, published_properties, runtime_context, transport, world_data, world_registration,
    world_system_snapshot,
};
pub mod queries;

/// Bindings and export macro for the domain-plugin authoring world.
pub mod domain {
    wit_bindgen::generate!({
        path: "../../wit", world: "domain-plugin",
        with: {
            "rintawa:engine/files@0.0.2": crate::files,
            "rintawa:engine/published-properties@0.0.2": crate::published_properties,
            "rintawa:engine/host@0.0.2": crate::host,
            "rintawa:engine/runtime-context@0.0.2": crate::runtime_context,
            "rintawa:engine/transport@0.0.2": crate::transport,
            "rintawa:engine/world-registration@0.0.2": crate::world_registration,
            "rintawa:engine/world-data@0.0.2": crate::world_data,
            "rintawa:engine/world-system-snapshot@0.0.2": crate::world_system_snapshot
        },
        generate_all, pub_export_macro: true,
    });
}
