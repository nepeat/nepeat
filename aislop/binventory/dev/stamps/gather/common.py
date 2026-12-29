"""What the programs of the photo collection share: where it lives, and the lines of its lists."""
import json
import os
from pathlib import Path

ROOT = Path(os.environ["EXPIRATION_MODEL"])
AGENT = "binventory-expiration-dataset/1.0 (+https://github.com/nepeat/nepeat)"


def rows(path):
    path = Path(path)
    return [json.loads(line) for line in path.open(encoding="utf-8")] if path.exists() else []


def save(path, items):
    """Writes the whole list next to the old one and then puts it in its place."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    with part.open("w", encoding="utf-8") as out:
        out.writelines(json.dumps(item, ensure_ascii=False) + "\n" for item in items)
    part.replace(path)
