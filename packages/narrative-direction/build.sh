#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/narrative-direction/build/rtw"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-narrative-direction
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_narrative_direction.wasm" "$layout/backend.wasm"
cp packages/narrative-direction/manifest.toml packages/narrative-direction/rtw.toml LICENSE "$layout/"
cargo run --quiet --locked -p rintawa-narrative-direction --example portability > "$layout/world-portability.json"
