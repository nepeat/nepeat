#!/usr/bin/env python3
"""Check that every tracked YAML and JSON file parses. Style is not checked."""

import json
import subprocess
import sys

import yaml

EXCLUDED = {
    # Intentionally empty: captured stdout of a command that is expected to fail.
    # Its hash is recorded in the neighbouring final-hashes.json.
    "aislop/devicehunt/research/batches/inventec-practical-2026-10-04/integration/unsupported-vendor.json",
}

YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def tracked_files():
    output = subprocess.check_output(["git", "ls-files", "--stage", "-z"])
    for entry in output.decode().split("\0"):
        if not entry:
            continue
        meta, path = entry.split("\t", 1)
        # Skip symlinks and submodules.
        if meta.startswith("100"):
            yield path


def reject_constant(value):
    raise ValueError(f"non-standard JSON constant: {value}")


def check_json(path):
    with open(path, encoding="utf-8") as handle:
        json.load(handle, parse_constant=reject_constant)


def check_yaml(path):
    # Composing accepts multiple documents and custom tags without constructing them.
    with open(path, "rb") as handle:
        for _ in yaml.compose_all(handle, Loader=YAML_LOADER):
            pass


CHECKS = {".json": check_json, ".yaml": check_yaml, ".yml": check_yaml}


def main():
    checked = 0
    failed = 0
    for path in tracked_files():
        check = next((f for ext, f in CHECKS.items() if path.lower().endswith(ext)), None)
        if check is None or path in EXCLUDED:
            continue
        checked += 1
        try:
            check(path)
        except (OSError, ValueError, yaml.YAMLError) as error:
            failed += 1
            message = " ".join(str(error).split())
            print(f"::error file={path}::{message}")
    print(f"checked {checked} files, {failed} failed, {len(EXCLUDED)} excluded")
    return 1 if failed or not checked else 0


if __name__ == "__main__":
    sys.exit(main())
