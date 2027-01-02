# DokuWiki off-site recovery

At 05:37 UTC `dokuwiki-backup` reads the CephFS claim **read only**, under
UID 10001 in a separate Kata VM. No Kubernetes token, no ingress, only R2
HTTPS and the corresponding DNS requests. Neither the PHP pod nor its
gateway receives the backup secrets or new network permissions.

Each attempt streams one compressed tar through rclone crypt into its
own timestamp/pod prefix. It downloads and decrypts the object, checks
the uncompressed SHA-256 against a second traversal of the source, then
writes and reads back an encrypted `complete` marker with that digest.
Partial uploads are not recovery points. If the wiki changes while copying,
the job can fail and retry; this is not a filesystem snapshot. Use the
fenced manual backup in the [runbook](../../README.md) for maintenance.

The archive covers `accounts.json`, `pages`, `attic`, `media`, `media_attic`,
`media_meta` and `meta`, including change logs. Do not restore locks, cache,
temporary files, logs or search indexes. Rebuild the index after recovery.
OpenBao, identity provider state, TLS keys and images are separate dependencies.

## First rollout

1. In megarepo, review a targeted OpenTofu plan for
   `vault_kv_secret_v2.dokuwiki_backup` in `terraform/auth`. Apply only after
   approval. Confirm private R2 Standard, scoped Object Read & Write token,
   public domain off, immutable lock and lifecycle expiry of **32 days**,
   and one-day multipart cleanup. Verify overwrite/delete refusal with a
   disposable object. Expiry continues during an outage; Cloudflare admins
   can change the rules.
2. Run `infrastructure/vault/dokuwiki-crypt.sh` once for a new bucket. It
   uses create-only CAS. Apply the updated `vso-sea1-nepeat-wiki` policy
   from `infrastructure/vault/policy-vso-sea1-nepeat-wiki.hcl`. Independently
   escrow `secret/app/dokuwiki/crypt` and bucket details from
   `secret/app/dokuwiki/backup` outside the cluster and OpenBao. Obscuring
   is reversible. Never regenerate the crypt fields to fix a failed login.
3. Deploy the wiki PR and confirm both VaultStaticSecrets are Ready.
   Trigger an initial copy, verify it and perform a test restore before
   relying on it. In the sea1 admin context:

   ```sh
   k() { kubectl -n nepeat-wiki "$@"; }
   job="dokuwiki-initial-$(date +%s)"
   k create job "$job" --from=cronjob/dokuwiki-backup
   k wait "job/$job" --for=condition=Complete --timeout=125m
   k logs "job/$job"
   k get cronjob dokuwiki-backup -o jsonpath='{.status.lastSuccessfulTime}'
   ```

   `DokuWikiBackupStale` is critical after 30 minutes without a success
   timestamp or with one older than 27 hours. Coordinate the alert rollout
   with the first scheduled success: a manual Job may not advance the
   CronJob's timestamp. Check Job status, VSO, storage, R2 and kube-state-metrics
   if the alert fires. Never mark a failed upload as complete manually.

## Restore into an empty private directory

Use a trusted Linux host with **twice the uncompressed size** free, adjustable
for larger future volumes. Use the escrowed configuration with a read-only
R2 token if possible. For a drill, the following Bash runs from this directory
with an authorized `bao login` and streams the secret fields to Docker without
printing them or writing a credentials file. Docker administrators can read
the environment during the run. Do not enable shell tracing.

```bash
set -euo pipefail
umask 077
work=$(mktemp -d)
image=rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134
recover() {
  {
    for part in backup crypt; do
      bao kv get -format=json "secret/app/dokuwiki/$part" |
        jq -r '.data.data | to_entries[] | "\(.key)=\(.value)"'
    done
  } | docker run --rm --read-only --cap-drop ALL --user "$(id -u):$(id -g)" \
    --env-file /dev/stdin -v "$PWD:/tools:ro" -v "$work:/restore" \
    --entrypoint sh "$image" /tools/backup.sh "$@"
}
recover list
```

Choose a line ending in `/complete`. Pass only the snapshot ID, **without**
that suffix, to `recover restore "$id"`. It checks the marker and archive
digest before extracting and refuses a nonempty target. Discard the scratch
directory on any failure and try an earlier verified point in a fresh one.

Keep the original claim intact. Use an isolated maintenance pod with a
**new** claim mounted as UID 10001 and no ingress, and stream the recovered
files into it. Keep the restored site fenced until you have checked accounts,
current pages, old revisions and media. Start the matching wiki image on the
new claim and run `php84 bin/indexer.php --loglevel error` in `/wiki`. Switch
claims in Git only after reconciling later edits. Remove private scratch files.
