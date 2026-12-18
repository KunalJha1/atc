#!/bin/zsh
# Builds ATC and installs it in /Applications, beside the stock cmux. ATC can stay
# open while it builds; once built, this waits for you to quit it, then replaces
# it and opens the new one.
# With --dev, builds the developer version instead and leaves it uninstalled;
# further arguments go to scripts/reload.sh, for example --launch.
# With --package FILE.zip, installs nothing: it writes the app, its settings and
# the installer to that zip, for release-mac.sh.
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

package=
if [[ "${1:-}" == --package ]]; then
  package="${${2:?--package needs a zip path}:A}"
fi

name=ATC
bundle=com.cmuxterm.app.staging.atc
derived="${ATC_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/atc-release}"
target="/Applications/$name.app"

# ps, not pgrep: pgrep leaves out its own ancestors, so from a terminal inside
# the app it would miss the app itself.
is_open() { [[ "$(ps -axo comm=)" == *"$target/Contents/MacOS/"* ]] }

# Build for this Mac only, signed locally: cmux's entitlements belong to its Apple team.
config="$(mktemp -t atc).xcconfig"
trap 'rm -f "$config" "${config%.xcconfig}"' EXIT
printf 'ARCHS = %s\nONLY_ACTIVE_ARCH = YES\nCMUX_SKIP_ZIG_BUILD = 1\nCODE_SIGN_ENTITLEMENTS =\n' "$(uname -m)" > "$config"

# The stock updater would replace this app with the official cmux.
defaults write "$bundle" SUEnableAutomaticChecks -bool false
defaults write "$bundle" SUAutomaticallyUpdate -bool false
defaults write "$bundle" cmux.sparkle.automaticChecksMigration.v2 -bool true

CMUX_BUILD_ONLY=1 XCODE_XCCONFIG_FILE="$config" ./scripts/reloads.sh \
  --tag atc --name "$name" --bundle-id "$bundle" --derived-data "$derived"

built="$derived/Build/Products/Release/$name.app"
./kunal/rebrand.py "$built" "$name"
# This path names the home folder of whoever built the app.
[[ -z "$package" ]] || /usr/libexec/PlistBuddy -c "Delete :LSEnvironment:CMUXD_UNIX_PATH" "$built/Contents/Info.plist"
# macOS ties permissions such as Accessibility to the signature. A locally made
# certificate keeps it the same in every build; without one, each build counts as
# a new app and macOS asks again.
identity="$(security find-identity -p codesigning | awk '/"ATC Local Signing"/ { print $2; exit }')"
codesign --force --sign "${identity:--}" --timestamp=none "$built"
codesign --verify --deep "$built"

if [[ -n "$package" ]]; then
  stage="$(mktemp -d -t atc-package)"
  mkdir "$stage/ATC"
  ditto "$built" "$stage/ATC/$name.app"
  cp -R kunal/install.sh kunal/install-mac.sh kunal/cmux.json kunal/ghostty.conf \
    kunal/recent.zsh kunal/bin kunal/sidebars "$stage/ATC/"
  rm -rf "$stage/ATC/sidebars/test" "$stage/ATC/bin/test-atc-recent" "$package"
  ditto -c -k --keepParent "$stage/ATC" "$package"
  rm -rf "$stage" "$built"
  echo "Packaged $package"
  exit 0
fi

was_open=
if is_open; then
  was_open=1
  echo "Ready: quit $name to install it."
  while is_open; do sleep 1; done
  sleep 2 # let it finish saving
fi
# Copy first, then swap. macOS blocks changes to an app once it has been opened,
# so opening ATC during a slow copy would leave half an app.
staged="$(mktemp -d "$HOME/.atc-install.XXXXXX")"
ditto "$built" "$staged/new.app"
codesign --verify --deep "$staged/new.app"
[[ ! -e "$target" ]] || mv "$target" "$staged/old.app"
if ! mv "$staged/new.app" "$target"; then
  [[ ! -e "$staged/old.app" ]] || mv "$staged/old.app" "$target"
  echo "Could not install $name. The new build is in $built" >&2
  exit 1
fi
rm -rf "$staged"
# Leave one copy for Spotlight and Launch Services to find.
rm -rf "$built"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$target"
# The sidebar uses actions that come with this build.
mkdir -p ~/.config/cmux/sidebars
cp kunal/sidebars/atc.js ~/.config/cmux/sidebars/atc.js
echo "Installed $target"
# Open it without this terminal's own cmux settings.
if [[ -n "$was_open" ]]; then
  env $(env | sed -nE 's/^((CMUX|CMUXD|GHOSTTY)[A-Z_0-9]*)=.*/-u \1/p') open "$target"
fi
