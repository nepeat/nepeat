#!/usr/bin/env bash
set -euo pipefail

image=${1:-}
if [[ $# != 1 || ! $image =~ ^ghcr\.io/nepeat/nepeat/papers:sha-[0-9a-f]{40}@sha256:[0-9a-f]{64}$ ]]; then
  echo 'Usage: bash aislop/ship/smoke/check.sh ghcr.io/nepeat/nepeat/papers:sha-<40 hex>@sha256:<64 hex>' >&2
  exit 2
fi

prefix=papers-smoke-$(node -p 'crypto.randomUUID()')
if [[ -z ${PW:-} && ! -d aislop/papers/web/node_modules/playwright-core ]]; then
  (cd aislop/papers/web && pnpm install --ignore-scripts --frozen-lockfile --silent)
fi
postgres=postgres:18.7-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5
containers=()
cleanup() {
  local status=$?
  trap - EXIT
  if ((${#containers[@]})); then
    docker rm -fv "${containers[@]}" >/dev/null || status=1
  fi
  if [[ -n ${files:-} ]]; then docker volume rm "$files" >/dev/null || status=1; fi
  if [[ -n ${network:-} ]]; then docker network rm "$network" >/dev/null || status=1; fi
  if [[ -n ${front:-} ]]; then docker network rm "$front" >/dev/null || status=1; fi
  if [[ -n ${pulled:-} ]]; then docker image rm "$pulled" >/dev/null || status=1; fi
  if [[ -n ${anonymous:-} ]]; then rm -rf -- "$anonymous"; fi
  if ((status)); then
    echo "FAIL: papers smoke ($prefix, ${SECONDS}s)" >&2
  else
    echo "PASS: papers smoke ($image, ${SECONDS}s)"
  fi
  exit "$status"
}
files= network= front= pulled= anonymous=
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

start() {
  local name=$1 id
  shift
  id=$(docker create --network "$network" --network-alias "$name" --name "$prefix-$name" "$@")
  containers+=("$id")
  docker start "$id" >/dev/null
}

ready() {
  local name=$1 i
  for ((i=0; i<60; i++)); do
    if [[ $(docker inspect -f '{{.State.Health.Status}}' "$prefix-$name") == healthy ]]; then return; fi
    [[ $(docker inspect -f '{{.State.Running}}' "$prefix-$name") == true ]] || break
    sleep 1
  done
  echo "$name did not become healthy" >&2
  return 1
}

echo "Starting isolated papers services: $image"
anonymous=$(mktemp -d)
export DOCKER_CONFIG=$anonymous
ref=ghcr.io/nepeat/nepeat/papers@${image##*@}
if ! docker image inspect "$ref" >/dev/null 2>&1; then
  docker pull -q "$ref"
  pulled=$ref
fi
image=$ref
network=$(docker network create --internal "$prefix")
front=$(docker network create "$prefix-front")
files=$(docker volume create)
start database -e POSTGRES_USER=papers -e POSTGRES_PASSWORD=invented \
  --health-cmd 'pg_isready -h 127.0.0.1 -U papers' --health-interval 1s "$postgres"
start reader -e READER_THREADS=2 "$image" reader
ready database
db=(-e DATABASE_URL=postgresql://papers:invented@database/papers)
start tagger "${db[@]}" -e CLAUDE_MONTHLY_BUDGET_CENTS=0 "$image" tagger
shared=("${db[@]}" -e READER_URL=http://reader:8080 -e TAGGER_URL=http://tagger:8080
  -e PAPERS_FOLDER=/files/originals -v "$files:/files")
ready reader
ready tagger
start records "${shared[@]}" -e PAPERS_KEY=invented "$image" records
ready records
api=("${shared[@]}" -e RECORDS_URL=http://records:8080 -e CLAUDE_MONTHLY_BUDGET_CENTS=0)
start signed-out "${api[@]}" -e PUBLIC_URL=https://papers.example.invalid \
  -e OIDC_CLIENT_ID=smoke -e OIDC_CLIENT_SECRET=invented -e SIGN_IN_EMAILS=test@example.invalid "$image" api
id=$(docker create --network "$front" -p 127.0.0.1::8080 --name "$prefix-api" \
  "${api[@]}" -e PAPERS_LOCAL=1 "$image" api)
containers+=("$id")
docker network connect "$network" "$id"
docker start "$id" >/dev/null
ready api
ready signed-out
for path in / /api/v1/catalog; do
  status=$(docker exec "$prefix-signed-out" curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:8080$path")
  [[ $status == 401 ]] || { echo "Expected signed-out 401 on $path, got $status" >&2; exit 1; }
done
echo 'ok: signed-out home and catalog return 401'
address=$(docker port "$id" 8080/tcp)
passed=$(node aislop/ship/smoke/browser.mjs "$address")
if [[ $passed != 'timeline search shelves paper unsure add desktop phone' ]]; then
  echo "Incomplete browser checks: $passed" >&2
  exit 1
fi
for name in reader tagger records api; do ready "$name"; done
