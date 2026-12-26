#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Renders the PNG app icons in public/icons/ from the SVGs in design/logo/, and the link preview
# image public/og.png from design/social/og.svg, with headless Chrome.
# Run from the repository root on macOS: sh scripts/render-icons.sh
set -eu

CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
OUT=public/icons
mkdir -p "$OUT"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# render <svg> <size> <png>: transparent background, so rounded icons keep clear corners.
# Headless Chrome clamps small windows, so it renders at 1024 and ImageMagick scales down.
render() {
  "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --default-background-color=00000000 --window-size=1024,1024 \
    --screenshot="$TMP/big.png" "file://$PWD/$1" >/dev/null 2>&1
  magick "$TMP/big.png" -filter Lanczos -resize "$2x$2" -strip "$3"
}

render design/logo/leaflet-dark.svg 192 "$OUT/icon-192.png"
render design/logo/leaflet-dark.svg 512 "$OUT/icon-512.png"
render design/logo/leaflet-dark.svg 32 "$OUT/favicon-32.png"
render design/logo/leaflet-dark-full-bleed.svg 512 "$OUT/maskable-512.png"
render design/logo/leaflet-dark-full-bleed.svg 180 "$OUT/apple-touch-icon.png"

# The link preview image: rendered at its own 1200x630 size with the system fonts baked in,
# then reduced to a 256 colour palette to keep it small.
"$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1200,630 --screenshot="$TMP/og.png" "file://$PWD/design/social/og.svg" >/dev/null 2>&1
magick "$TMP/og.png" -strip -colors 256 PNG8:public/og.png
