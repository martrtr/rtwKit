#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/initiative/build/rtw"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-initiative
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_initiative.wasm" "$layout/backend.wasm"
cp packages/initiative/manifest.toml packages/initiative/rtw.toml LICENSE "$layout/"
cargo run --locked --quiet -p rintawa-initiative --example portability > "$layout/world-portability.json"
