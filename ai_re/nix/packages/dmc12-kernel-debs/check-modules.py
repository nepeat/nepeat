#!/usr/bin/env python3
"""Check a staged DMC-12 module tree against Debian's matching arm64 ABI."""
import argparse
from pathlib import Path


def inventory(directory, name):
    paths = set((directory / name).read_text().splitlines())
    if not paths or any(not p.endswith(".ko") for p in paths):
        raise ValueError(f"invalid {directory / name}")
    return paths


def enabled(path):
    return dict(line.split("=", 1) for line in path.read_text().splitlines()
                if line.startswith("CONFIG_") and line.endswith(("=m", "=y")))


def check(reference, config, tree):
    deb = enabled(reference / "config")
    host = enabled(config)
    modules = inventory(reference, "modules.order")
    builtin = inventory(reference, "modules.builtin")
    embedded = inventory(tree, "modules.builtin")
    shipped = set()
    for path in tree.rglob("*.ko*"):
        if path.is_file() and path.name.endswith((".ko", ".ko.gz", ".ko.xz", ".ko.zst")):
            shipped.add(str(path.relative_to(tree)).split(".ko", 1)[0] + ".ko")

    expected = {k for k, v in deb.items() if v == "m"}
    missing = {
        "disabled Debian modular symbols": expected - host.keys(),
        "missing Debian modules": modules - shipped - embedded,
        "missing Debian built-ins": builtin - shipped - embedded,
        "listed but unpackaged": inventory(tree, "modules.order") - shipped,
    }
    print(f"{len(expected & host.keys())}/{len(expected)} modular settings enabled")
    print(f"{len(shipped)} loadable modules, {len(embedded)} built in")
    print(f"Debian modules ({len(modules)}): {len(modules & shipped)} packaged, "
          f"{len(modules & embedded)} built in")
    print(f"Debian built-ins ({len(builtin)}): {len(builtin & embedded)} built in, "
          f"{len(builtin & shipped)} packaged")
    for label, items in missing.items():
        if items:
            print(f"{len(items)} {label}")
            for item in sorted(items)[:30]:
                print(f"  {item}")
    return any(missing.values())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="Debian linux-base ABI directory")
    parser.add_argument("config", type=Path, help="DMC-12 boot/config-<release>")
    parser.add_argument("tree", type=Path, help="DMC-12 lib/modules/<release>")
    raise SystemExit(check(**vars(parser.parse_args())))
