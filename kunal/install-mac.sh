#!/bin/zsh
# Installs or updates the prebuilt ATC for Mac. No Xcode, Homebrew or sudo needed.
#
#   gh release download mac-latest -R KunalJha1/atc -p install-mac.sh -O - | zsh
#
# or, from an unzipped ATC-mac-arm64.zip: zsh install-mac.sh
#
# Never asks a question. Exits 0 only when ATC is installed and its signature is
# intact. ATC_APP_DIR=DIR installs the app somewhere else.
set -euo pipefail

# In a function, so a download cut short runs nothing.
main() {
  local repo=KunalJha1/atc tag=mac-latest zip=ATC-mac-arm64.zip
  local bundle=com.cmuxterm.app.staging.atc
  local src="" app_dir target work

  die() { print -ru2 -- "error: $1"; exit 1 }

  [[ "$(uname -s)" == Darwin ]] || die "this installs the Mac app. On Windows, use ATC-setup.exe."
  # hw.optional.arm64, not uname -m, which says x86_64 in a Rosetta terminal.
  [[ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]] \
    || die "this build is for Apple silicon. On an Intel Mac, build it with kunal/build.sh."
  [[ "$(sw_vers -productVersion)" == (1[4-9]|[2-9][0-9])* ]] || die "ATC needs macOS 14 or newer."

  app_dir="${ATC_APP_DIR:-}"
  if [[ -z "$app_dir" ]]; then
    # Work Macs often keep /Applications for administrators. Stay with the copy there is.
    if [[ -w /Applications && ! ( -d ~/Applications/ATC.app && ! -d /Applications/ATC.app ) ]]; then
      app_dir=/Applications
    else
      app_dir=~/Applications
    fi
  fi
  mkdir -p "$app_dir"
  target="${app_dir:A}/ATC.app"
  [[ "$(ps -axo comm=)" != *"$target/Contents/MacOS/"* ]] \
    || die "ATC is open. Quit it, then run this again from another terminal app."

  # Next to the target, so the final move is instant.
  work="$(mktemp -d "$app_dir/.atc-install.XXXXXX")"
  trap "rm -rf ${(q)work}" EXIT

  if [[ "${self:t}" == install-mac.sh && -d "${self:h}/ATC.app" ]]; then
    src="${self:h}"
  else
    command -v gh >/dev/null || die "needs the GitHub CLI (https://cli.github.com), signed in with: gh auth login"
    gh release view "$tag" -R "$repo" >/dev/null 2>&1 \
      || die "cannot see $repo, which is private. Sign in as an account with access: gh auth login"
    echo "Downloading ATC..."
    gh release download "$tag" -R "$repo" -p "$zip" -p "$zip.sha256" -D "$work"
    (cd "$work" && shasum -a 256 -c "$zip.sha256" >/dev/null) || die "the download is damaged. Run this again."
    ditto -x -k "$work/$zip" "$work"
    src="$work/ATC"
  fi

  ditto "$src/ATC.app" "$work/new.app"
  codesign --verify --deep "$work/new.app" || die "the app's signature is broken. Download it again."
  [[ ! -e "$target" ]] || mv "$target" "$work/old.app"
  if ! mv "$work/new.app" "$target"; then
    [[ ! -e "$work/old.app" ]] || mv "$work/old.app" "$target"
    die "could not write $target"
  fi

  # The stock updater would replace this app with the official cmux.
  defaults write "$bundle" SUEnableAutomaticChecks -bool false
  defaults write "$bundle" SUAutomaticallyUpdate -bool false
  defaults write "$bundle" cmux.sparkle.automaticChecksMigration.v2 -bool true

  if [[ -f ~/.config/cmux/sidebars/atc.js ]]; then
    # An update keeps your settings, and brings the parts that belong to the app.
    mkdir -p ~/.local/bin
    install -m 755 "$src/bin/atc-recent" "$src/bin/atc-agent" ~/.local/bin/
    cp "$src/sidebars/atc.js" ~/.config/cmux/sidebars/atc.js
  else
    zsh "$src/install.sh" >/dev/null
  fi
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$target" || true

  echo "Installed $target ($(defaults read "$target/Contents/Info" CMUXCommit 2>/dev/null || echo unknown commit))"
  echo "Open it with: open ${(q)target}"
}

self="${0:A}"
main "$@"
