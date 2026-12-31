#!/usr/bin/env bash
# Run on another computer: brings the copies over, because those on the server are lost with its disk.
#
#   fetch-backups.sh <user>@<server> <folder>
set -euo pipefail
[ $# -eq 2 ] || { echo "fetch-backups.sh <user>@<server> <folder>" >&2; exit 2; }
mkdir -p "$2"
# nothing is ever deleted here: a copy that was lost or damaged over there stays whole
rsync -a --ignore-existing --exclude='.*' "$1:harness/backups/" "$2/"
newest="$(find "$2" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort | tail -n 1)"
[ -n "$newest" ] || { echo "Stopped: there are no copies on the server" >&2; exit 1; }
echo "Newest copy: $newest"
