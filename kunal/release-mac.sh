#!/bin/zsh
# Builds ATC from the current commit and publishes it as the mac-latest release,
# which install-mac.sh downloads. Replaces the previous Mac build there.
set -euo pipefail
cd "${0:A:h}/.."
repo=KunalJha1/atc tag=mac-latest zip=ATC-mac-arm64.zip

[[ "$(uname -m)" == arm64 ]] || { echo "Run this on an Apple silicon Mac." >&2; exit 1 }
[[ -z "$(git status --porcelain --ignore-submodules=dirty)" ]] \
  || { echo "Commit your changes first, so the release matches a commit." >&2; exit 1 }
commit="$(git rev-parse HEAD)"
gh api "repos/$repo/commits/$commit" --silent 2>/dev/null \
  || { echo "Push this commit to $repo first." >&2; exit 1 }

out="$(mktemp -d -t atc-release)"
trap 'rm -rf "$out"' EXIT
./kunal/build.sh --package "$out/$zip"
(cd "$out" && shasum -a 256 "$zip" > "$zip.sha256")
cp kunal/install-mac.sh "$out/"
{ cat kunal/INSTALL-MAC.md; printf '\nBuilt from %s.\n' "$commit" } > "$out/notes.md"

if gh release view "$tag" -R "$repo" >/dev/null 2>&1; then
  gh release edit "$tag" -R "$repo" --title "ATC for Mac" --notes-file "$out/notes.md"
else
  # Not "latest": that one is the Windows installer.
  gh release create "$tag" -R "$repo" --target "$commit" --latest=false \
    --title "ATC for Mac" --notes-file "$out/notes.md"
fi
gh release upload "$tag" -R "$repo" --clobber "$out/$zip" "$out/$zip.sha256" "$out/install-mac.sh"
gh release view "$tag" -R "$repo" --json url --jq .url
