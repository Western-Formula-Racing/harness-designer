# Shared by the scripts in this folder. Everything is kept under one folder of the user that runs it.
set -euo pipefail
umask 077

home="${HARNESS_HOME:-$HOME/harness}"
unit=harness.service

say() { printf '%s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

# one of these scripts at a time
alone() {
  mkdir -p "$home"
  exec 9>"$home/.lock"
  flock -n 9 || fail "another update or backup is running"
}

# reads one setting without running the file as a script. Quotes around it do not count, as for systemd
setting() {
  sed -n "s/^$1=//p" "$home/settings.env" 2>/dev/null |
    sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/" | tail -n 1
}

# from the version that is installed, or from the folder given
install_units() {
  local from="${1:-$home/current/deploy}"
  # each step only after the one before: in a condition bash does not stop by itself
  mkdir -p "$HOME/.config/systemd/user" &&
  install -m 644 "$from"/harness.service "$from"/harness-backup.service "$from"/harness-backup.timer "$HOME/.config/systemd/user/" &&
  systemctl --user daemon-reload
}

healthy() {
  local port host tries
  port="$(setting HARNESS_PORT)"
  host="$(setting HARNESS_HOST)"
  case "$host" in "" | 0.0.0.0 | ::) host=127.0.0.1 ;; *:*) host="[$host]" ;; esac
  for ((tries = 0; tries < 30; tries++)); do
    if curl -fsS -m 5 -o /dev/null "http://$host:${port:-7100}/healthz" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

# Copies everything to a folder named by the time, and reads it back. The folder gets its name only
# once that is done. Sets `copied`, and `damaged` when a project in it cannot be opened: the copy then
# has its files as they are and a file `damaged`, and older copies are the only good ones.
copy_projects() {
  copied="$home/backups/$(date -u +%Y-%m-%dT%H%M%SZ)"
  damaged=""
  local data need free part
  data="$(setting HARNESS_DATA)"
  data="${data:-$home/data}"
  mkdir -p "$home/backups"
  if [ -e "$copied" ]; then
    say "There is a copy from this very second already, so the clock was put back: $copied"
    return 1
  fi
  # only one of these scripts runs at a time, so these were cut short
  find "$home/backups" -mindepth 1 -maxdepth 1 -type d -name '.*.unfinished' -exec rm -rf {} +
  # with the slash also when it is a link to another disk
  need="$(du -sk "$data/" | cut -f1)"
  free="$(df -Pk "$home/backups" | awk 'NR==2 {print $4}')"
  if [ "$free" -le $((need + 1048576)) ]; then
    say "A copy would leave less than 1 GB for the projects"
    return 1
  fi
  part="$home/backups/.$(basename "$copied").unfinished"
  if ! HARNESS_DATA="$data" node "$home/current/server/main.ts" --backup "$part"; then
    if [ ! -d "$part" ]; then
      # half a copy, under the name it has while it is made, would keep the room that is needed to go on
      rm -rf "$home/backups/.$(basename "$part").unfinished"
      return 1
    fi
    damaged=yes
    # without it this one would be taken for a good copy
    touch "$part/damaged" || { rm -rf "$part"; return 1; }
  fi
  mv "$part" "$copied"
}
