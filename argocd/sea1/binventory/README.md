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

The `visitor-limit` middleware in `ingress.yaml` counts by the same address. A
visitor, or an IPv6 /64, can send 1,000 requests at once and gets them back evenly
over ten seconds; beyond that Traefik answers 429. Each of its instances counts for
itself. The busiest use measured was 251 requests in ten seconds, by four open
devices of one household. Traefik answers 404 for a route whose middleware is
missing, so the middleware is applied first and removed last. To take the limit
out, revert the change to `ingress.yaml`.

Port 8081 takes invoices from papers. It is on the Service, not in the Ingress, and
the app policy allows only `papers-api` there. The app checks the caller's
service account token with the cluster's published keys, which it reads with a
token of its own. To close the port, take out `PAPERS_ACCOUNT`.

## Settings in Vault

Every key at `secret/app/binventory` becomes an environment variable. A change
restarts the app within about a minute.

| Key | Value |
| --- | --- |
| `OIDC_ISSUER` | `https://accounts.google.com` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | The Google client. [Open invites](RECOVERY.md#client-secret-and-open-invites) depend on the secret |
| `HOUSEHOLD_SIGN_IN_KEY` | Encrypts the client secrets of [the spaces’ own sign-ins](../../../aislop/binventory/README.md#a-sign-in-for-one-space). It is in no backup of the database. With another key these sign-ins stop until an owner enters the secret again |
| `FIRST_USER`, `FIRST_USER_EMAILS` | Read only while the database has no users |
| `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID` | Claude, for filling in items from a photo |

Another identity provider or AI service also needs its host in
`networkpolicy.yaml`. So does the provider of a space. The one of the first space is Authentik, which
`authentik-proxy.yaml` lets through by name; its client is in Vault at `secret/infra/authentik-inventory`.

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

Use `node aislop/binventory/dev/ship.ts rollback sha-<commit> --dry-run` from an
up-to-date checkout, then repeat without `--dry-run`. Do not revert `newTag` by
hand. Both requested and automatic rollbacks must include the commit in
`aislop/binventory/dev/rollback-floor` on master. If the check fails, choose
a newer image or fix forward. Never undo the household migrations.

To raise the floor, first ship and verify the required fix. In a separate PR,
replace the file's one line with the **full commit ID of the tested image on
master**, not the PR branch or the rollout commit. Check that `git merge-base
--is-ancestor <old-floor> <new-floor>` succeeds. After merging, dry-run the
previous image (must refuse). Once a newer image is live, dry-run the oldest
one with both the required commit and every applied migration.

An older build also refuses to start on a database that a newer one has migrated.
For a recovery drill follow [Recovery](RECOVERY.md) with the pre-migration command
from the ship log. Restore into isolation first; do not overwrite the primary or
serve a recovered database below the floor. A cutover loses writes after the
restore point unless they are separately reconciled.

Deleting this folder removes the app but keeps the volume, the bucket and the
database. Adding the folder again picks them up.
