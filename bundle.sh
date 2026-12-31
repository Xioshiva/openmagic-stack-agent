#!/bin/sh
# Puts the game page with the AI agent into one HTML file, see web/bundle.sh:
# web/engine/crates/wasm/build.sh web && ./bundle.sh game.html
set -eu
"$(dirname "$0")/web/bundle.sh" "${1:?usage: bundle.sh OUTPUT.html}" "$(dirname "$0")/start.js"
