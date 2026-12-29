"""How much there is that counts: real, unique photos with a readable date, an allowed license and a confirmed text.

Usage: count.py [--json]    reads manifest.jsonl and looks at the files themselves
"""
import collections
import json
import sys

from common import ROOT, rows

ALLOWED = {"CC0 1.0", "Public domain", "CC BY 2.0", "CC BY 2.5", "CC BY 3.0", "CC BY 4.0", "CC BY-SA 2.0", "CC BY-SA 2.5", "CC BY-SA 3.0", "CC BY-SA 4.0"}


def main():
    seen, tables, size, why = set(), collections.defaultdict(collections.Counter), collections.Counter(), collections.Counter()
    for row in rows(ROOT / "manifest.jsonl"):
        file = ROOT / row["file"]
        reason = ("no file" if not file.exists() else "license" if row["license"] not in ALLOWED or not row["author"] else "copy" if row["sha256"] in seen or row.get("copy_of") else
                  "drawn" if row.get("drawn") else None)
        if reason:
            why[reason] += 1
            continue
        seen.add(row["sha256"])
        good = [line for line in row["lines"] if line.get("status") == "accepted" and (line.get("text") or line.get("dates"))]
        part = "date" if good else "none" if row.get("status") == "counterexample" else "open"
        size[part] += file.stat().st_size
        size[part + " photos"] += 1
        if good:
            size["lines"] += len(good)
            for field in ("source", "license", "kind", "print", "view", "split"):
                tables[field][row.get(field) or "?"] += 1
    result = {"gb": round(size["date"] / 1e9, 3), "photos": size["date photos"], "lines": size["lines"], "counterexamples": size["none photos"], "counterexamples_gb": round(size["none"] / 1e9, 3),
              "open": size["open photos"], "left_out": dict(why)} | {k: dict(v.most_common()) for k, v in tables.items()}
    print(json.dumps(result, ensure_ascii=False, indent=None if "--json" in sys.argv else 1))


if __name__ == "__main__":
    main()
