#!/usr/bin/env bash
# Spiceify Stats — installer for macOS and Linux.
#
# Copies the background listener extension and the Custom App into your
# Spicetify config folder, registers both in the Spicetify config and applies
# the changes.
#
# Config dir resolution (matches Spicetify CLI):
#   1. $SPICETIFY_CONFIG if set
#   2. $XDG_CONFIG_HOME/spicetify (Linux) or ~/.config/spicetify

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "${SPICETIFY_CONFIG:-}" ]]; then
  CONFIG_DIR="$SPICETIFY_CONFIG"
elif [[ "$(uname -s)" == "Darwin" ]]; then
  CONFIG_DIR="$HOME/.config/spicetify"
else
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/spicetify"
fi

EXT_SRC="$REPO_DIR/extension/spiceify-stats.js"
APP_SRC="$REPO_DIR/custom-app"
EXT_DST="$CONFIG_DIR/Extensions"
APP_DST="$CONFIG_DIR/CustomApps/spiceify-stats"

if [[ ! -f "$EXT_SRC" || ! -d "$APP_SRC" ]]; then
  echo "error: could not find the extension/ and custom-app/ folders next to this script." >&2
  echo "       Run the script from a clone/download of the spiceify-stats repo." >&2
  exit 1
fi

if ! command -v spicetify >/dev/null 2>&1; then
  echo "error: the Spicetify CLI was not found in PATH." >&2
  echo "       Install Spicetify first: https://spicetify.app/docs/getting-started" >&2
  exit 1
fi

echo "==> Installing Spiceify Stats into $CONFIG_DIR"

mkdir -p "$EXT_DST" "$APP_DST"
cp "$EXT_SRC" "$EXT_DST/spiceify-stats.js"

for f in index.js UI.js Tabs.js App.js manifest.json style.css; do
  cp "$APP_SRC/$f" "$APP_DST/$f"
done

echo "==> Registering extension + custom app"
spicetify config extensions spiceify-stats.js
spicetify config custom_apps spiceify-stats

echo "==> Applying Spicetify changes"
spicetify apply

cat <<EOF

Spiceify Stats is installed.

  - If Spotify was already open, quit and reopen it, then click "Spiceify Stats" in the left sidebar.
  - Play music for 30+ seconds per track; plays are counted automatically.
  - Right-click any track/album/artist -> "Spicetify Stats: how many times have I listened?"

Uninstall:
  spicetify config extensions spiceify-stats.js- custom_apps spiceify-stats-
  spicetify apply
  rm -rf "$CONFIG_DIR/Extensions/spiceify-stats.js" "$CONFIG_DIR/CustomApps/spiceify-stats"
EOF
