# Papers recovery

The database and original files have different recovery points. **Do not
promote a database until every referenced original has been verified.**
An intact database does not contain the original file bytes.

## Before the first upload

1. Provision a **dedicated private** Cloudflare R2 Standard bucket. Disable
   public access, protect the bucket against destruction and lock the entire
   bucket against deletion and overwrite for 32 days. Expire objects at 32 days
   and abort incomplete multipart uploads after one day. Verify the lock with
   a disposable object using the bucket-scoped Object Read & Write token.
   Lifecycle expiry continues even if backups stop. Cloudflare administrators
   can change the lock.
2. Configure VaultAuth `papers` for the namespace. Set these KV v2 fields on
   mount `secret`, with values as strings. Do not reuse another app's bucket,
   token or encryption key.

   | Path | Fields |
   |---|---|
   | `app/papers/backup` | `RCLONE_CONFIG_DEST_TYPE=s3`, `RCLONE_CONFIG_DEST_PROVIDER=Cloudflare`, `RCLONE_CONFIG_DEST_REGION=auto`, `RCLONE_CONFIG_DEST_NO_CHECK_BUCKET=true` |
   | `app/papers/backup` | `RCLONE_CONFIG_DEST_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `RCLONE_CONFIG_DEST_ACCESS_KEY_ID` and `RCLONE_CONFIG_DEST_SECRET_ACCESS_KEY` from the scoped S3 credentials |
   | `app/papers/backup` | `RCLONE_CONFIG_ARCHIVE_TYPE=crypt`, `RCLONE_CONFIG_ARCHIVE_REMOTE=dest:<bucket>` |
   | `app/papers/crypt` | `RCLONE_CONFIG_ARCHIVE_PASSWORD` and `RCLONE_CONFIG_ARCHIVE_PASSWORD2`, each generated independently with `openssl rand -hex 32 \| rclone obscure -` (strip trailing newlines) |

   Escrow the crypt fields and bucket details independently of the cluster
   and Vault. Obscuring is reversible: anyone with those fields and access to
   the ciphertext can decrypt names and contents. Restrict read access to the
   secrets and permission to create pods. Neither the app nor the database
   mounts the archive credentials. Keep app secrets and infrastructure backups
   separately. Never regenerate the crypt fields to fix access.
3. Wait for both VaultStaticSecrets, `papers-bucket`, both database instances
   and `papers-wal` to be ready. The OBC generates a bucket name; the Secret
   and ConfigMap are both named `papers-bucket`. The Ceph class retains buckets.
   Wait for the schema to exist, then take **both** initial backups immediately.
   Jobs made with `--from=cronjob/...` count as a success for the alerts, which
   fire half an hour after the database appeared if a first copy is missing.
   Check the WAL timestamp advances, run the combined restore below using
   synthetic data, and confirm the first scheduled jobs. Do not assume the
   schedules have already run.

From this directory, with Bash, `jq` and `kubectl`:

```bash
export KUBE_CONTEXT=vkube-admin@sea1
ns=nepeat-papers
k() { kubectl --context "$KUBE_CONTEXT" -n "$ns" "$@"; }
k get vaultstaticsecret,obc,cluster,cronjob
k exec deploy/papers-wal -c archive -- cat /status/metrics
k exec deploy/papers-wal -c archive -- df -h /spool
for kind in base files; do
    job="initial-$kind-$(date +%s)"
    k create job "$job" --from="cronjob/papers-$kind" &&
        k wait "job/$job" --for=condition=Complete --timeout=65m || break
done
```

## Restore without touching the source

Check the context and namespace first. Recovery needs the `papers-base`
CronJob definition, its tools ConfigMap, backup network policy and the two
archive Secrets. It does not need a working source database or bucket. When
rebuilding, keep schedules suspended and the app, workers and WAL deployment
stopped. Use a read-only bucket token for a separate recovery environment.

```bash
pod=$(./open-recovery "$ns" both latest) && echo "$pod"
k wait "$pod" --for=condition=Ready --timeout=30m
k logs "$pod" -c fetch
k logs "$pod" -c files
k logs "$pod" -c postgres | grep -E 'recovery stopping|redo done|archive recovery complete'
k exec "$pod" -c postgres -- psql -X -h /work -U postgres -d papers \
    -c "SELECT pg_is_in_recovery(), pg_last_wal_replay_lsn(), pg_last_xact_replay_timestamp()" \
    -c 'SELECT count(*) FROM public.papers'
k exec "$pod" -c postgres -- sh /tools/recover.sh verify
```

`both` restores into a new pod with no Service, live volume, replication
certificate or source bucket credentials. Init containers download and verify
the base digest, PostgreSQL manifest, compressed WAL and file snapshot. The
server listens on a Unix socket only. The final command checks each
distinct hash from `papers`, `photo_files` and `upload_photos` against the restored
file at `originals/<first two hex digits>/<hash>`. The `thumbnails/` prefix
is a disposable cache: it is excluded from new snapshots and the API
rebuilds it from the restored originals. When `original_paths` has
a generation for that hash, append `.<generation>` to the filename.
Require the expected counts, replay boundary and a successful digest check.
An unexpected zero count is not a success. A missing WAL segment can make
`latest` stop early. A newer database may refer to files that missed the last
snapshot. Reconcile missing originals from a surviving source or another
verified snapshot, or explicitly choose an earlier database target.

Other modes, each creating a separate pod:

```bash
./open-recovery "$ns" both 20270105T121500Z
./open-recovery "$ns" both 20270105T121500Z 20270106T050000Z
./open-recovery "$ns" db latest
./open-recovery "$ns" files latest
```

Use UTC. Choose a database target after a completed base and before a later
archived transaction. With a target after the last change the pod fails with
`recovery ended before configured recovery target was reached`: use `latest`. Check the stopping point in the PostgreSQL log. The
optional second time is the file cutoff; by default it follows the database
target. Only completed snapshots are selected. `db` omits the files step and
`verify`; `files` leaves the checked snapshot in `/work/files` in the
`inspect` container without starting PostgreSQL. A later file snapshot can
include unrelated newer objects. Never share the recovered directory.

Keep data inside the recovery environment. Each pod has a two-hour deadline
and a 40 GiB scratch limit for base, expanded data, WAL and files together.
Allow more space and time before a larger recovery. Delete only your own pod
when finished, including after a failed attempt:

```bash
k delete "$pod" --wait
```

## Incident cutover only

Get approval for the target and any loss. Fence **all** writers, stop schedules
and the receiver through GitOps, and preserve the existing media, spool and
archive. Review newer changes, sessions, access grants, queued work and spending
records before resuming service. Do not restore over the source.

Provision a fresh PostgreSQL 18 cluster with database and owner `papers`, and
a new empty OBC. Recreate the checked recovery pod with temporary network
access only to the replacements in addition to the archive. Mount the new
database CA and app credentials as `PGSSLROOTCERT`, `PGHOST`, `PGUSER`,
`PGPASSWORD` in the PostgreSQL container, and the new OBC's ConfigMap and
Secret in the files-only `inspect` container. Repeat verification at the same
targets. Run inside the respective containers:

```sh
# postgres
pg_dump -h /work -U postgres -Fc -f /work/papers.dump papers
PGSSLMODE=verify-full pg_restore --single-transaction --no-owner --no-privileges \
    -d papers /work/papers.dump

# inspect
export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=EMERGENCY
export RCLONE_CONFIG_NEW_TYPE=s3 RCLONE_CONFIG_NEW_PROVIDER=Ceph RCLONE_CONFIG_NEW_ENV_AUTH=true
export RCLONE_CONFIG_NEW_ENDPOINT="http://$BUCKET_HOST:$BUCKET_PORT"
export RCLONE_CONFIG_NEW_REGION="${BUCKET_REGION:-us-east-1}"
rclone copy --immutable /work/files "new:$BUCKET_NAME"
rclone check --download /work/files "new:$BUCKET_NAME"
```

Verify restored counts, permissions, schema version and originals before
pointing the matching app version at the replacement Secrets and ConfigMap.
Remove temporary access. Start backups on an **empty spool and fresh archive
prefix** to avoid WAL name collisions. Preserve the old prefix and keys. Take
and rehearse a new base and file snapshot before retiring old storage.

## Coverage and gaps

Removal affects the live database and source bucket only. It never rewrites a
backup. R2 locks each encrypted base, WAL segment and full file snapshot for
32 days from creation, then lifecycle expiry applies, even during an outage.
A copy made just before removal can thus remain for about another 32 days.
This is not a secure-erasure deadline: expiry is asynchronous, a delayed file
unlink can appear in later snapshots, and physical PostgreSQL backups may
contain dead tuples until vacuum and page reuse. A restore to an earlier point
can bring papers back. Review the removal ledger and pending unlinks before
cutover; keep automatic removal off during recovery. Use a file snapshot from
before the removal for a database target that still references the old generation.
**Rollback floor after enabling removal:** use
`sha-af19fbc16adc6066ef14076cb2365c8156814657` or a descendant for every
Papers service, subject to any newer migration floor. This is the first
released image that reads and writes generation-specific original paths.
The migration check alone is not sufficient: older images with the same
schema can look for the wrong file. Setting `PAPERS_PURGE` to `"0"` on
both API and records pauses future runs but does not lower this floor.

- The receiver streams from the primary over verified TLS without a slot.
  It retains its resume point on a separate 2 GiB PVC. The uploader acknowledges
  closed segments only after a byte-for-byte download check. With the default
  `archive_timeout=5min`, allow about five minutes plus upload time for recent
  commits. A replica is not an archive.
- The daily 04:05 UTC base includes its own WAL and is verified before and
  after upload. The original-file copy at 04:06, 10:06, 16:06 and 22:06 UTC is a
  full, download-checked snapshot, not an atomic transaction with PostgreSQL.
  Allow six hours plus copy
  time for files. Objects created and deleted between snapshots can be lost.
  There is no mirror. Storage scales with about 128 full copies of the
  files (four a day for 32 days), 32 daily bases and WAL.
- Monitor `papers_wal_archived_timestamp_seconds` for absence or age over one
  hour, spool usage and no success in 26 hours for
  `papers-base` or 8 hours for `papers-files`. After a
  switchover, restart or credential change, confirm the receiver has reconnected
  and the metric is advancing. Restart the WAL deployment after rotating the
  bucket token if needed; existing environment variables do not refresh.
- A full spool stops the receiver, not the primary. If the primary has
  recycled needed WAL (default `wal_keep_size=512MB`), fix connectivity or
  capacity, preserve the spool, start a fresh spool and take a new verified
  base immediately. Record the gap and rehearse recovery again. No bounded
  loss estimate applies during an outage. A 30-day recovery window requires
  time to accrue and continuous coverage, including a preceding base.
