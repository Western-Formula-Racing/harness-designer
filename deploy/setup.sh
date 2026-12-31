#!/usr/bin/env bash
# First installation, as an ordinary user: no sudo, except once for `loginctl enable-linger`,
# which lets the server run while nobody is logged in.
. "$(dirname "$(readlink -f "$0")")/common.sh"

for tool in git node npm curl flock systemctl; do
  command -v "$tool" >/dev/null || fail "$tool is missing"
done
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
  fail "Node 22.18 or newer is needed, and this is $(node -v)"

here="$(dirname "$(readlink -f "$0")")"
mkdir -p "$home/data" "$home/backups" "$home/releases"
if [ ! -d "$home/source" ]; then
  git clone --quiet --no-checkout "$(git -C "$here" remote get-url origin)" "$home/source"
fi
if [ ! -e "$home/settings.env" ]; then
  cp "$here/settings.example.env" "$home/settings.env"
  say "Fill in $home/settings.env, then run this again."
  exit 0
fi

install_units "$here"
systemctl --user enable --quiet harness.service harness-backup.timer
"$here/update.sh" "${1:-origin/main}"
systemctl --user start harness-backup.timer
if [ "$(loginctl show-user "$(id -un)" --property=Linger --value 2>/dev/null)" != yes ]; then
  say "One more step, so that it also runs after a restart: sudo loginctl enable-linger $(id -un)"
fi
