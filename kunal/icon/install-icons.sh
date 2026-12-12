#!/bin/zsh
# Renders the airplane icon into every cmux app-icon asset, plus icon.png for Windows Terminal.
set -euo pipefail
cd "${0:A:h}/../.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
swiftc -O -o "$tmp/render" kunal/icon/main.swift
for set in AppIcon AppIcon-Debug; do
  for f in Assets.xcassets/$set.appiconset/*.png; do
    name="${f:t:r}"; mode=light
    [[ "$name" == *_dark || "$set" == AppIcon-Debug ]] && mode=dark
    base="${name%_dark}"; px="${base%@2x}"
    [[ "$base" == *@2x ]] && px=$((px * 2))
    "$tmp/render" "$f" "$px" "$mode"
  done
done
for mode in Light Dark; do
  f=Assets.xcassets/AppIcon$mode.imageset/AppIcon$mode.png
  px=$(sips -g pixelWidth "$f" | awk '/pixelWidth/{print $2}')
  "$tmp/render" "$f" "$px" "${mode:l}"
done
"$tmp/render" kunal/icon/icon.png 256 dark
