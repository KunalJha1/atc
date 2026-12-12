#!/bin/zsh
# Builds kunal-cmux as its own app beside the installed cmux.
# Extra arguments go to scripts/reload.sh, for example --launch.
#
# Needs Xcode with the Metal toolchain (xcodebuild -downloadComponent MetalToolchain),
# Rust and Go.
set -euo pipefail
cd "${0:A:h}/.."

git submodule update --init --depth 1 ghostty vendor/bonsplit
./scripts/ensure-ghosttykit.sh

# This repository has no upstream history to look the prebuilt cmux-tui client up
# in, so it is pinned. Update it after rebasing onto a newer cmux.
tui=1666cda626dadd052bbd890c2762cad3e4430253

# mise's go shim fails when no version is selected.
if ! go version >/dev/null 2>&1 && command -v mise >/dev/null; then
  export MISE_GO_VERSION="$(mise ls --installed go 2>/dev/null | awk 'END{print $2}')"
fi

export CMUX_GHOSTTYKIT_PREPROVISIONED=1 CMUX_SKIP_ZIG_BUILD=1 CMUX_DEV_BACKEND_MODE=local
exec ./scripts/reload.sh --tag kunal \
  --cmux-tui-manifest-url "https://files.cmux.com/cmux-tui/$tui/manifest.json" "$@"
