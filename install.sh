#!/usr/bin/env bash
# Spiceify Stats + Spiceify Crossfade — installer for macOS and Linux.
#
# Copies the background listener extension, the Custom App dashboard and the
# standalone Crossfade extension into your Spicetify config folder, registers
# them in the Spicetify config and applies the changes.
#
# Usage:
#   ./install.sh                   # Spiceify Stats + Spiceify Crossfade
#   ./install.sh --stats-only      # only Spiceify Stats (extension + custom app)
#   ./install.sh --crossfade-only  # only Spiceify Crossfade (extension)
#
# Config dir resolution (matches Spicetify CLI):
#   1. $SPICETIFY_CONFIG if set
#   2. $XDG_CONFIG_HOME/spicetify (Linux) or ~/.config/spicetify

set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./install.sh [--stats-only | --crossfade-only]

  (no option)        install Spiceify Stats (listener + dashboard) and Spiceify Crossfade
  --stats-only       install only Spiceify Stats
  --crossfade-only   install only Spiceify Crossfade
  -h, --help         show this help
EOF
}

INSTALL_STATS=1
INSTALL_CROSSFADE=1
for arg in "$@"; do
  case "$arg" in
    --stats-only) INSTALL_STATS=1; INSTALL_CROSSFADE=0 ;;
    --crossfade-only) INSTALL_STATS=0; INSTALL_CROSSFADE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "${SPICETIFY_CONFIG:-}" ]]; then
  CONFIG_DIR="$SPICETIFY_CONFIG"
elif [[ "$(uname -s)" == "Darwin" ]]; then
  CONFIG_DIR="$HOME/.config/spicetify"
else
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/spicetify"
fi

STATS_EXT_SRC="$REPO_DIR/extension/spiceify-stats.js"
APP_SRC="$REPO_DIR/custom-app"
CROSSFADE_SRC="$REPO_DIR/crossfade/spiceify-crossfade.js"
EXT_DST="$CONFIG_DIR/Extensions"
APP_DST="$CONFIG_DIR/CustomApps/spiceify-stats"

if [[ "$INSTALL_STATS" == "1" && ( ! -f "$STATS_EXT_SRC" || ! -d "$APP_SRC" ) ]]; then
  echo "error: could not find extension/spiceify-stats.js and custom-app/ next to this script." >&2
  echo "       Run the script from a clone/download of the spiceify-stats repo." >&2
  exit 1
fi
if [[ "$INSTALL_CROSSFADE" == "1" && ! -f "$CROSSFADE_SRC" ]]; then
  echo "error: could not find crossfade/spiceify-crossfade.js next to this script." >&2
  echo "       Run the script from a clone/download of the spiceify-stats repo." >&2
  exit 1
fi

if ! command -v spicetify >/dev/null 2>&1; then
  echo "error: the Spicetify CLI was not found in PATH." >&2
  echo "       Install Spicetify first: https://spicetify.app/docs/getting-started" >&2
  exit 1
fi

echo "==> Installing into $CONFIG_DIR"
mkdir -p "$EXT_DST"

if [[ "$INSTALL_STATS" == "1" ]]; then
  mkdir -p "$APP_DST"
  cp "$STATS_EXT_SRC" "$EXT_DST/spiceify-stats.js"
  for f in index.js UI.js Tabs.js App.js manifest.json style.css; do
    cp "$APP_SRC/$f" "$APP_DST/$f"
  done
  echo "==> Registering Spiceify Stats (listener extension + custom app)"
  spicetify config extensions spiceify-stats.js
  spicetify config custom_apps spiceify-stats
fi

if [[ "$INSTALL_CROSSFADE" == "1" ]]; then
  cp "$CROSSFADE_SRC" "$EXT_DST/spiceify-crossfade.js"
  echo "==> Registering Spiceify Crossfade (extension)"
  spicetify config extensions spiceify-crossfade.js
fi

echo "==> Applying Spicetify changes"
spicetify apply

echo
echo "Done. Installed:"
if [[ "$INSTALL_STATS" == "1" ]]; then
  echo "  - Spiceify Stats: click \"Spiceify Stats\" in the left sidebar; plays count automatically after 30s (or 50% of short tracks)."
fi
if [[ "$INSTALL_CROSSFADE" == "1" ]]; then
  echo "  - Spiceify Crossfade: click the crossfade button in the playbar (right side) to turn Spotify's native crossfade on/off and set its 1–12 s length."
fi
echo "  - If Spotify was already open, quit and reopen it to load the changes."
echo
echo "Uninstall:"
if [[ "$INSTALL_STATS" == "1" ]]; then
  echo "  spicetify config extensions spiceify-stats.js-"
  echo "  spicetify config custom_apps spiceify-stats-"
fi
if [[ "$INSTALL_CROSSFADE" == "1" ]]; then
  echo "  spicetify config extensions spiceify-crossfade.js-"
fi
echo "  spicetify apply"
if [[ "$INSTALL_STATS" == "1" ]]; then
  echo "  rm -f \"$EXT_DST/spiceify-stats.js\""
  echo "  rm -rf \"$APP_DST\""
fi
if [[ "$INSTALL_CROSSFADE" == "1" ]]; then
  echo "  rm -f \"$EXT_DST/spiceify-crossfade.js\""
fi
