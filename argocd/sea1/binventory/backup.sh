#!/bin/sh
set -eu
umask 077
export RCLONE_CONFIG=/dev/null

replication() {
    export PGHOST=binventory-db-rw PGUSER=streaming_replica PGSSLMODE=verify-full
    export PGSSLROOTCERT=/tls/ca.crt PGSSLCERT=/tls/tls.crt PGSSLKEY=/tls/tls.key
    export PGCONNECT_TIMEOUT=15
}

upload() {
    rclone copyto --immutable --size-only "$1" "$2"
    rclone cat "$2" | cmp - "$1"
}

case "$1" in
    receive)
        replication
        exec pg_receivewal -D /spool --compress=gzip:1 --no-loop
        ;;
    archive)
        cd /spool
        last=$(cat .last 2>/dev/null || true)
        while :; do
            for history in ????????.history ????????.history.gz; do
                [ -f "$history" ] && [ ! -e ".$history.sent" ] || continue
                upload "$history" "archive:wal/$history"
                touch ".$history.sent"
            done
            for segment in ????????????????????????.gz; do
                [ -f "$segment" ] || continue
                if [ "$segment" != "$last" ]; then
                    gzip -t "$segment"
                    upload "$segment" "archive:wal/$segment"
                    printf '%s\n' "$segment" > .next
                    [ -z "$last" ] || rm -f "$last"
                    mv .next .last
                    last=$segment
                fi
                printf 'binventory_wal_archived_timestamp_seconds %s\n' "$(stat -c %Y "$last")" > /status/next
                mv /status/next /status/metrics
            done
            sleep 15
        done
        ;;
    base)
        replication
        pg_basebackup --no-slot --checkpoint=fast -X stream --manifest-checksums=SHA256 -D /work/data
        pg_verifybackup /work/data
        tar -C /work/data -czf /work/base.tar.gz .
        date -u +%Y%m%dT%H%M%SZ > /work/stamp
        ;;
    database)
        target="archive:db/$(cat /work/stamp)-$HOSTNAME"
        upload /work/base.tar.gz "$target/base.tar.gz"
        cd /work
        sha256sum base.tar.gz | rclone rcat "$target/complete"
        ;;
    files)
        export RCLONE_CONFIG_SOURCE_TYPE=s3 RCLONE_CONFIG_SOURCE_NO_CHECK_BUCKET=true
        if [ "$BUCKET_PORT" = 443 ]; then
            export RCLONE_CONFIG_SOURCE_PROVIDER=Cloudflare RCLONE_CONFIG_SOURCE_ENDPOINT="https://$BUCKET_HOST"
        else
            export RCLONE_CONFIG_SOURCE_PROVIDER=Ceph RCLONE_CONFIG_SOURCE_ENDPOINT="http://$BUCKET_HOST:$BUCKET_PORT"
        fi
        export RCLONE_CONFIG_SOURCE_REGION="${BUCKET_REGION:-us-east-1}"
        export RCLONE_CONFIG_SOURCE_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID"
        export RCLONE_CONFIG_SOURCE_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY"
        source="source:$BUCKET_NAME"
        target="archive:files/$(date -u +%Y%m%dT%H%M%SZ)-$HOSTNAME"
        rclone copy --immutable "$source" "$target/data" --log-level EMERGENCY
        rclone check --download "$source" "$target/data" --log-level EMERGENCY
        date -u +%FT%TZ | rclone rcat "$target/complete"
        ;;
    *) exit 2 ;;
esac
