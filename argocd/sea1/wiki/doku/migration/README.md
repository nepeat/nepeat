# Offline Wiki.js page migration

Run `convert.py` on a trusted workstation with Python 3.10+ and a `pg_restore`
new enough to read the PostgreSQL archive. It reads COPY records via stdout;
it does not execute SQL, connect to a database, or fetch links. The archive
and generated files are private. Keep both outside the checkout, build context,
CI, and logs.

```sh
umask 077
work=$(mktemp -d /dev/shm/wiki-migration.XXXXXXXX)
archive=/absolute/path/to/private.dump  # owner-only, e.g. mode 0600
python3 convert.py "$archive" --write "$work/pages"
python3 convert.py "$archive" --check "$work/pages"
```

By default, no page grants agents access. **Only after reviewing the source
accounts and revision history**, add `--tag-mcp` to both commands and use a
fresh output directory. This places `{{tag>ai}}` alone on the first line when
the creator created the page via MCP and its path, title, and body still match
the last MCP revision (ignoring trailing body whitespace). MCP is a transport,
not proof of authorship. If that policy does not match the reviewed pages,
omit the flag and grant access individually after import. Existing non-reserved
tags are kept separately at the end of the page.

The converter handles one site and locale, published Markdown, simple lists,
headings, bold, inline code, pipe tables, root-relative page links and HTTP(S)
links. It maps `home` to `start`, keeps other compatible paths as namespaces,
and writes the title as the first heading. It checks visible text against the
saved Wiki.js HTML after normalizing whitespace, compares link destinations
against the HTML and internal link index, and checks every output file byte
for byte. It refuses to overwrite a directory. A failed check, unsupported
syntax, visibility restrictions, attachments, or comments require private
review; do not publish partial output. This is not an ACL, history, account,
description, or site-configuration migration.

Before cutover, use a final dump taken with editing paused. Back up the target,
check for collisions with any existing pages, and copy **the contents** of the
verified directory into DokuWiki's `data/pages` with ownership and permissions
appropriate for its runtime user. Keep the rest of `data` intact. Rebuild the
index (`php bin/indexer.php --loglevel error` from the DokuWiki installation as
its runtime user; keep errors private) and verify rendered headings, body text,
tables, links and agent access
in a private instance. `--check` compares exactly the imported files, so use
a staging directory without extra bundled or locally authored pages. Remove
the private scratch directory once the import and verification are complete.
