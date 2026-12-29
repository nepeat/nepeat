# Paperless-ngx with the plugin. The version is pinned: test-paperless.sh says whether a newer one still works.
FROM ghcr.io/paperless-ngx/paperless-ngx:3.6.3
COPY pyproject.toml LICENSE /plugin/
COPY papers_paperless /plugin/papers_paperless
RUN uv pip install --system --no-cache --no-deps /plugin && rm -r /plugin
