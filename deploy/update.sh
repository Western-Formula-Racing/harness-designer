#!/usr/bin/env bash
# Installs a version of the app and server, and goes back by itself if it does not start.
#
#   update.sh            the newest version of main
#   update.sh <commit>   that one
#   update.sh --back     the one that ran before
. "$(dirname "$(readlink -f "$0")")/common.sh"
alone

# empty before the first installation
current() { if [ -L "$home/current" ]; then basename "$(readlink "$home/current")"; fi; }

# the old server would answer as well, so a step that fails must not be passed over
run_release() {
  rm -f "$home/.current.new" &&
  ln -s "releases/$1" "$home/.current.new" &&
  mv -Tf "$home/.current.new" "$home/current" &&
  install_units &&
  systemctl --user restart "$unit" &&
  healthy
}

was="$(current)"
if [ "${1:-}" = "--back" ]; then
  wanted="$(cat "$home/previous" 2>/dev/null)" || fail "there is no earlier version here"
  [ -d "$home/releases/$wanted" ] || fail "the earlier version $wanted is not here any more"
else
  git -C "$home/source" fetch --quiet --prune origin
  wanted="$(git -C "$home/source" rev-parse --verify --quiet "${1:-origin/main}^{commit}")" || fail "there is no version ${1:-origin/main}"
fi
if [ "$wanted" = "$was" ]; then
  healthy || fail "version $wanted is installed and does not run; see $home/server.log"
  say "Version $wanted is already installed."
  exit 0
fi

if [ ! -d "$home/releases/$wanted" ]; then
  say "Building $wanted. What runs now goes on meanwhile."
  part="$home/releases/.$wanted.part"
  rm -rf "$part"
  mkdir -p "$part"
  trap 'rm -rf "$part"' EXIT
  git -C "$home/source" archive "$wanted" | tar -x -C "$part"
  (
    cd "$part" &&
    npm install --no-save --no-audit --no-fund &&
    npm run build:hosted &&
    rm -rf node_modules &&
    npm ci --prefix server --omit=dev --no-audit --no-fund
  ) || fail "the new version could not be built; ${was:-nothing} goes on running"
  mv "$part" "$home/releases/$wanted"
fi

if [ -n "$was" ]; then
  copy_projects || fail "the projects could not be copied first; $was goes on running"
  say "Copied the projects to $copied"
fi

if run_release "$wanted"; then
  if [ -n "$was" ]; then printf '%s\n' "$was" >"$home/previous"; fi
  say "Version $wanted is running."
else
  tail -n 20 "$home/server.log" >&2 || true
  [ -n "$was" ] || fail "it does not start; see the lines above"
  if run_release "$was"; then
    fail "version $wanted does not start, so $was is running again"
  fi
  fail "neither $wanted nor $was starts; the projects are in $copied"
fi

# this one, the one before, and one more
find "$home/releases" -mindepth 1 -maxdepth 1 -type d -not -name '.*' -printf '%T@ %f\n' | sort -rn | cut -d' ' -f2 |
  grep -vxF -e "$wanted" -e "${was:-$wanted}" | tail -n +2 | while read -r old; do rm -rf "${home:?}/releases/$old"; done || true
