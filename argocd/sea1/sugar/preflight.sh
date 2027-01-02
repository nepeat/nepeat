#!/usr/bin/env bash
# Checks that the megarepo prerequisites and the Vault secret for sugar are in place
# before argocd/sea1/sugar first syncs. Needs kubectl (context vkube-admin@sea1 or
# similar), kustomize, and a Vault login that can read secret/metadata/app/sugar.
set -euo pipefail
cd "$(dirname "$0")"

fail=0
say() { printf '%s\n' "$*"; }
bad() { printf 'FAIL: %s\n' "$*" >&2; fail=1; }

command -v kubectl >/dev/null || { echo 'kubectl is required' >&2; exit 2; }
command -v kustomize >/dev/null || { echo 'kustomize is required' >&2; exit 2; }
NS="${SUGAR_NAMESPACE:-nepeat-sugar}"
CTX="${SUGAR_KUBE_CONTEXT:-vkube-admin@sea1}"
k() { kubectl --context "$CTX" "$@"; }

# 1. The namespace exists (created by megarepo; this folder may not create it).
if k get namespace "$NS" >/dev/null 2>&1; then
  level="$(k get namespace "$NS" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')"
  if [ "$level" = "restricted" ]; then say "ok: namespace $NS exists, PSA enforce=restricted"
  else bad "namespace $NS exists but PSA enforce is '${level:-unset}', want restricted"; fi
else
  bad "namespace $NS does not exist; merge argocd/apps/infra/namespace/sea1/nepeat-sugar.yaml in megarepo"
fi

# 2. The manifests render (also catches a broken pin).
if kustomize build . >/dev/null; then say 'ok: kustomize build renders'
else bad 'kustomize build failed'; fi

# 3. The VaultAuth and the projected secret exist and are ready.
if k -n "$NS" get vaultauth sugar >/dev/null 2>&1; then say 'ok: VaultAuth sugar exists'
else bad "VaultAuth sugar missing in $NS; merge argocd/apps/infra/vault/sea1/nepeat-sugar.yaml in megarepo"; fi
if k -n "$NS" get vaultstaticsecret sugar-secrets >/dev/null 2>&1; then say 'ok: VaultStaticSecret sugar-secrets exists'
else bad 'VaultStaticSecret sugar-secrets missing; is this folder synced?'; fi
if k -n "$NS" get secret sugar-secrets >/dev/null 2>&1; then say 'ok: secret sugar-secrets is projected'
else bad 'secret sugar-secrets not projected yet; check VSO and the VaultAuth'; fi

# 4. The Vault path exists and holds the expected keys (needs a Vault token that can read the metadata).
if command -v bao >/dev/null || command -v vault >/dev/null; then
  vault_cmd="$(command -v bao || command -v vault)"
  for key in OIDC_ISSUER OIDC_CLIENT_ID OIDC_CLIENT_SECRET OIDC_TRUST_EMAILS FIRST_USER FIRST_USER_EMAILS; do
    if "$vault_cmd" kv get -field="$key" secret/app/sugar >/dev/null 2>&1; then say "ok: secret/app/sugar has $key"
    else bad "secret/app/sugar is missing $key (or the login cannot read it)"; fi
  done
else
  say 'skip: no bao/vault CLI; check secret/app/sugar by hand'
fi

# 5. Traefik may reach the app: megarepo's traefik-web-policy CiliumNetworkPolicy allows
#    egress to nepeat-sugar/sugar on port 8080 (spec.egress[].toEndpoints[] with toPorts).
if k -n traefik get ciliumnetworkpolicy traefik-web-policy -o json 2>/dev/null |
   python3 -c '
import json, sys
try:
    spec = json.load(sys.stdin)["spec"]
except Exception:
    sys.exit(1)
def port_matches(port):
    return str(port.get("port")) == "8080" or str(port.get("port")) == "http"
ok = False
for rule in spec.get("egress", []) or []:
    for endpoint in rule.get("toEndpoints", []) or []:
        labels = endpoint.get("matchLabels", {}) or {}
        if labels.get("io.kubernetes.pod.namespace") != "nepeat-sugar" or labels.get("app") != "sugar":
            continue
        to_ports = rule.get("toPorts", []) or []
        if not to_ports:
            ok = True  # endpoint allowed without a port restriction
        for entry in to_ports:
            for port in entry.get("ports", []) or []:
                if port_matches(port):
                    ok = True
sys.exit(0 if ok else 1)
'
then say 'ok: Traefik policy allows egress to nepeat-sugar/sugar on 8080'
else bad 'Traefik proxy-networkpolicy has no egress to nepeat-sugar/sugar on port 8080; merge it in megarepo (argocd/apps/infra/traefik/sea1/proxy-networkpolicy.yaml)'; fi

[ "$fail" = 0 ] && say 'all preflight checks passed' || { say 'preflight found problems above' >&2; exit 1; }
