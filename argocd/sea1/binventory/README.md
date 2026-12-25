# binventory on sea1

Runs [aislop/binventory](../../../aislop/binventory) at https://inventory.owo.me.
The app's README describes the settings and commands. The namespace, the
ServiceAccount, the Vault access and the rule that lets Traefik reach the app
are in megarepo.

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

## Database

`database.yaml` runs PostgreSQL 18 with CloudNativePG: a primary and a replica on
different nodes. The app does not use it yet and still keeps its data in SQLite.
Only the app can connect. To open a prompt on the primary:

```sh
kubectl -n nepeat-binventory exec -it service/binventory-db-rw -c postgres -- psql binventory
```

## Roll out a new build

Publishing an image does not deploy it. The `binventory` workflow pushes
`sha-<commit>` after each change on master, and its "Push the tested image" job
prints the digest. Put both in `newTag` in `kustomization.yaml` and merge that.

The app is offline while the pod is replaced. If the new build adds a file to
`migrations/`, make a backup first:

```sh
kubectl -n nepeat-binventory exec deploy/binventory -- node dist/server/backup.js
```

## Roll back

Revert the change to `newTag`. An older build refuses to start on a database that
a newer one has migrated. In that case, restore the backup as described in the
app's README.

Deleting this folder removes the app but keeps the volume, the bucket and the
database. Adding the folder again picks them up.
