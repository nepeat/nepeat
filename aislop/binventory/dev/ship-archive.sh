#!/bin/sh
set -eu
set -o pipefail
export RCLONE_CONFIG=/dev/null

case "$1" in
    base)
        marker=$(rclone lsf -R --files-only --include "????????T??????Z-$2/complete" archive:db/)
        test "$(printf '%s\n' "$marker" | grep -Exc "[0-9]{8}T[0-9]{6}Z-$2/complete")" = 1
        base="archive:db/${marker%/complete}"
        expected=$(rclone cat "$base/complete")
        digest=$(rclone cat "$base/base.tar.gz" | sha256sum)
        test "$expected" = "${digest%% *}  base.tar.gz"
        first=$(rclone cat "$base/base.tar.gz" | tar -xzOf - ./backup_label | awk '/^START WAL LOCATION:/ {print substr($6,1,24)}')
        printf '%s %s\n' "${marker%/complete}" "$first"
        ;;
    wal)
        point=$2
        shift 2
        for segment do
            bytes=$(rclone cat "archive:wal/$segment.gz" | gzip -dc | wc -c)
            test "$bytes" -eq 16777216
        done
        rclone cat "archive:wal/$segment.gz" | gzip -dc | strings | grep -F "$point" >/dev/null
        printf '%s\n' "$segment"
        ;;
    *) exit 2 ;;
esac
