FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl && rm -r /var/lib/apt/lists/*

FROM base AS parts
COPY papers/dev/fetch.sh /
RUN sh /fetch.sh /parts && rm /parts/*.tgz

FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS screens
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY papers/web/package.json papers/web/
COPY frontend/package.json frontend/
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile
COPY frontend frontend
COPY papers/web papers/web
WORKDIR /app/papers/web
RUN pnpm run build && test -s dist/index.html

FROM rust:1.101-slim-trixie@sha256:80ef3a39857119e38e07dec5b547e64e0834a0454a94786fd3b4addf82d18f97 AS build
WORKDIR /src
# "cuda" makes a reader for an NVIDIA card. It also needs the GPU build of ONNX Runtime in place of the one above.
ARG FEATURES=
# How many processors the build may use.
ARG CARGO_BUILD_JOBS=default
COPY papers/Cargo.toml papers/Cargo.lock ./
COPY papers/crates/claude-budget/Cargo.toml crates/claude-budget/
COPY papers/crates/job-queue/Cargo.toml crates/job-queue/
COPY papers/crates/page-reader/Cargo.toml crates/page-reader/
COPY papers/crates/papers/Cargo.toml crates/papers/
COPY papers/crates/sign-in/Cargo.toml crates/sign-in/
# The libraries first, with empty crates of our own, so that a change to our code does not compile them again.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    for crate in crates/*; do mkdir "$crate/src" && touch "$crate/src/lib.rs"; done \
    && rm crates/papers/src/lib.rs && echo 'fn main() {}' > crates/papers/src/main.rs \
    && cargo build --release --locked --package papers --features "$FEATURES" && rm -r crates
COPY papers/crates crates
COPY papers/web/src/shared/billing.json web/src/shared/
COPY papers/web/src/client/public/auth/look web/src/client/public/auth/look
# Cargo compares times, and a checkout can be older than the empty crates.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    find crates -type f -exec touch {} + \
    && cargo build --release --locked --package papers --features "$FEATURES" && cp target/release/papers /papers

FROM base
# A volume for the originals takes over who owns this folder.
RUN install --directory --owner 65534 --group 65534 /files /files/originals
COPY --from=parts /parts /opt/papers
COPY --from=screens /app/papers/web/dist /srv/papers
COPY --from=build /papers /usr/local/bin/papers
ENV MODELS_PATH=/opt/papers PDFIUM_PATH=/opt/papers/libpdfium.so ORT_DYLIB_PATH=/opt/papers/libonnxruntime.so \
    PAPERS_LISTEN=0.0.0.0:8080 PAPERS_WEB=/srv/papers
USER 65534:65534
EXPOSE 8080
HEALTHCHECK --interval=10s --start-period=30s --start-interval=1s CMD ["curl", "--fail", "--silent", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["papers"]
