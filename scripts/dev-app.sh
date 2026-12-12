#!/usr/bin/env bash
# npm uses a disposable home when Core has no local configuration.
# An explicitly selected --home or RINTAWA_HOME always wins.
set -euo pipefail
kit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export RTWKIT_DEFAULT_HOME="$kit_root/target/dev-home"
exec "$kit_root/scripts/rintawa-local" "$@"
