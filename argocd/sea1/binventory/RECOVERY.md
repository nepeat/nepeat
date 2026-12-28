# Recovery

Use this directory, `jq`, Bash and an admin kubeconfig pointing at the recovery cluster.
Keep the data in Kubernetes. The helpers need the two CronJob **definitions**, their
tools ConfigMap, network policies and the two backup Secrets reconciled from Vault.
They do not need a working source database or bucket. If rebuilding, keep the app,
WAL deployment and schedules stopped until cutover, and preserve the original archive.
Do not regenerate the crypt password. The destination key alone cannot decrypt it.

## Database: latest or a minute in UTC

```sh
k() { kubectl -n nepeat-binventory "$@"; }
./open-recovery db                    # latest complete base + available WAL
# Or instead: ./open-recovery db 20261228T120000Z
k wait pod/recover-db --for=condition=Ready --timeout=15m
k logs recover-db -c fetch
k logs recover-db -c postgres | grep -E 'recovery stopping|redo done|archive recovery complete'
k exec recover-db -- psql -h /work -U postgres -d binventory -c '\dt'
k exec recover-db -- psql -h /work -U postgres -d binventory -c 'select pg_last_wal_replay_lsn(),pg_last_xact_replay_timestamp()'
```

Use a target after a completed base and before a later archived commit. The helper
chooses the newest completed base no later than the target, verifies both its digest
and PostgreSQL manifest, fetches WAL and history, and starts a **new** PostgreSQL
cluster with a Unix socket only. It never joins replication. Check the recovery stop
in the log, replay position, tables, counts and expected records before accepting it.
Latest means the end of contiguous WAL: a missing segment can truncate replay.
If recovery fails or stops early, inspect both logs and use another base or target.
The pod has a two-hour deadline. Delete it before repeating the command.

## Files: one object or a full snapshot

```sh
./open-recovery files                 # or: ./open-recovery files 20261228T120000Z
k wait pod/recover-files --for=condition=Ready --timeout=5m
k exec -it recover-files -- sh
export RCLONE_CONFIG=/dev/null
src="archive:files/$(cat /work/snapshot)/data"
rclone lsf -R "$src"                  # choose a key relative to the snapshot
key='path/to/file'
rclone copyto "$src/$key" /work/recovered
sha256sum /work/recovered
exit
```

Snapshots are independent. Use the last complete one before deletion or replacement.
The shell has no source bucket credentials. A full recovery needs a **new, empty**
bucket. Do not sync over the original. Check references for uploads changed between
the selected database and file times.

## Cutover after an incident only

Fence all writers through GitOps. Provision a replacement CNPG cluster with the same
major, owner and database, and a fresh bucket claim. Allow the recovery pods temporary
egress only to the replacement services and allow the replacement database to accept
the database recovery pod. Mount its CA and application credentials, and the replacement
claim's ConfigMap and Secret in the file recovery pod. Recreate the pods with these
mounts before restoring; do not use the source credentials.

```sh
# In recover-db, with PGHOST, PGUSER, PGPASSWORD, PGSSLROOTCERT for the replacement
export PGSSLMODE=verify-full
PGSSLMODE=disable pg_dump -h /work -U postgres -Fc -f /work/database.dump binventory
pg_restore --exit-on-error --no-owner --no-privileges -d binventory /work/database.dump
# In recover-files, with src as above and the new claim's BUCKET_* and AWS_* variables
export RCLONE_CONFIG_NEW_TYPE=s3 RCLONE_CONFIG_NEW_PROVIDER=Ceph RCLONE_CONFIG_NEW_ENV_AUTH=true
export RCLONE_CONFIG_NEW_ENDPOINT="http://$BUCKET_HOST:$BUCKET_PORT"
export RCLONE_CONFIG_NEW_REGION="${BUCKET_REGION:-us-east-1}"
rclone copy --immutable "$src" "new:$BUCKET_NAME"
rclone check --download "$src" "new:$BUCKET_NAME"
# For a single file instead, use rclone copyto --immutable "$src/$key" "new:$BUCKET_NAME/$key"
```

Verify application counts, checksums, ownership and migrations privately. For database-only
recovery leave the upload claim unchanged. Switch the app's Secret, CA and claim references
in Git, remove temporary access, and start the matching app version. Start backups with
a fresh destination prefix and an empty spool to avoid reusing WAL names. Take a new base
and verify recovery before retiring any old storage.

```sh
k delete pod recover-db recover-files --ignore-not-found --wait
```

## Operations

`pg_receivewal` follows the primary via the replication certificate, with no slot.
It keeps its resume point in a separate bounded PVC. The uploader only acknowledges
closed, read-back-verified files. Daily `pg_basebackup --no-slot` includes its own WAL.
Both jobs and the stream use rclone crypt. The lock and expiration include extra time for
the base preceding the 30-day recovery window. Check the WAL timestamp and both jobs:

```sh
k get cronjob binventory-base binventory-files
k logs deploy/binventory-wal -c receive --tail=20
k logs deploy/binventory-wal -c archive --tail=20
k exec deploy/binventory-wal -c archive -- df -h /spool
k exec deploy/binventory-wal -c archive -- cat /status/metrics
```

Fix storage or connectivity first. If the receiver needs a segment the primary has
already recycled, preserve the old spool, start a new empty spool and immediately run
`k create job --from=cronjob/binventory-base "base-$(date +%s)"`. Mark the gap and
test a restore; never assume PITR across it. Retain both Vault entries independently
of the workload and keep the decryption material in the disaster-recovery escrow.
