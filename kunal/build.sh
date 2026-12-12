#!/bin/zsh
# Builds kunal-cmux and installs it in /Applications, beside the stock cmux.
# With --dev, builds the developer version instead and leaves it uninstalled;
# further arguments go to scripts/reload.sh, for example --launch.
#
# Needs Xcode with the Metal toolchain (xcodebuild -downloadComponent MetalToolchain),
# Rust and Go.
set -euo pipefail
cd "${0:A:h}/.."

git submodule update --init --depth 1 ghostty vendor/bonsplit
./scripts/ensure-ghosttykit.sh

# mise's go shim fails when no version is selected.
if ! go version >/dev/null 2>&1 && command -v mise >/dev/null; then
  export MISE_GO_VERSION="$(mise ls --installed go 2>/dev/null | awk 'END{print $2}')"
fi
export CMUX_GHOSTTYKIT_PREPROVISIONED=1 CMUX_SKIP_ZIG_BUILD=1

if [[ "${1:-}" == --dev ]]; then
  shift
  # This repository has no upstream history to look the prebuilt cmux-tui client
  # up in, so it is pinned. Update it after rebasing onto a newer cmux.
  tui=1666cda626dadd052bbd890c2762cad3e4430253
  export CMUX_DEV_BACKEND_MODE=local
  exec ./scripts/reload.sh --tag kunal \
    --cmux-tui-manifest-url "https://files.cmux.com/cmux-tui/$tui/manifest.json" "$@"
fi

name=kunal-cmux
bundle=com.cmuxterm.app.staging.kunal
derived="$HOME/Library/Developer/Xcode/DerivedData/kunal-cmux-release"
target="/Applications/$name.app"

if pgrep -qf "$target/Contents/MacOS/"; then
  echo "Quit $name first: rebuilding replaces it." >&2
  exit 1
fi

# Build for this Mac only, signed locally: cmux's entitlements belong to its Apple team.
config="$(mktemp -t kunal-cmux).xcconfig"
trap 'rm -f "$config" "${config%.xcconfig}"' EXIT
printf 'ARCHS = %s\nONLY_ACTIVE_ARCH = YES\nCMUX_SKIP_ZIG_BUILD = 1\nCODE_SIGN_ENTITLEMENTS =\n' "$(uname -m)" > "$config"

# The stock updater would replace this app with the official cmux.
defaults write "$bundle" SUEnableAutomaticChecks -bool false
defaults write "$bundle" SUAutomaticallyUpdate -bool false
defaults write "$bundle" cmux.sparkle.automaticChecksMigration.v2 -bool true

XCODE_XCCONFIG_FILE="$config" ./scripts/reloads.sh \
  --tag kunal --name "$name" --bundle-id "$bundle" --derived-data "$derived"

# reloads.sh opens the build it just made; install that copy instead.
built="$derived/Build/Products/Release/$name.app"
osascript -e "tell application id \"$bundle\" to quit" >/dev/null 2>&1 || true
for _ in {1..20}; do pgrep -qf "$built/Contents/MacOS/" || break; sleep 0.5; done
rm -rf "$target"
ditto "$built" "$target"
codesign --verify --deep "$target"
echo "Installed $target"
