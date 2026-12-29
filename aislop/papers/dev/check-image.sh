#!/bin/sh
set -eu
export DATABASE_PASSWORD=test-only PAPERS_KEY=test-only PAPERS_LOCAL=
compose() {
    docker compose -p papers-image-test --env-file /dev/null "$@"
}
trap 'compose down --volumes' EXIT
compose up --no-build --detach --wait --wait-timeout 120
compose exec -T records curl -fsS http://localhost:8080/metrics | grep -x 'papers_jobs_given_up 0'
compose exec -T database psql -U papers -c "INSERT INTO jobs (kind, key, given_up) VALUES ('check', '1', true)"
compose exec -T records curl -fsS http://localhost:8080/metrics | grep -x 'papers_jobs_given_up 1'
if [ -f web/package.json ]; then
    compose exec -T reader test -s /srv/papers/index.html
fi
if [ -d crates/papers/src/api ]; then
    status=$(compose exec -T api curl -sS -o /dev/null -w '%{http_code}' http://localhost:8080/api/v1/catalog)
    test "$status" = 401
    if [ -f web/package.json ]; then
        compose exec -T api curl -fsS http://localhost:8080/ | grep '/assets/'
    fi
fi
