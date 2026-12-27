#!/usr/bin/env bash

set -euo pipefail

repository_root="$(git rev-parse --show-toplevel)"
cd "$repository_root"

if git ls-files -- .vscode/ .idea/ | grep -q .; then
    echo "Local editor and planning files must not be tracked." >&2
    exit 1
fi

bash scripts/test-secret-scan.sh
bash scripts/scan-secrets.sh

cargo fmt --all --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo clippy --locked --target wasm32-unknown-unknown -p rintawa-web-runtime -p rintawa-chat -p rintawa-character -p rintawa-narrator -p rintawa-tavern -p rintawa-translator -p rintawa-events -p rintawa-initiative -p rintawa-execution -p rintawa-narrative-policy -p rintawa-narrative-direction -p rintawa-inference-provider -p rintawa-studio-extension -p rintawa-package-manager-extension -p rintawa-world-atlas -p rintawa-memory -p rintawa-scenes -- -D warnings
# Compile examples as test harnesses. Several packages use the binary name portability.
cargo test --locked --workspace --all-features --all-targets
cargo test --locked --workspace --all-features --doc
for example in examples/*/Cargo.toml; do
    cargo check --locked --target wasm32-unknown-unknown --target-dir "$repository_root/target" --manifest-path "$example"
done
RUSTDOCFLAGS="-D warnings" cargo doc --locked --workspace --all-features --no-deps
cargo run --quiet --locked -p rtwkit-registry-tool -- validate-repository .
npm run typecheck
npm run test:bridge
python3 scripts/test-roleplay-template.py
python3 scripts/test-local-run.py
npm run build:web
node scripts/assemble-web-package.mjs web-ui
node scripts/assemble-web-package.mjs world-ui
node scripts/assemble-web-package.mjs settings-ui

bash packages/chat/build.sh

bash packages/character/build.sh

bash packages/execution/build.sh
bash packages/events/build.sh
bash packages/initiative/build.sh
bash packages/narrator/build.sh
bash packages/tavern/build.sh
bash packages/translator/build.sh
bash packages/narrative-policy/build.sh
bash packages/narrative-direction/build.sh
bash packages/ai-provider/build.sh

bash packages/package-manager/build.sh
bash packages/studio/build.sh

bash packages/world-atlas/build.sh
bash packages/memory/build.sh
bash packages/scenes/build.sh
