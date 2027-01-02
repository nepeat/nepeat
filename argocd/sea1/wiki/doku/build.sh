#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build
(cd gate && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o ../build/gate .)
(cd rich && npm ci --ignore-scripts && npm run build)
docker build --target gate -t wiki-gate:local .
docker build --build-context frontend=../../../../aislop/frontend --target wiki -t dokuwiki:local .
