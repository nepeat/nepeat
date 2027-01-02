# Sugar on sea1

Runs [aislop/sugar/server](../../../aislop/sugar/server) at https://sugar.owo.me.
The app's README describes the settings, endpoints and storage. The namespace, the ServiceAccount,
the Vault access and the rule that lets Traefik reach the app are in megarepo
(`general-programming/megarepo`) and must be merged before this folder first syncs.

## Before the first merge (megarepo)

ArgoCD gives up on a failed deploy after a few minutes and only retries on the next commit, so merge
these in megarepo first:

1. **Namespace** `nepeat-sugar`: add `argocd/apps/infra/namespace/sea1/nepeat-sugar.yaml` (copy
   `nepeat-binventory.yaml`: `kubernetes.io/metadata.name: nepeat-sugar`, `pod-security.kubernetes.io/enforce: restricted`
   and the warn/audit labels) and list it in `argocd/apps/infra/namespace/sea1/kustomization.yaml`.
2. **Vault access**: add `argocd/apps/infra/vault/sea1/nepeat-sugar.yaml` with a ServiceAccount
   `sugar` (no token automount) and a `VaultAuth` named `sugar` in namespace `nepeat-sugar`
   (`vaultConnectionRef: vault/default`, `mount: kubernetes-sea1`, `role: vso-nepeat-sugar`,
   `serviceAccount: sugar`, `audiences: [vault]`), listed in `argocd/apps/infra/vault/sea1/kustomization.yaml`.
   Do not use `vso-auth`.
3. **Vault policy and role**: add `infrastructure/vault/policy-vso-sea1-nepeat-sugar.hcl`:
   `path "secret/data/app/sugar" { capabilities = ["read"] }` (and `/app/sugar/*` if the secret is
   split), then in `infrastructure/vault/setup.sh`:
   `vault policy write vso-sea1-nepeat-sugar policy-vso-sea1-nepeat-sugar.hcl` and
   `vault write auth/kubernetes-sea1/role/vso-nepeat-sugar bound_service_account_names=sugar bound_service_account_namespaces=nepeat-sugar audience=vault token_policies=vso-sea1-nepeat-sugar token_ttl=1h token_max_ttl=1h`.
4. **Traefik egress**: in `argocd/apps/infra/traefik/sea1/proxy-networkpolicy.yaml`, add
   `{ io.kubernetes.pod.namespace: nepeat-sugar, app: sugar }` to the `toEndpoints` list that allows
   port 8080 (next to `nepeat-binventory/binventory` and `nepeat-papers/papers-api`).
5. **Authentik application**: add `terraform/auth/authentik/app-sugar/app.tf` (copy `app-inventory/app.tf`):
   - `authentik_application` name `Sugar`, slug `sugar`, `meta_launch_url = "https://sugar.owo.me"`.
   - `authentik_provider_oauth2` name `sugar`, `client_id = "sugar"`, a random 48-character
     `client_secret` written to Vault at `secret/infra/authentik-sugar` (not below `secret/app`, which
     workloads can read), `authorization_flow = default-provider-authorization-implicit-consent`,
     `invalidation_flow = default-provider-invalidation-flow`,
     `signing_key = authentik Self-signed Certificate`, scopes `openid email profile`,
     `grant_types = ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"]`.
     The device code grant is optional: without it the app falls back to pasting a PAT from the
     account page. Authentik only offers `device_authorization_endpoint` when the provider allows
     the device code grant; the default provider in megarepo is shared with other apps, so enable
     it here rather than changing the shared default.
   - `allowed_redirect_uris`: `https://sugar.owo.me/auth/callback` (strict).
   - `authentik_policy_binding`: owner-only first (`data.authentik_user.owner`), like inventory and
     wiki. To let a second person in, add a binding or leave the group binding open and rely on
     sugar's allowlist (`FIRST_USER_EMAILS` and `/admin/allowed-emails`).
6. **Vault keys** at `secret/app/sugar` (KV v2 on the `secret` mount; every key becomes an
   environment variable through `sugar-secrets`, a change restarts the pod within about a minute):

   | Key | Value |
   | --- | --- |
   | `OIDC_ISSUER` | `https://auth.generalprogramming.org/application/o/sugar/` (trailing slash) |
   | `OIDC_CLIENT_ID` | `sugar` |
   | `OIDC_CLIENT_SECRET` | the provider secret from `secret/infra/authentik-sugar` |
   | `OIDC_TRUST_EMAILS` | `1` (Authentik reports `email_verified: false`; people cannot change their own email there) |
   | `FIRST_USER` | the first admin's display name |
   | `FIRST_USER_EMAILS` | comma-separated emails allowed to sign in; the first becomes admin |
   | `SUGAR_TOKEN` | optional legacy household bearer token, kept so the existing app configuration works; unset it after the phone moves to a PAT |

   Do not commit any of these values. `PUBLIC_URL`, `SUGAR_DB`, `VM_URL`, `METRICS_PORT` and
   `OIDC_TRUST_EMAILS` are set in `deployment.yaml`; `PUBLIC_URL` is `https://sugar.owo.me`.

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
- `kustomization.yaml` — lists the above and pins `ghcr.io/nepeat/nepeat/sugar-server` to a tag.

## Roll out a new build

`.github/workflows/sugar.yml` runs lint, typecheck, tests and an image smoke test, then pushes
`ghcr.io/nepeat/nepeat/sugar-server:sha-<short>` and `:latest` on master. Put the short sha and
digest in `newTag` in `kustomization.yaml` and merge; ArgoCD rolls it out. The `image:` line is
pinned with `images:` in `kustomization.yaml`. The tag `awaiting-first-release` in this folder is
intentionally not a published image; replace it with the first pinned `sha-<short>@sha256:<digest>`
before the folder first syncs.

Schema migrations run in code at startup. The first start on the existing single-token database
moves all sensors, leases and readings to the `household` bootstrap user; the first allowed OIDC
admin claims that user on first sign-in. Back up `/data/sugar.sqlite` before changing the image:
`kubectl -n nepeat-sugar exec deploy/sugar -- cp /data/sugar.sqlite /data/backup-<date>.sqlite`
(or copy from the volume), since the PVC is not in any automated backup yet.

## Check after first sync

```sh
kubectl --context vkube-admin@sea1 -n nepeat-sugar get deploy,svc,ingress,pvc,vaultstaticsecret,podscrape
kubectl --context vkube-admin@sea1 -n nepeat-sugar logs deploy/sugar --tail=30
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/healthz          # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/sensors         # 401
curl -sS -o /dev/null -w '%{http_code}\n' https://sugar.owo.me/auth/login      # 302 to Authentik
```

Then sign in as the first admin, create a personal access token on the account page, and check
that a reading posted with it appears in VictoriaMetrics as
`sugar_glucose_mgdl{user="household",sensor="...",kind="realtime"}` (the first admin's user id is
`household`).
