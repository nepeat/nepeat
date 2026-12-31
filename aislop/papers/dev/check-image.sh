#!/bin/sh
set -eu
export DATABASE_PASSWORD=test-only PAPERS_KEY=test-only PAPERS_LOCAL=
export PUBLIC_URL=https://papers.example.com OIDC_CLIENT_ID=test-only OIDC_CLIENT_SECRET=test-only
export SIGN_IN_EMAILS=demo@example.com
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

session=0123456789012345678901234567890123456789012
get() {
    compose exec -T api curl -sS -H 'Accept: text/html' -w '\n%{http_code}\n' "$@"
}
compose exec -T database psql -U papers -c "
    WITH login AS (INSERT INTO sign_in_logins (issuer, subject, address)
        VALUES ('https://accounts.google.com', '1', 'demo@example.com') RETURNING id)
    INSERT INTO sign_in_sessions (token_hash, login_id, expires_at)
        SELECT sha256('$session'), id, now() + interval '1 hour' FROM login"
for path in / /library /api/v1/catalog /nothing; do
    get "http://localhost:8080$path" > stranger.txt
    grep -x 401 stranger.txt
    grep 'Sign in with Google' stranger.txt
    if grep '/assets/' stranger.txt; then exit 1; fi
done
rm stranger.txt
get -H "Cookie: __Host-papers=$session" http://localhost:8080/api/v1/catalog | grep -x 200
if [ -f web/package.json ]; then
    get -H "Cookie: __Host-papers=$session" http://localhost:8080/ | grep '/assets/'
fi

if [ -n "${CHROME:-}" ]; then
    export PUBLIC_URL= PAPERS_LOCAL=1
    compose up --no-build --detach --no-deps --wait --wait-timeout 30 api
    browser=$(mktemp -d)
    npm install --prefix "$browser" --no-audit --no-fund --ignore-scripts "playwright-core@$(node -p 'require("./web/package.json").devDependencies["playwright-core"]')"
    cp dev/check-browser.mjs "$browser/"
    endpoint=$(compose port api 8080)
    PAPERS_API_PORT=${endpoint##*:} node "$browser/check-browser.mjs"
fi
