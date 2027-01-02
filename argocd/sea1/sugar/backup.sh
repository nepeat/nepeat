#!/bin/sh
# Sugar SQLite backup and restore tools. snapshot and install run in the sugar-server
# image (node:sqlite); upload, list and fetch run in the rclone image. See README.md.
set -eu
umask 077
export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=EMERGENCY

dest_config() {
    export RCLONE_CONFIG_DEST_TYPE=s3 RCLONE_CONFIG_DEST_NO_CHECK_BUCKET=true
    export RCLONE_CONFIG_DEST_PROVIDER=Ceph
    export RCLONE_CONFIG_DEST_ENDPOINT="http://$BUCKET_HOST:$BUCKET_PORT"
    export RCLONE_CONFIG_DEST_REGION="${BUCKET_REGION:-us-east-1}"
    export RCLONE_CONFIG_DEST_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID"
    export RCLONE_CONFIG_DEST_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY"
    dest="dest:$BUCKET_NAME"
}

# Keep the newest 14 snapshots and, behind them, every 7th up to the 70th: about
# daily 14 + weekly 8 with one run a day. The list is newest first.
prune() {
    dirs=$(rclone lsf --dirs-only "$dest/" | sed 's#/*$##' | grep -E '^sugar-[0-9]{8}T[0-9]{6}Z$' | sort -r)
    keep=$(printf '%s\n' "$dirs" | awk 'NR <= 14 || (NR <= 70 && (NR - 14) % 7 == 1)')
    printf '%s\n' "$dirs" | while IFS= read -r dir; do
        [ -n "$dir" ] || continue
        printf '%s\n' "$keep" | grep -qxF "$dir" || rclone purge "$dest/$dir"
    done
}

check() {
    node -e '
        const { DatabaseSync } = require("node:sqlite");
        const copy = new DatabaseSync(process.argv[1], { readOnly: true });
        const result = copy.prepare("PRAGMA integrity_check").get().integrity_check;
        copy.close();
        if (result !== "ok") {
            console.error(`integrity_check: ${result}`);
            process.exit(1);
        }
        console.log(`${process.argv[1]}: integrity ok`);
    ' "$1"
}

case "$1" in
    # node:sqlite's online backup copies a consistent snapshot of the live database
    # (the same API binventory used before its PostgreSQL move); the live pod's WAL is
    # untouched. The source is opened read-only, so the backup cannot write to the
    # database; the mount is read-write only so SQLite can create -shm/-wal when the app
    # pod is down and the database was closed cleanly. Check the copy, not the source.
    snapshot)
        stamp=$(date -u +%Y%m%dT%H%M%SZ)
        node -e '
            const { backup, DatabaseSync } = require("node:sqlite");
            const source = new DatabaseSync(process.env.SUGAR_DB, { readOnly: true });
            source.exec("PRAGMA busy_timeout=5000");
            backup(source, "/work/sugar.sqlite").then(() => {
                source.close();
                const copy = new DatabaseSync("/work/sugar.sqlite", { readOnly: true });
                const check = copy.prepare("PRAGMA integrity_check").get().integrity_check;
                copy.close();
                if (check !== "ok") {
                    console.error(`integrity_check: ${check}`);
                    process.exit(1);
                }
            }).catch((error) => {
                console.error(error instanceof Error ? error.message : String(error));
                process.exit(1);
            });
        '
        gzip -9 /work/sugar.sqlite
        printf '%s\n' "$stamp" > /work/stamp
        ;;
    upload)
        dest_config
        stamp=$(cat /work/stamp)
        target="$dest/sugar-$stamp"
        rclone copyto --immutable --size-only /work/sugar.sqlite.gz "$target/sugar.sqlite.gz"
        rclone cat "$target/sugar.sqlite.gz" | cmp - /work/sugar.sqlite.gz
        cd /work
        sha256sum sugar.sqlite.gz | rclone rcat "$target/complete"
        echo "Verified $target"
        prune
        ;;
    list)
        dest_config
        rclone lsf --dirs-only "$dest/" | sed 's#/*$##' | grep -E '^sugar-[0-9]{8}T[0-9]{6}Z$' | sort -r
        ;;
    fetch)
        dest_config
        case "${2:?snapshot timestamp required}" in *[!0-9A-Za-z]*) exit 2 ;; esac
        target="$dest/sugar-$2"
        rclone cat "$target/complete" > /work/complete
        grep -Eq '^[0-9a-f]{64}  sugar\.sqlite\.gz$' /work/complete
        rclone copyto "$target/sugar.sqlite.gz" /work/sugar.sqlite.gz
        cd /work && sha256sum -c complete
        ;;
    # Installs the fetched snapshot into $SUGAR_DB. The previous file is kept beside it;
    # its -wal and -shm are removed so SQLite cannot replay them onto the restored file.
    install)
        gunzip /work/sugar.sqlite.gz
        check /work/sugar.sqlite
        db=${SUGAR_DB:-/data/sugar.sqlite}
        before="$db.before-$(date -u +%Y%m%dT%H%M%SZ)"
        if [ -e "$db" ]; then mv "$db" "$before"; fi
        rm -f "$db-wal" "$db-shm"
        cp /work/sugar.sqlite "$db.restore"
        sync
        mv "$db.restore" "$db"
        echo "Restored $db; the previous database, if any, is $before"
        ;;
    *) exit 2 ;;
esac
