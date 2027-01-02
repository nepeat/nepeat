#!/bin/sh
set -eu -o pipefail
umask 077
export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=EMERGENCY
test "${RCLONE_CONFIG_ARCHIVE_TYPE:?}" = crypt
test -n "${RCLONE_CONFIG_ARCHIVE_REMOTE:?}"
test -n "${RCLONE_CONFIG_ARCHIVE_PASSWORD:?}"
test -n "${RCLONE_CONFIG_ARCHIVE_PASSWORD2:?}"

snapshot() {
    cd /data || return 1
    set -- accounts.json pages attic media media_attic media_meta meta
    test -s accounts.json || return 1
    test -n "$(find pages -type f -name '*.txt' -print -quit)" || return 1
    special=$(find "$@" ! -type d ! -type f -print -quit) || return 1
    test -z "$special" || return 1
    tar -cf - "$@"
}

case "$1" in
    backup)
        target="archive:wiki/$(date -u +%Y%m%dT%H%M%SZ)-${HOSTNAME:?}"
        echo "Uploading encrypted snapshot"
        snapshot 2>/dev/null | gzip -1 | rclone rcat "$target/data.tar.gz"
        echo "Reading back and checking against CephFS"
        uploaded=$(rclone cat "$target/data.tar.gz" | gzip -dc | sha256sum)
        current=$(snapshot 2>/dev/null | sha256sum)
        if [ "$current" != "$uploaded" ]; then
            echo "Data changed or archive verification failed; retry with a new snapshot" >&2
            exit 1
        fi
        printf '%s\n' "$uploaded" | rclone rcat "$target/complete"
        test "$(rclone cat "$target/complete")" = "$uploaded"
        echo "Verified $target"
        ;;
    list)
        rclone lsf -R --files-only --include '*/complete' archive:wiki | sort
        ;;
    restore)
        case "${2:?snapshot ID required}" in
            *[!a-zA-Z0-9-]*) exit 2 ;;
        esac
        cd /restore
        existing=$(find . -mindepth 1 -print -quit)
        test -z "$existing"
        target="archive:wiki/$2"
        expected=$(rclone cat "$target/complete")
        printf '%s\n' "$expected" | grep -Eq '^[0-9a-f]{64}  -$'
        trap 'rm -f data.tar' EXIT
        rclone cat "$target/data.tar.gz" | gzip -dc > data.tar
        test "$(sha256sum < data.tar)" = "$expected"
        tar -xokf data.tar
        test -s accounts.json
        ;;
    *) exit 2 ;;
esac
