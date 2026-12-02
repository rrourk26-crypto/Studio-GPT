#!/usr/bin/env bash
# Studio GPT Linux launcher
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo
echo "  Starting Studio GPT..."
echo

if command -v node >/dev/null 2>&1; then
    NODE="$(command -v node)"
elif command -v nodejs >/dev/null 2>&1; then
    NODE="$(command -v nodejs)"
else
    echo "  Node.js was not found."
    echo "  Install the Node.js LTS package for your Linux distribution,"
    echo "  then run this launcher again."
    echo
    read -r -p "Press Enter to close..."
    exit 1
fi

if [[ ! -f "$ROOT/studio-server.js" ]]; then
    echo "  ERROR: studio-server.js was not found in:"
    echo "  $ROOT"
    echo
    read -r -p "Press Enter to close..."
    exit 1
fi

echo "  Using: $NODE"
echo "  Studio will open in your browser when ready."
echo "  Keep this terminal open while Studio is running."
echo "  Press Ctrl+C to stop Studio."
echo

exec "$NODE" "$ROOT/studio-server.js" "$@"
