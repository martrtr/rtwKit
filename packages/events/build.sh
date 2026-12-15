#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/events/build/rtw"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-events
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_events.wasm" "$layout/backend.wasm"
cp packages/events/manifest.toml packages/events/rtw.toml LICENSE "$layout/"
cargo run --locked --quiet -p rintawa-events --example portability > "$layout/world-portability.json"
