# binventory on sea1

Runs [aislop/binventory](../../../aislop/binventory) at https://inventory.owo.me.
The app's README describes the settings and commands. The namespace, the
ServiceAccount, the Vault access and the rule that lets Traefik reach the app
are in megarepo.

`TRUST_TRAEFIK=1` enables per-visitor invite limits behind the tunnel. The
`cloudflare-realip` middleware replaces `X-Real-IP` with the address supplied
by Cloudflare. The Traefik policy allows only cloudflared on the HTTPS port;
the app policy allows only that Traefik on 8080. Do not expose the app port
directly with this setting enabled.

## Settings in Vault

Every key at `secret/app/binventory` becomes an environment variable. A change
restarts the app within about a minute.

| Key | Value |
| --- | --- |
| `OIDC_ISSUER` | `https://accounts.google.com` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | The Google client |
| `FIRST_USER`, `FIRST_USER_EMAILS` | Read only while the database has no users |
| `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID` | Claude, for filling in items from a photo |

Another identity provider or AI service also needs its host in
`networkpolicy.yaml`.

The `primary/ceph` or `primary/r2` component in `kustomization.yaml` selects the
app's bucket, snapshot source and mirror direction together. The replica follows
deletions. [Fence writes and verify the copy](RECOVERY.md#switch-file-storage)
before changing it. Vault `secret/app/binventory/r2` is for this bucket only.

## Database

For disaster recovery, a point in time or an individual upload, see [Recovery](RECOVERY.md).

`database.yaml` runs PostgreSQL 18 with CloudNativePG: a primary and a replica on
different nodes. Only the app can connect. To open a prompt on the primary:

```sh
kubectl -n nepeat-binventory exec -it service/binventory-db-rw -c postgres -- psql binventory
```

## Roll out a new build

`node aislop/binventory/dev/ship.ts release` does all of this and checks the result. By hand:

Publishing an image does not deploy it. The `binventory` workflow pushes
`sha-<commit>` after each change on master, and its "Push the tested image" job
prints the digest. Put both in `newTag` in `kustomization.yaml` and merge that.

The new pod has to be ready before the old one stops, so the app stays online. If
the new build adds a file to `migrations/postgres/`, **before merging the pin** run:

```sh
node aislop/binventory/dev/ship.ts preflight
```

This starts a fresh `binventory-base` Job, verifies the off-site base and continuous
WAL through a named PostgreSQL restore point, and prints the exact recovery command.
Keep that command privately. Do not proceed on failure. `ship release` runs this gate
automatically; neither path downloads the database to the workstation.

## Roll back

`node aislop/binventory/dev/ship.ts rollback sha-<commit>`, or revert the change to `newTag`.
An older build refuses to start on a database that a newer one has migrated. In that
case, stop and follow [Recovery](RECOVERY.md) with the pre-migration command from the
ship log. Restore into isolation first; do not overwrite the primary. A cutover loses
writes after the restore point unless they are separately reconciled.

Deleting this folder removes the app but keeps the volume, the bucket and the
database. Adding the folder again picks them up.
