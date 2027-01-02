# Sugar on sea1

Runs [aislop/sugar/server](../../../aislop/sugar/server) at https://sugar.owo.me.
The app's README describes the settings, endpoints and storage. The namespace, the ServiceAccount,
the Vault access and the rule that lets Traefik reach the app are in megarepo
(`general-programming/megarepo`) and must be merged before this folder first syncs.

## Before the first merge (megarepo)

ArgoCD gives up on a failed deploy after a few minutes and only retries on the next commit, so merge
these in megarepo first:

### Namespace — why it cannot be created here

The AppProject for this repository (`argocd/projects/nepeat.yaml` in megarepo) has **no**
`clusterResourceWhitelist`, so cluster-scoped kinds are refused outright, and its
`namespaceResourceWhitelist` lists only ConfigMap, PersistentVolumeClaim, Service, Deployment,
StatefulSet, CronJob, Job, CiliumNetworkPolicy, Ingress, NetworkPolicy, ObjectBucketClaim,
VMPodScrape, Cluster, VaultStaticSecret, IngressRoute, Middleware (plus Pod and ReplicaSet so ArgoCD
shows their children). A Namespace manifest in this folder would fail the sync — and the file's
comment forbids whitelisting Namespace/ServiceAccount/RBAC on purpose: a Namespace sets its own PSA
level, and anyone who can merge here would then control it. The ApplicationSet sets no
`CreateNamespace` sync option either. So there is no supported way to create the namespace from this
kustomization; the one-file megarepo change below is the way (it also fixes the PSA level to
`restricted`, which this pod satisfies).

1. **Namespace** `nepeat-sugar`: add `argocd/apps/infra/namespace/sea1/nepeat-sugar.yaml` (copy
   `nepeat-binventory.yaml`: `kubernetes.io/metadata.name: nepeat-sugar`, `pod-security.kubernetes.io/enforce: restricted`
   and the warn/audit labels) and list it in `argocd/apps/infra/namespace/sea1/kustomization.yaml`.

### Vault access (megarepo, before the secret can be projected)

2. **ServiceAccount + VaultAuth**: add `argocd/apps/infra/vault/sea1/nepeat-sugar.yaml` with a
   ServiceAccount `sugar` (no token automount) and a `VaultAuth` named `sugar` in namespace
   `nepeat-sugar` (`vaultConnectionRef: vault/default`, `mount: kubernetes-sea1`,
   `role: vso-nepeat-sugar`, `serviceAccount: sugar`, `audiences: [vault]`), listed in
   `argocd/apps/infra/vault/sea1/kustomization.yaml`. Do not name it `vso-auth`: that name would let
   the shared `k8s-read` role read every app's secrets, and a ValidatingAdmissionPolicy
   (`nepeat-vso-auth-policy.yaml`) refuses it in `nepeat-*` namespaces.
3. **Vault policy and role**: add `infrastructure/vault/policy-vso-sea1-nepeat-sugar.hcl`:
   `path "secret/data/app/sugar" { capabilities = ["read"] }` (and `/app/sugar/*` if the secret is
   split), then in `infrastructure/vault/setup.sh`:
   `vault policy write vso-sea1-nepeat-sugar policy-vso-sea1-nepeat-sugar.hcl` and
   `vault write auth/kubernetes-sea1/role/vso-nepeat-sugar bound_service_account_names=sugar bound_service_account_namespaces=nepeat-sugar audience=vault token_policies=vso-sea1-nepeat-sugar token_ttl=1h token_max_ttl=1h`.
   The policy must stay scoped to `secret/data/app/sugar` only.
4. **Keep sugar out of the shared `k8s-read` policy**: `infrastructure/vault/policy-k8s-read.hcl`
   grants `secret/data/app/*` read to the shared `vso-auth` logins and currently denies
   `app/papers`, `app/binventory`, `app/wiki` and `app/dokuwiki` explicitly (megarepo#990). Add the
   same deny block for sugar, so the shared role cannot read it:

   ```hcl
   # Sugar's own secrets: only vso-nepeat-sugar.
   path "secret/data/app/sugar" {
     capabilities = ["deny"]
   }

   path "secret/data/app/sugar/*" {
     capabilities = ["deny"]
   }
   ```

5. **Traefik egress**: in `argocd/apps/infra/traefik/sea1/proxy-networkpolicy.yaml`, add
   `{ io.kubernetes.pod.namespace: nepeat-sugar, app: sugar }` to the `toEndpoints` list that allows
   port 8080 (next to `nepeat-binventory/binventory` and `nepeat-papers/papers-api`).
   `preflight.sh` checks this under `spec.egress[].toEndpoints` with `toPorts` port 8080.
6. **Authentik application**: add `terraform/auth/authentik/app-sugar/app.tf` (copy `app-inventory/app.tf`):
   - `authentik_application` name `Sugar`, slug `sugar`, `meta_launch_url = "https://sugar.owo.me"`.
   - `authentik_provider_oauth2` name `sugar`, `client_id = "sugar"`, a random 48-character
     `client_secret` written to Vault at `secret/infra/authentik-sugar` (not below `secret/app`, which
     workloads can read), `authorization_flow = default-provider-authorization-implicit-consent`,
     `invalidation_flow = default-provider-invalidation-flow`,
     `signing_key = authentik Self-signed Certificate`, scopes `openid email profile`,
     `grant_types = ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"]`.
     The device code grant is required: the app signs in only through the device flow (there is
     no personal access token or pasted token fallback). Authentik only offers
     `device_authorization_endpoint` when the provider allows the device code grant; the default
     provider in megarepo is shared with other apps, so enable it here rather than changing the
     shared default. Sugar asks the signed-in person to confirm the named device on
     `https://sugar.owo.me/auth/device/confirm` before issuing the device credential, and the
     credential expires after `SUGAR_DEVICE_TOKEN_DAYS` (default 90) days. Turning the device
     flow on in this shared-brand Authentik application is tracked in NEPE-33.
   - `allowed_redirect_uris`: `https://sugar.owo.me/auth/callback` (strict).
   - `authentik_policy_binding`: owner-only first (`data.authentik_user.owner`), like inventory and
     wiki. To let a second person in, add one binding per person (a user or a group binding they
     belong to); do not leave the group binding open and rely on sugar's allowlist alone. Sugar's
     email allowlist (`FIRST_USER_EMAILS` and `/admin/allowed-emails`) admits an account only on
     its first sign-in, and identity after that is the OIDC subject. Sugar sets
     `OIDC_TRUST_EMAILS=1` because Authentik reports `email_verified: false`, so the allowlist is
     only as trustworthy as Authentik's email addresses: add an Authentik policy that prevents
     users from changing their own email (or bind by group), otherwise a user who can change their
     email could change it to an allowlisted address and be admitted as a new account.

### Populating `secret/app/sugar`

KV v2 on the `secret` mount, path `app/sugar`. Every key becomes an environment variable through the
`sugar-secrets` `VaultStaticSecret` (`vaultAuthRef: sugar` in `secret.yaml`); a change restarts the
pod within about a minute. Who can write it: a Vault token with write access to `secret/app/sugar`
(an operator/admin token, not the app's own `vso-nepeat-sugar` role, which is read-only). Who can
read it: the `vso-nepeat-sugar` role (via the `sugar` ServiceAccount once step 2 exists), and the
shared `k8s-read` role until step 4's deny block lands.

| Key | Value | Where it comes from |
| --- | --- | --- |
| `OIDC_ISSUER` | `https://auth.generalprogramming.org/application/o/sugar/` (trailing slash) | Fixed by the Authentik application slug (step 6) |
| `OIDC_CLIENT_ID` | `sugar` | Set in the Terraform provider (step 6) |
| `OIDC_CLIENT_SECRET` | the provider's secret | `bao kv get -field=client_secret secret/infra/authentik-sugar` after the Terraform apply creates it |
| `OIDC_TRUST_EMAILS` | `1` | Authentik reports `email_verified: false`. Sugar trusts the email only to admit a new account on its first sign-in; identity is the OIDC subject. Safe only while Authentik emails are stable: the live Authentik setting lets people change their own email, so add an Authentik policy that prevents it (or bind the app to a group) — a user who can change their email could change it to an allowlisted address and be admitted |
| `FIRST_USER` | first admin's display name | Chosen by nepeat (like binventory's) |
| `FIRST_USER_EMAILS` | comma-separated emails; the first becomes admin | Authentik addresses allowed to sign in on first sign-in |
| `SUGAR_TOKEN` | optional legacy household bearer token, for scripts only | `openssl rand -hex 32`; the iOS app does not use it (it signs in with the device flow). Can be left unset |
| `SUGAR_DEVICE_TOKEN_DAYS` | optional; defaults to `90` | Lifetime in days (1–365) of the device credential issued by an app device sign-in; it always expires |

With a `bao` (or `vault`) login that can write the path, write the non-secret values first
(this also creates the path, which `kv patch` needs), then patch each secret in from a pipe so
no secret value ever appears on a command line (`ps`, shell history) or in the terminal:

```sh
bao kv put secret/app/sugar \
  OIDC_ISSUER='https://auth.generalprogramming.org/application/o/sugar/' \
  OIDC_CLIENT_ID='sugar' \
  OIDC_TRUST_EMAILS='1' \
  FIRST_USER='<first admin name>' \
  FIRST_USER_EMAILS='<email1>,<email2>'

# KEY=- reads the value from stdin; the secret is piped, never passed as an argument or printed.
bao kv get -field=client_secret secret/infra/authentik-sugar | bao kv patch secret/app/sugar OIDC_CLIENT_SECRET=-
openssl rand -hex 32 | bao kv patch secret/app/sugar SUGAR_TOKEN=-
```

(`vault kv put …` / `vault kv patch …` are the same shape.)

Check only which keys landed, without printing values:

```sh
bao kv get -format=json secret/app/sugar | jq -r '.data.data | keys[]'
```

Do not commit any of these values; `PUBLIC_URL`, `SUGAR_DB`, `VM_URL` and `METRICS_PORT` are set
in `deployment.yaml` (`PUBLIC_URL` is `https://sugar.owo.me`).

A preflight script for both checks lives at `preflight.sh` in this folder.

## What this folder creates

- `deployment.yaml` — one replica, `Recreate` (one SQLite writer on a ReadWriteOnce volume), runs
  as 1000:1000, read-only root filesystem, `/data` from `sugar-data`, `/tmp` emptyDir.
  `hostAliases` maps `auth.generalprogramming.org` to the fixed address of `sugar-authentik-proxy`.
- `service.yaml` — ClusterIP port 80 → pod 8080. Port 9090 (metrics) is deliberately not published.
- `ingress.yaml` — Traefik `websecure` Ingress for `sugar.owo.me` with the `visitor-limit`
  middleware (1000 requests per 10 s per visitor or IPv6 /64) and external-dns annotations like
  binventory's and papers'. Cloudflare proxies the name.
- `pvc.yaml` — `sugar-data`, 2 GiB `ceph-rbd-xfs`, `Prune=false,Delete=false` so deleting the
  folder keeps the database.
- `secret.yaml` — `VaultStaticSecret` `sugar-secrets` from `secret/app/sugar` via `VaultAuth` `sugar`.
- `networkpolicy.yaml` — ingress: Traefik on 8080, vmagent on 9090; egress: DNS for the Authentik
  and VictoriaMetrics names, `sugar-authentik-proxy` on 8443, vminsert on 8480.
- `authentik-proxy.yaml` + `authentik-proxy.conf` — nginx stream proxy that passes only TLS for
  `auth.generalprogramming.org` (same pattern as binventory, its own Service address `10.96.0.54`
  and labels `app: sugar-authentik-proxy`, so it does not collide with binventory's `10.96.0.53`).
- `podscrape.yaml` — `VMPodScrape` on the `metrics` port `/metrics` (the server's `METRICS_PORT=9090`).
- `obc.yaml`, `backup.yaml`, `backup-networkpolicy.yaml` + `backup.sh` (in the
  `sugar-backup-tools` ConfigMap) — the nightly SQLite snapshot to the `sugar-bucket` Ceph
  bucket; see Backups below.
- `kustomization.yaml` — lists the above and pins `ghcr.io/nepeat/nepeat/sugar-server` to a tag.

## Roll out a new build

`.github/workflows/sugar.yml` runs lint, typecheck, tests and an image smoke test, then pushes
`ghcr.io/nepeat/nepeat/sugar-server:sha-<short>` and `:latest` on master. Put the short sha and
digest in `newTag` in `kustomization.yaml` and merge; ArgoCD rolls it out. The `image:` line is
pinned with `images:` in `kustomization.yaml` as `sha-<short>@sha256:<digest>`, currently
`sha-9481ef6` (the first published image).

Schema migrations run in code at startup. The first start on the existing single-token database
moves all sensors, leases and readings to the `household` bootstrap user; the first allowed OIDC
admin claims that user on first sign-in.

## Backups

`backup.yaml` snapshots the SQLite database into a Ceph bucket every night at 04:23 UTC. The
`sugar-backup` CronJob runs two containers:

- `snapshot` (the sugar-server image, `node:sqlite`): opens `/data/sugar.sqlite` read-only,
  copies it with `node:sqlite`'s online `backup()` (the same API binventory used before its
  PostgreSQL move; the live pod's WAL is untouched), checks `PRAGMA integrity_check` on the
  copy and gzips it to `/work`. The volume is mounted read-write only so SQLite can create
  `-shm`/`-wal` when the app pod is down and the database was closed cleanly; the source
  handle stays read-only.
- `upload` (rclone): pushes the gzip to `sugar-<timestamp>/sugar.sqlite.gz` in the bucket,
  reads it back and compares it with `cmp`, then writes `complete` holding the gzip's
  SHA-256. Only then does it prune: the newest 14 snapshots plus every 7th behind them up to
  70 runs (daily 14 + weekly 8). A failed run deletes nothing.

`sugar-data` is `ReadWriteOnce` (`ceph-rbd-xfs`), so the backup pod can only mount it on the
node holding the volume. The CronJob prefers the app pod's node (`podAffinity`), so the backup
runs beside the app while it is up; if the app is down the volume is free and the backup pod
attaches it wherever it lands. A pod on another node would fail with a multi-attach error, not
damage the database.

The bucket is the `sugar-bucket` ObjectBucketClaim (`obc.yaml`, class `ceph-bucket`,
`Prune=false,Delete=false` like the PVC). The claim provisions the bucket and its credentials:
the job reads `BUCKET_HOST`, `BUCKET_PORT`, `BUCKET_NAME` and the `AWS_*` keys from the
`sugar-bucket` ConfigMap and Secret that the storage operator fills in. No Vault path or
megarepo change is involved. The `sugar-backup` CiliumNetworkPolicy
(`backup-networkpolicy.yaml`) allows the job only DNS and the Ceph RGW endpoint on 7480 —
the same egress papers and binventory give their backup jobs.

Check after the first scheduled run (or trigger one with
`kubectl -n nepeat-sugar create job --from=cronjob/sugar-backup sugar-backup-manual`):

```sh
kubectl --context vkube-admin@sea1 -n nepeat-sugar logs job/sugar-backup-manual
kubectl --context vkube-admin@sea1 -n nepeat-sugar get cronjob sugar-backup -o jsonpath='{.status.lastSuccessfulTime}'
```

## Restore

The PVC is `ReadWriteOnce` and the deployment is `Recreate`, so a restore takes the app down,
puts the snapshot back on the volume, and brings the app back. `open-restore` runs a pod from
the `sugar-backup` CronJob's own template (same image, script ConfigMap, labels and network
policy):

```sh
./open-restore list                        # snapshots in the bucket, newest first
./open-restore 20270102T042300Z            # restore that snapshot into sugar-data
```

1. **List and choose** a snapshot: `./open-restore list`. Each `sugar-<timestamp>` directory is
   only a recovery point once its `complete` marker exists; the restore's `fetch` init
   container verifies the marker and the gzip's SHA-256 before anything is written.

2. **Stop the app** so nothing writes to the database:

   ```sh
   kubectl --context vkube-admin@sea1 -n nepeat-sugar scale deploy/sugar --replicas=0
   ```

3. **Restore**: `./open-restore <timestamp>`. Its `fetch` init container downloads the gzip
   and checks it; the `install` container decompresses it, runs `PRAGMA integrity_check`, moves
   the current `/data/sugar.sqlite` aside as `sugar.sqlite.before-<timestamp>`, removes the
   stale `-wal`/`-shm` sidecars (so SQLite cannot replay them onto the restored file), and
   puts the snapshot in place. Watch it and confirm it succeeded:

   ```sh
   pod=$(./open-restore 20270102T042300Z) && echo "$pod"
   kubectl --context vkube-admin@sea1 -n nepeat-sugar get "$pod" -w      # until STATUS is Completed
   kubectl --context vkube-admin@sea1 -n nepeat-sugar logs "$pod" -c fetch
   kubectl --context vkube-admin@sea1 -n nepeat-sugar logs "$pod" -c install
   kubectl --context vkube-admin@sea1 -n nepeat-sugar delete "$pod"
   ```

   The install log ends with `integrity ok` and `Restored /data/sugar.sqlite; ...`. If the pod
   is `Failed`, read both container logs, delete the pod and fix the cause before trying again;
   the original file is still on the volume unless `install` reached the move step.

4. **Start the app and check**:

   ```sh
   kubectl --context vkube-admin@sea1 -n nepeat-sugar scale deploy/sugar --replicas=1
   curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/healthz   # 200
   ```

   The restored database brings back the readings it contains; readings ingested after the
   snapshot are gone (they live only in the old database and, if VictoriaMetrics accepted
   them, in its TSDB). The old database stays beside the restored one on the volume; remove it
   once the restore is confirmed.

## Check after first sync

```sh
kubectl --context vkube-admin@sea1 -n nepeat-sugar get deploy,svc,ingress,pvc,vaultstaticsecret,podscrape
kubectl --context vkube-admin@sea1 -n nepeat-sugar logs deploy/sugar --tail=30
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/healthz          # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/sensors         # 401
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/auth/login      # 302 to Authentik
```

Then sign in as the first admin, sign the app in with the device flow (or use `SUGAR_TOKEN` in a
script), and check that a reading posted with that credential appears in VictoriaMetrics as
`sugar_glucose_mgdl{user="household",sensor="...",kind="realtime"}` (the first admin's user id is
`household`).
