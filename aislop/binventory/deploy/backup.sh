#!/bin/sh
# Runs in the container "backup": daily, now, or restore FILE
set -eu
umask 077

copy_files() {
  for folder in files fonts; do
    [ -d "$1/$folder" ] || continue
    (cd "$1" && find "$folder" -type f ! -name '*.partial') | while read -r file; do
      if [ -e "$2/$file" ] && [ ! "$1/$file" -nt "$2/$file" ]; then continue; fi
      mkdir -p "$2/$(dirname "$file")"
      if ! cp "$1/$file" "$2/$file.partial"; then
        rm -f "$2/$file.partial"
        # Somebody can delete a photo in the meantime.
        if [ -e "$1/$file" ]; then exit 1; fi
        continue
      fi
      mv "$2/$file.partial" "$2/$file"
    done
  done
}

check() {
  node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite");
    const copy = new URL(`file://${process.argv[1]}?immutable=1`);
    const [row] = new DatabaseSync(copy, { readOnly: true }).prepare("PRAGMA integrity_check").all();
    if (row.integrity_check !== "ok") throw new Error(row.integrity_check);
  ' "$1"
}

now() {
  # The database first, so that every photo it names is copied after it.
  name=$(node --disable-warning=ExperimentalWarning dist/server/backup.js)
  check "/backup/$name"
  copy_files /data/files /backup
  find /backup/backups -name '*.db' -mtime "+$BACKUP_DAYS" -delete
  touch /backup/last-success
  echo "Saved $name"
}

daily() {
  while :; do
    if [ -z "$(find /backup -maxdepth 1 -name last-success -mmin -1435)" ]; then
      sh "$0" now || { echo 'The backup failed. Trying again in an hour.' >&2; sleep 2700; }
    fi
    sleep 900
  done
}

restore() {
  if wget -q -T 3 -O /dev/null http://app:8080/healthz 2>/dev/null; then
    echo 'Inventory is running. Stop it first: docker compose stop app backup' >&2
    exit 1
  fi
  name=$(basename "${1:-none}")
  if [ ! -f "/backup/backups/$name" ]; then
    echo 'Name one of these backups, such as: docker compose run --rm backup restore 2026-01-31T04-00-00-000Z.db' >&2
    ls -lh /backup/backups >&2
    exit 1
  fi
  check "/backup/backups/$name"
  if [ -e /data/binventory.db ]; then
    old=/data/before-restore-$(date +%Y%m%d-%H%M%S)
    mkdir "$old"
    mv /data/binventory.db* "$old"
    echo "The database that was there is kept in $old"
  fi
  node --disable-warning=ExperimentalWarning dist/server/restore.js "backups/$name"
  copy_files /backup /data/files
}

"$@"
