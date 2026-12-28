# Recovery

Use this directory, `jq`, Bash and an admin kubeconfig pointing at the recovery cluster.
Keep the data in Kubernetes. The helpers need the two CronJob **definitions**, their
tools ConfigMap, network policies and the two backup Secrets reconciled from Vault.
They do not need a working source database or bucket. If rebuilding, keep the app,
WAL deployment and schedules stopped until cutover, and preserve the original archive.
Do not regenerate the crypt password. The destination key alone cannot decrypt it.

## Database: latest, a UTC time or a pre-migration restore point

```sh
k() { kubectl -n nepeat-binventory "$@"; }
./open-recovery db                    # latest complete base + available WAL
# Or instead: ./open-recovery db 20261228T120000Z
# Or use the exact ./open-recovery db <snapshot> command printed by ship.
k wait pod/recover-db --for=condition=Ready --timeout=15m
k logs recover-db -c fetch
k logs recover-db -c postgres | grep -E 'recovery stopping|redo done|archive recovery complete'
k exec recover-db -- psql -h /work -U postgres -d binventory -c 'SET search_path = binventory, public' -c '\dt'
k exec recover-db -- psql -h /work -U postgres -d binventory -c 'select pg_last_wal_replay_lsn(),pg_last_xact_replay_timestamp()'
```

For a time, choose one after a completed base and before a later archived commit.
The helper selects the newest completed base no later than that time. For a migration,
use the full snapshot name from the private ship log, not its timestamp or `latest`.
That pins the successful Job pod's base and stops on its timeline at the named
restore point (the Job name), even if no later transaction committed. Confirm that
exact name in the PostgreSQL recovery log. Changes after the point are not included.

The helper verifies the base digest and PostgreSQL manifest, fetches WAL and
history, and starts a **new** PostgreSQL cluster with a Unix socket only.
It never joins replication. Check the recovery stop
in the log, replay position, tables, counts and expected records before accepting it.
Latest means the end of contiguous WAL: a missing segment can truncate replay.
If recovery fails or stops early, inspect both logs and use another base or target.
The pod has a two-hour deadline. Delete it before repeating the command.

After migration 0028, check the shared tables in `public` and all schemas in
`SELECT schemaname, count(*) FROM pg_tables GROUP BY 1 ORDER BY 1`. The first
household's tables are in `binventory`; later ones are in `household_<id>`.
Keep the whole database together when restoring it all. The application's database
role must have the same name on the replacement cluster.

## One household alone

For a mistake in one household, while the others go on. Open the copy as above, from a
time before the mistake, then give the number of the household:

```sh
./restore-household 2                 # compares the copy with the live database, changes nothing
./restore-household 2 --apply         # puts the household back as it was in the copy
```

It replaces the tables of that household in one transaction, or nothing if a step fails.
Saves in that household wait meanwhile. Everything that it entered after the copy is
lost, so ask its owner first. People, their sign-ins, invites, print stations and
assistant connections are shared and stay as they are now. A copy from before a later
migration is brought up to date first. Numbers of orders and pick lists that were given
out since then are not given out again.

Attachments that were deleted since the copy are in the file snapshot (see "Files"),
under `files/<number>/`, and under `files/` itself for the first household. The app
answers that a file does not exist until it is copied back to the same key.

Run `node aislop/binventory/dev/ship.ts preflight` from the repository root to
exercise the same gate without a rollout. It requires a ready, streaming WAL receiver
with an archive timestamp at most ten minutes old and a successful new Job from
`binventory-base`. It checks the remote completion marker against the downloaded
base **in the archive pod**, creates a named restore point and switches WAL on
the primary. It waits for the archive to acknowledge that segment, downloads and
checks each compressed segment from the base start through the point and checks
for the marker in the final segment. It rejects timeline changes and ranges over
64 segments (1 GiB at 16 MiB each). A failed check stops the rollout. This checks
archive coverage, not a full replay; continue to rehearse isolated restores.

## Switch file storage

The private replica is an ordinary app bucket, not an archive. Every five minutes
`binventory-mirror` compares keys, sizes, ETags and modification times. It checks
changed objects by reading them back and propagates deletions **last**. R2 uses
its own encryption at rest. Both the app and daily snapshots read the selected
primary; the mirror alone needs both buckets and has no archive credentials.
S3 sets LastModified at write time, so copied static assets can live longer.

Use the following planned switch **in either direction**. Do not just change the
component on a running system: GitOps updates are not atomic. Pause releases and
other writers for the duration. Wait for each Git change to sync before continuing.

1. Fence through Git: set `replicas: 0` in `deployment.yaml` and `suspend: true`
   on `binventory-mirror` and `binventory-files` in `mirror.yaml` and `backup.yaml`.
   Leave PostgreSQL, WAL, base backups and both buckets alone. Verify both schedules
   are suspended and there are no remaining app pods or running/queued file Jobs.
2. Run a final sync from the **old** primary, then check every key, byte, content
   type and user metadata. Run one Job at a time. A timeout or failure is a stop,
   not permission to switch. Inspect `k logs job/<name>` and keep writers fenced.

```sh
k() { kubectl -n nepeat-binventory "$@"; }
k get cronjob binventory-mirror binventory-files
k get pods -l app=binventory
k get jobs
copy_files() {
  local job="file-${1}-$(date +%s)"
  k create job "$job" --from=cronjob/binventory-mirror --dry-run=client -o json |
    jq --arg mode "$1" 'if $mode == "check" then .spec.template.spec.containers[0].args = ["--check"]
        elif $mode == "sync" then . else error("expected check or sync") end' |
    k create -f - &&
  k wait "job/$job" --for=condition=Complete --timeout=31m &&
  k logs "job/$job" && k delete "job/$job"
}
copy_files sync && copy_files check
```

3. Only after `Buckets verified`, replace **one** entry under `components` in
   `kustomization.yaml`: `primary/ceph` → `primary/r2` for Cloudflare, or
   `primary/r2` → `primary/ceph` to return. Stay fenced. Confirm `PRIMARY` is now
   `r2` or `ceph` respectively and the app references only the corresponding
   storage Secret (`binventory-r2` or `binventory-bucket`). Run `copy_files check`
   again; this mode never writes.

```sh
k get cronjob binventory-mirror -o json | jq '.spec.jobTemplate.spec.template.spec.containers[0].env'
k get deploy binventory -o json | jq '.spec.template.spec.containers[0].envFrom'
copy_files check
```

4. Restore `replicas: 1` and both `suspend: false` settings through Git. Check
   readiness, a private file, and a successful scheduled mirror. To undo **after**
   resuming writes, repeat from step 1 in the opposite direction, not just a revert.

Any failed scheduled mirror or an hour without success alerts. Deleting at least
20% of the destination or more than 100 objects stops the run before any writes.
Verify the selected primary and investigate missing data against the last locked
snapshot. Do not bypass the limit or promote an unverified or partial copy.
If the primary is lost, keep both schedules and writers stopped, assess the last
successful copy and snapshot against database references, and recover missing
files before promotion. Never sync from an empty replacement over a surviving copy.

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
