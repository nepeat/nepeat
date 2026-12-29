FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl && rm -r /var/lib/apt/lists/*

FROM base AS parts
COPY dev/fetch.sh /
RUN sh /fetch.sh /parts && rm /parts/*.tgz

FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS screens
WORKDIR /web
RUN --mount=type=bind,target=/src \
    if [ -d /src/web ]; then \
      cp -R /src/web/. . && npm install --global "$(node -p 'require("./package.json").packageManager')" \
      && pnpm install --frozen-lockfile && pnpm run build && test -s dist/index.html; \
    else mkdir dist; fi

FROM rust:1.101-slim-trixie@sha256:80ef3a39857119e38e07dec5b547e64e0834a0454a94786fd3b4addf82d18f97 AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
# "cuda" makes a reader for an NVIDIA card. It also needs the GPU build of ONNX Runtime in place of the one above.
ARG FEATURES=
# How many processors the build may use.
ARG CARGO_BUILD_JOBS=default
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked --package papers --features "$FEATURES" && cp target/release/papers /papers

FROM base
# A volume for the originals takes over who owns this folder.
RUN install --directory --owner 65534 --group 65534 /files /files/originals
COPY --from=parts /parts /opt/papers
COPY --from=screens /web/dist /srv/papers
COPY --from=build /papers /usr/local/bin/papers
ENV MODELS_PATH=/opt/papers PDFIUM_PATH=/opt/papers/libpdfium.so ORT_DYLIB_PATH=/opt/papers/libonnxruntime.so \
    PAPERS_LISTEN=0.0.0.0:8080 PAPERS_WEB=/srv/papers
USER 65534:65534
EXPOSE 8080
HEALTHCHECK --interval=10s --start-period=30s --start-interval=1s CMD ["curl", "--fail", "--silent", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["papers"]
