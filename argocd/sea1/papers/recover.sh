#!/bin/sh
set -eu
umask 077
export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=EMERGENCY
cd /work

snapshot() {
    rclone lsf -R --files-only --include '*/complete' "archive:$1/" > candidates
    LC_ALL=C sort -r candidates > newest
    while IFS=/ read -r name marker; do
        [ "$marker" = complete ] || continue
        [ "$TARGET" = latest ] || [ ! "${name%%-*}" \> "$TARGET" ] || continue
        if [ "$1" = files ]; then
            rclone cat "archive:files/$name/complete" > ended
            finished=$(tr -d ':-' < ended)
            echo "$finished" | grep -Eq '^[0-9]{8}T[0-9]{6}Z$'
            [ "$TARGET" = latest ] || [ ! "$finished" \> "$TARGET" ] || continue
            echo "File snapshot completed $finished"
        fi
        echo "$name" > "$1-snapshot"
        echo "Selected $1 snapshot $name"
        return
    done < newest
    echo "No complete $1 snapshot by target" >&2
    exit 1
}

case "$1" in
    files)
        snapshot files
        source="archive:files/$(cat files-snapshot)/data"
        mkdir files
        rclone copy "$source" files
        rclone check --download "$source" files
        echo "File snapshot verified by download"
        ;;
    fetch)
        export PATH=/work:$PATH
        snapshot db
        base="archive:db/$(cat db-snapshot)"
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
            *)
                instant=$(printf '%s' "$TARGET" | sed -E 's/(....)(..)(..)T(..)(..)(..)Z/\1-\2-\3 \4:\5:\6+00/')
                printf "recovery_target_time = '%s'\n" "$instant" >> postgresql.conf
                ;;
        esac
        exec postgres -D /work/data
        ;;
    verify)
        cd files
        query() { psql -XAt -v ON_ERROR_STOP=1 -h /work -U postgres -d papers -c "$1"; }
        sources='SELECT sha256 FROM public.papers'
        for table in photo_files upload_photos; do
            present=$(query "SELECT to_regclass('public.$table') IS NOT NULL")
            if [ "$present" = t ]; then sources="$sources UNION SELECT sha256 FROM public.$table"; fi
        done
        paths=$(query "SELECT to_regclass('public.original_paths') IS NOT NULL")
        if [ "$paths" = t ]; then
            query "SELECT sha256,coalesce(generation,0) FROM ($sources) files LEFT JOIN public.original_paths USING(sha256)" > ../hashes
        else
            query "SELECT sha256,0 FROM ($sources) files" > ../hashes
        fi
        awk -F'|' 'NF!=2 || length($1)!=64 || $1 ~ /[^a-f0-9]/ || $2 !~ /^[0-9]+$/ {exit 1}
             {print $1 "  originals/" substr($1,1,2) "/" $1 ($2=="0" ? "" : "." $2)}' ../hashes > ../manifest
        if [ -s ../manifest ] && ! sha256sum --quiet -c ../manifest >/dev/null 2>&1; then
            echo "Original missing or damaged; do not promote this pair" >&2
            exit 1
        fi
        echo "Verified $(wc -l < ../manifest) database references by SHA-256"
        ;;
    *) exit 2 ;;
esac
