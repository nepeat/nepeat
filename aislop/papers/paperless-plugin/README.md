# Plugin for Paperless-ngx

One parser class. It sends the file to the records service of [papers](../README.md) and gives Paperless the text,
the searchable PDF and the thumbnail that come back. It has no reading or tagging in it.

This folder is under the **GNU GPL 3.0** ([LICENSE](LICENSE)) and the rest of `papers` is under the MIT license. The
class runs inside Paperless-ngx, which is GPL-3.0-only, and imports from it. The services are programs of their own that
only speak HTTP with Paperless, so its license does not reach them. Whoever passes on an image with Paperless and this
plugin in it has to offer the source of both.
