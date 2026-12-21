"""Per-utility feed definitions: URL, data dir name and a parser."""

from . import pse, scl

PROVIDERS = {p.KEY: p for p in (pse, scl)}
