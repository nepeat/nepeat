#!/bin/sh
set -eu
umask 077
export RCLONE_CONFIG=/dev/null
cd /work

snapshot() {
    rclone lsf -R --files-only --include '*/complete' "archive:$1/" > candidates
    awk -F/ -v target="$TARGET" '$2 == "complete" && (target == "latest" || substr($1,1,16) <= target) {print $1}' candidates |
        LC_ALL=C sort | tail -1 > snapshot
    test -s snapshot || { echo 'No completed snapshot before target' >&2; exit 1; }
    cat snapshot
}

case "$1" in
    files)
        snapshot files
        exec sleep 7200
        ;;
    fetch)
        export PATH=/work:$PATH
        case "$TARGET" in
            *-binventory-ship-*) printf '%s\n' "$TARGET" > snapshot; cat snapshot ;;
            *) snapshot db ;;
        esac
        base="archive:db/$(cat snapshot)"
        rclone copyto "$base/base.tar.gz" base.tar.gz
        rclone cat "$base/complete" > complete
        sha256sum -c complete
        mkdir -m 700 data wal
        tar -xzf base.tar.gz -C data
        pg_verifybackup data
        first=$(awk '/^START WAL LOCATION:/ {print substr($6,1,24)}' data/backup_label)
        test "${#first}" = 24
        rclone lsf --files-only archive:wal > segments
        awk -v first="$first" '/\.history(\.gz)?$/ || (/\.gz$/ && "x"substr($0,9,16) >= "x"substr(first,9,16))' segments > wanted
        rclone copy --files-from wanted archive:wal wal
        for f in wal/*.gz; do
            [ ! -f "$f" ] || gzip -t "$f"
        done
        ;;
    postgres)
        cd data
        rm -f postgresql.auto.conf standby.signal
        touch recovery.signal
        printf 'local all postgres trust\n' > pg_hba.conf
        printf '%s\n' "listen_addresses = ''" "unix_socket_directories = '/work'" \
            "max_worker_processes = 32" "max_replication_slots = 32" \
            "recovery_target_action = 'promote'" \
            "restore_command = 'if test -f /work/wal/%f.gz; then gzip -dc /work/wal/%f.gz > %p; else test -f /work/wal/%f && cp /work/wal/%f %p; fi'" > postgresql.conf
        case "$TARGET" in
            latest) ;;
            *-binventory-ship-*)
                pod=${TARGET#*-}
                printf "recovery_target_name = '%s'\nrecovery_target_timeline = 'current'\n" "${pod%-*}" >> postgresql.conf
                ;;
            *)
                instant=$(printf '%s' "$TARGET" | sed -E 's/(....)(..)(..)T(..)(..)(..)Z/\1-\2-\3 \4:\5:\6+00/')
                printf "recovery_target_time = '%s'\n" "$instant" >> postgresql.conf
                ;;
        esac
        exec postgres -D /work/data
        ;;
    *) exit 2 ;;
esac
