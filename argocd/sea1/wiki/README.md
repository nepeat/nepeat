# DokuWiki on sea1

https://wiki.tail285d8f.ts.net is a tailnet-only Tailscale Ingress. Argo CD
application `nepeat-wiki` tracks this directory in namespace `nepeat-wiki`.
The `formatting` page shows the [local extensions](doku/rich/README.md).
**Recent changes** in the sidebar or phone bar and on the home page opens the root feed
for pages and media across all namespaces, with the most recent editor
per item. Open an item's history for earlier edits.
The unfolded Duo and desktop use a left sidebar. Its toggle remembers
the current browser's choice. With the sidebar hidden, Recent changes
moves into the toolbar. With JavaScript disabled the sidebar stays open.
No registration, public pages, runtime extension installation or Git sync.

## Access

`wiki-gate` accepts HTTP only from this ingress on 8080. It connects to
Authentik over HTTPS, cluster DNS, and `dokuwiki` on 8443 with mutual TLS.
Both deployments run under Kata without Kubernetes credentials. PHP has no
egress, including DNS. Its only writable mounts are `/tmp` and CephFS `/data`.
The node handles storage; VSO projects separate Secrets into each workload.

The Authentik application has an owner-only binding. The proxy additionally
checks the ID token and owner username. The eight-hour session is in memory;
`/oauth2/logout` ends it, not the Authentik session. The wiki trusts only
the authenticated proxy and its own `/data/accounts.json` role mapping.
There are no local passwords. Authentik is the source of human identities.

Agents on a tailnet machine use `wiki-mcp <agent>` after `bao login`.
The stdio bridge mints a one-hour JWT at `identity/oidc/token/wiki-<agent>`
per call. A shared operator login can issue multiple agent names: these
identify the tool, not individual people. For unattended clients grant
only `read` on their exact role. Never give an agent the operator's Bao
token or store a wiki JWT in configuration. The gateway checks the signature,
issuer, audience, lifetime, name and revocation floor on every request.
VSO refreshes public keys hourly; the dedicated key rotates daily.

Agents can list and read **all** pages. Only `POST /agent` with JSON is
available to a bearer. There are no agent browser sessions, RPC, media,
rename or revert endpoints. Use `namespace:page` IDs and DokuWiki source.
The grant is **exactly `{{tag>ai}}` alone on line one followed by LF**.
Other tags can go elsewhere. Read before editing or deleting and supply
the returned `version`. A person may deliberately grant or withdraw access;
agents cannot change the grant. An existing or previously deleted ID is
not a new page. Keep one replica with Recreate and one FPM worker: every
human save and agent read/check/save runs serially. Do not add other writers.

For revocation, read `secret/app/dokuwiki/policy`, preserve the other entries
and use a CAS write. Example invalidating issued tokens for one agent:

```sh
path=secret/app/dokuwiki/policy
doc=$(bao kv get -format=json "$path")
version=$(printf %s "$doc" | jq -r '.data.metadata.version')
printf %s "$doc" | jq --arg name capy \
  '{agents:(.data.data.agents | fromjson | .[$name]=((now|floor)+1) | tojson)}' |
  bao kv put -cas="$version" "$path" -
```

Use `del(.[$name])` instead of assigning a timestamp to disable the name.
Wait for VSO (30s) and kubelet volume projection, then verify rejection.
Policy changes are not instantaneous; to fence everyone immediately apply
a temporary Cilium `ingressDeny` from `all` selecting `app: wiki-gate`.

## Deploy and update

The `aislop` PHP template uses DokuWiki's action menus, index and content
renderer. `doku/build.sh` passes `aislop/frontend` as a named Docker build
context. The `template` stage uses the npm lock, Tailwind and Rsbuild to
bundle shared styles, folding-phone support and local fonts. The final
image contains the output, not Node or the build inputs. Run the build
from a checkout of this repository, not an isolated copy of `doku/`.
To roll back the look, restore the previous PHP image digest, or set
`template` in `doku/php/conf/local.php` to `dokuwiki` and rebuild. The
stock template and recent links remain installed. No data conversion.

1. In megarepo apply the targeted `module.authentik_app_wiki` plan, check
   the dedicated VSO role from `infrastructure/vault/setup.sh` and run
   `infrastructure/vault/wiki-oidc.sh` for first setup. Run `wiki-tls.sh`
   once and again **before 365 days**. It replaces both leaf certificates
   and discards the CA key. Expect a short outage until both pods restart;
   verify the Secrets and restart both deployments if necessary. Never mount
   the gateway's key or OIDC secret in PHP.
2. Check the stable upstream release and its archive checksum in
   `doku/Dockerfile`. Update the base digest and npm/Go locks deliberately.
   Build on Linux amd64 with Node 24, Go 1.27 and Docker:

   ```sh
   cd doku
   ./build.sh
   (cd gate && go test ./... && go vet ./...)
   (cd rich && npm test)
   TLS_SCRIPT="$MEGAREPO/infrastructure/vault/wiki-tls.sh" python3 test.py
   for image in wiki-gate dokuwiki; do
     "$MEGAREPO/bin/hubpush" --image "$image:local" "library/$image:$release"
   done
   ```

   `test.py` runs the theme's layout check (`theme/test/layout.test.mjs`)
   in Chromium against the disposable image. It needs `npm ci` in `theme/`
   and a Playwright Chromium build (`npx playwright-core install chromium`,
   or a build already in `~/.cache/ms-playwright`).

   Pin both registry digests under `cluster/`. Render `kustomize build ..`
   and dry-run on sea1. Back up before merging. Upgrade by reviewed PR;
   verify both rollouts, sign-in redirect, agent read and formatting page.
   If needed rebuild indexes with `php84 bin/indexer.php --loglevel error`.
3. For the **initial migration only**, apply `doku/cluster/network.yaml`
   with the staging overlay's ingress selector first, then `kubectl -n
   nepeat-wiki apply -k doku/stage` while Wiki.js still owns `wiki`. Verify
   `wiki-next.tail285d8f.ts.net`, Kata guest kernel, mounted volume after
   restart, client TLS, blocked egress and access refusals. Take an
   owner-only `pg_dump --format=custom wiki` from `service/wiki-db-rw`
   as in [WIKIJS.md](WIKIJS.md). Follow [migration](doku/migration/README.md).
   Fence both sites during the final import, including the old Git writer.
   The cutover PR stops Wiki.js and repoints the **existing** ingress.
   Repeat the dump with Wiki.js stopped; compare against the import
   before admitting writes. Resolve any differences privately. Delete only
   the temporary ingress, **not** the staging overlay or PVC.

## Backup, restore and rollback

The [nightly encrypted backup](doku/backup/README.md) runs in a separate
Kata CronJob. Use its recovery procedure for off-site copies. For a local
maintenance backup, use the steps below.

Ceph replication is not a backup. Argo retains `dokuwiki` on prune/delete,
but deleting the claim manually can destroy the volume. For a consistent
backup fence the gateway, let requests drain and stream the full data tree:

```sh
umask 077
kubectl -n nepeat-wiki exec deploy/dokuwiki -- tar -C /data -czf - . > wiki-data.tgz
tar -tzf wiki-data.tgz >/dev/null
```

Store encrypted copies outside the cluster, including before upgrades.
The archive includes pages, attic, media, metadata, indexes and account
mapping; keep the image digests and separate OpenBao recovery material.
Test restore with a fresh claim, no ingress and the matching image: mount
the claim on an isolated maintenance pod as UID 10001, extract with
`tar -C /data -xzf -` over `kubectl exec -i`, then start the deployment
against that claim. Verify page history, media, mapping and indexing
before switching the target. Never extract over an active wiki.

For a bad update revert the image pins and, only if needed, switch to
the restored claim. For a full rollback fence DokuWiki, back it up, and
preserve any post-cutover writes for manual reconciliation. Set the
old `wiki` deployment to one replica and the existing `wiki` ingress
backend to `wiki` instead of `wiki-gate` in Git. Revert the Nix bridge
if needed. [Wiki.js](WIKIJS.md) still has its database, secrets, callback
and repository; check for intervening Git edits before resuming sync.
Do not restore a dump over an intact database.
