# Papers on sea1

**papers.owo.me runs from this directory.** What reaches master here is rolled
out within a few minutes. The image build alone does not deploy anything.
Argo CD owns `nepeat-papers` and reverts live edits.

## Rolling out a new version

From this directory, on a new branch from `origin/master`:

```sh
k() { kubectl --context vkube-admin@sea1 -n nepeat-papers "$@"; }
gh run list -R nepeat/nepeat -w papers.yml -b master -e push -s success -L 3
./pin-image RUN_ID
git diff --name-only "$(git show HEAD:./kustomization.yaml | sed -n 's/.*newTag: sha-\([0-9a-f]*\)@.*/\1/p')" \
    "$(sed -n 's/.*newTag: sha-\([0-9a-f]*\)@.*/\1/p' kustomization.yaml)" -- ':(top)aislop/papers/crates/papers/migrations'

job=before-$(date +%s)
k create job "$job" --from=cronjob/papers-base
k wait "job/$job" --for=condition=Complete --timeout=65m

git commit -am "papers: roll out ..." && git push -u origin HEAD && gh pr create --fill
gh pr checks --watch && gh pr merge --rebase --match-head-commit "$(git rev-parse HEAD)"
```

A file named by `git diff` is a change of the tables. It decides the way back.
Numbers may come in any order, but an image has to hold every change that the
database already has.
Then watch and check:

```sh
image=$(sed -n 's/^    newTag: //p' kustomization.yaml)
until k get deploy papers-api -o yaml | grep -q "image: .*$image"; do sleep 10; done
for part in reader tagger records api; do k rollout status "deploy/papers-$part"; done
k get cluster papers-db
k logs deploy/papers-records --tail=20
k logs deploy/papers-api --tail=20
curl -so /dev/null -w '%{http_code}\n' https://papers.owo.me/api/v1/catalog
```

Both database instances are ready, the last line is 401, and no `Papers` alert
fires. The old pods stay until the new ones are ready, so a version that does not
start leaves papers online.

### The way back

- **The tables did not change:** `git revert` the pin on a new branch and merge
  it in the same way.
- **The tables changed:** an older version does not start on newer tables. Fix it
  with a new version. The copy from before the rollout is the last resort: see
  the [incident cutover](RECOVERY.md#incident-cutover-only). Everything that came
  in since is lost with it.

## Before the first merge

1. Wait for the API, production client, sign-in, tagger and image workflow
   on master. Pick a successful **push** run of `papers.yml` that contains
   them all. Make the GHCR package public for anonymous pulls. From this
   directory on the deployment branch, run:

   ```sh
   git fetch origin master
   gh run list -R nepeat/nepeat -w papers.yml -b master -e push -s success
   ./pin-image RUN_ID
   kustomize build . | kubectl --context vkube-admin@sea1 -n default apply \
       --server-side --dry-run=server --validate=strict -f -
   ```

   Review and commit the resulting full SHA and digest. `awaiting-first-release`
   is intentionally not a published image. The draft check permits it;
   the ready-for-review check does not. Confirm that the selected build
   serves the production assets and denies an anonymous catalog request.
2. After approval, merge the [cluster prerequisites](https://github.com/general-programming/megarepo/pull/963)
   first. Verify namespace, service accounts, VaultAuth, Traefik egress and
   monitoring sync. Apply the papers-only Vault policy and role, provision
   the locked archive and escrow the crypt fields per [Recovery](RECOVERY.md).
   Write the changed shared policy `k8s-read` as well: it keeps every other
   namespace away from `app/papers`. The alerts stay quiet until the database
   has existed for half an hour.
3. Set the following KV v2 entries on the `secret` mount. Use separate
   credentials; the operators generate the DB and OBC Secrets.

   | Path | Fields |
   |---|---|
   | `app/papers` | `PAPERS_KEY`: a fresh 32-byte random value encoded as hex for the internal records API |
   | `app/papers/google` | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` for a Google Web application with redirect `https://papers.owo.me/auth/callback`; `SIGN_IN_EMAILS`: comma-separated verified household accounts; `SIGN_IN_ADMINS`: optional comma-separated subset for `/admin` |
   | `app/papers/claude` | `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_WORKSPACE_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_FEDERATION_RULE_ID` |

   No local access mode or API key is imported. The API does not start without
   `papers-google`, nor the tagger without `papers-claude`. Both start on their
   own once the values are in Vault.
   Use the cluster's service-account issuer for Claude, exact subject
   `system:serviceaccount:nepeat-papers:papers-tagger`, audience
   `https://api.anthropic.com`. Only the tagger gets a projected token
   (600 seconds); it does not get the originals bucket.
4. Check that no conflicting DNS record exists. ExternalDNS manages a
   proxied CNAME to the same Traefik target as the other household apps.
   An upload is at most 95 MB, below Cloudflare's 100 MB.

## At launch

After the deployment merge, check Argo sync and `kubectl --context
vkube-admin@sea1 -n nepeat-papers get deploy,cluster,obc,vaultstaticsecret,cronjob`.
Confirm the TLS certificate, the signed-out page and a 401 from
`/api/v1/catalog` without cookies. Check a denied account and an allowed
account. Use invented files to verify the assembled pages, original bytes,
tagging and rates. Verify the scrape targets and alerts. Complete both initial
backups and a restore from R2 before accepting real documents.

Traffic on the service network:

| Caller | Allowed destinations |
|---|---|
| Traefik | API HTTP 8080 only |
| API | Reader, tagger, records health check, database, Ceph originals, Google sign-in, ECB rates and inventory's port for invoices, 8081 |
| Records | Reader, tagger, database and Ceph originals; internal Service only. The API has no records key. |
| Reader | No outgoing connections |
| Tagger | Database for the spending ledger and Claude HTTPS |
| vmagent | Records `/metrics` on 8080, WAL on 9090 and CNPG on 9187 |
| Backup pods | R2 over HTTPS; only receiver/base to PostgreSQL and only files to Ceph |

App Services map 80 to 8080. Database clients verify the CNPG CA and
hostname on 5432. Internal HTTP and the host-network Ceph gateway on 7480
are not TLS hops. Policy restricts identities and ports, and for
the API's way to records also the request: only `GET /healthz`.
The API signs in to inventory with a token of its ServiceAccount `papers-api`,
which is in megarepo. Without that account its pods do not start.
The tagger, records and API share the database owner; this is not isolation
between SQL schemas. Protect the namespace, Vault readers and Git write access.

## Capacity and rollback

Keep `CLAUDE_MONTHLY_BUDGET_CENTS` at `1000000` ($10,000 per UTC month) on
both the tagger, which enforces it, and the API, which reports it in Admin.
Searches can use only the first half of the shared budget. Changing the
limit does not reset the ledger.

Two 16 GiB Ceph RBD database volumes on distinct nodes, a separate 2 GiB
WAL spool and an originals OBC. Replication is asynchronous. Allow temporary
space for the base (up to 32 GiB) and the restore drill (40 GiB).
One pod of each service, plus one extra per service during rolling updates.

On an amd64 CPU with three reader threads, one invented 14-page scan
finished in 19 s (658 MiB reader peak, 38 CPU-seconds). A 128 MiB multipart
request with 38 JPEGs at 12 MP finished in 70 s (1,058 MiB reader peak,
132 CPU-seconds). Peak API/records/rules-tagger usage was 458/141/17 MiB.
Limits leave room for larger decodes, storage transfers and overlaps.
These are sequential local measurements, not a concurrent load test.

To withdraw public access, remove the Ingress through Git and check DNS.
Fence writers before a data change. For a bad release see
[the way back](#the-way-back). Keep the namespace,
database, OBC, spool, archive, keys and scheduled protection. Do not roll
back by deleting the directory, namespace or Terraform resources.
