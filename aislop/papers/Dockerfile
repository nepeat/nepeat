# One image for the reader, the tagger and the records service.
FROM debian:trixie-slim AS parts
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl && rm -r /var/lib/apt/lists/*
COPY dev/fetch.sh /
RUN sh /fetch.sh /parts && rm /parts/*.tgz

FROM rust:1.99-slim-trixie AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
# "cuda" makes a reader for an NVIDIA card. It also needs the GPU build of ONNX Runtime in place of the one above.
ARG FEATURES=
# How many processors the build may use.
ARG CARGO_BUILD_JOBS=default
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked --package papers --features "$FEATURES" && cp target/release/papers /papers

FROM debian:trixie-slim
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl && rm -r /var/lib/apt/lists/*
# A volume for the originals takes over who owns this folder.
RUN install --directory --owner 65534 --group 65534 /files /files/originals
COPY --from=parts /parts /opt/papers
COPY --from=build /papers /usr/local/bin/papers
ENV MODELS_PATH=/opt/papers PDFIUM_PATH=/opt/papers/libpdfium.so ORT_DYLIB_PATH=/opt/papers/libonnxruntime.so \
    PAPERS_LISTEN=0.0.0.0:8080
USER 65534
EXPOSE 8080
HEALTHCHECK --interval=10s --start-period=30s --start-interval=1s CMD ["curl", "--fail", "--silent", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["papers"]
