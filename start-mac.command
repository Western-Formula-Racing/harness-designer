#!/bin/bash
# Double-click to start Harness Designer on a Mac. On Linux, run ./start-mac.command
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null && [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi
if ! command -v node >/dev/null; then
  echo "Node.js is not installed. Get the LTS version from https://nodejs.org, then start again."
  read -r -p "Press Enter to close."
  exit 1
fi
node scripts/start.mjs || read -r -p "Press Enter to close."
