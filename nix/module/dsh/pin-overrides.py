"""Pin npm packages in a dsh profile through pnpm-workspace.yaml overrides.

usage: dsh-pin-overrides <pnpm-workspace.yaml> <name>=<version>...

Sets each override (and exempts the pinned names from minimumReleaseAge, so a
fresh release still installs); prints "changed" when the file was rewritten so
the caller can reinstall. Other keys are kept as they are.
"""

import sys
import tempfile
from pathlib import Path

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq

path = Path(sys.argv[1])
pins = dict(arg.split("=", 1) for arg in sys.argv[2:])
yaml = YAML()
doc = yaml.load(path.read_text()) if path.exists() else None
if doc is None:
    doc = CommentedMap(packages=["."])

changed = False
overrides = doc.setdefault("overrides", CommentedMap())
excludes = doc.setdefault("minimumReleaseAgeExclude", CommentedSeq())
for name, version in pins.items():
    if overrides.get(name) != version:
        overrides[name] = version
        changed = True
    if name not in excludes:
        excludes.append(name)
        changed = True

if changed:
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        yaml.dump(doc, tmp)
    Path(tmp.name).chmod(0o644)
    Path(tmp.name).replace(path)
    print("changed")
