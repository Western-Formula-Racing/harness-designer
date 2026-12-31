#!/usr/bin/env bash
# Makes a copy of all projects while the server runs, and reads it back.
# Keeps every copy of the last two days, then for 60 days the newest of each day, and the newest whole
# one of that day when a project in the newest is damaged. While a project is damaged these are kept for
# good, because the last good copy of it may be an old one. The same while no copy can be made, but the
# others go all the same: on a full disk they are what is in the way.
. "$(dirname "$(readlink -f "$0")")/common.sh"
alone

[ -e "$home/current" ] || fail "nothing is installed in $home"
failed=""
copy_projects || failed=yes
if [ -z "$damaged$failed" ]; then
  say "Copied to $copied"
  date >"$home/.last-backup"
fi

days=0
last=""
while read -r name; do
  day="${name%%T*}"
  keep=""
  if [ "$day" != "$last" ]; then
    days=$((days + 1))
    last="$day"
    whole=""
    keep=yes
  fi
  if [ -z "$whole" ] && [ ! -e "$home/backups/$name/damaged" ]; then
    whole=yes
    keep=yes
  fi
  if [ "$days" -le 2 ]; then
    keep=yes
  elif [ "$days" -gt 60 ] && [ -z "$damaged$failed" ]; then
    keep=""
  fi
  [ -n "$keep" ] || rm -rf "${home:?}/backups/$name"
done < <(find "$home/backups" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -printf '%f\n' | sort -r)
# in place, because the server has them open
for log in "$home/server.log" "$home/backup.log"; do
  if [ -f "$log" ] && [ "$(stat -c %s "$log")" -gt 5000000 ]; then
    tail -c 1000000 "$log" >"$log.old"
    truncate -s 0 "$log"
  fi
done
[ -z "$failed" ] || fail "the copy could not be made"
[ -z "$damaged" ] || fail "a project is damaged, see above. Copies of every day are kept until that is put right"
