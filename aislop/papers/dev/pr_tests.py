"""Show or run the Papers checks affected by a pull request."""

import argparse
import json
import os
import shlex
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
LIBRARIES = {"claude-budget", "job-queue", "sign-in"}
WORKSPACE = LIBRARIES | {"papers", "page-reader"}
ALL = WORKSPACE | {"parts"}
INPUTS = ["--", ":/aislop/papers", ":/.github/workflows/papers.yml"]


def affected(path):
    if path == ".github/workflows/papers.yml":
        return ALL
    if not path.startswith("aislop/papers/"):
        return set()
    path = path.removeprefix("aislop/papers/")
    if path in {"api/types.ts", "web/src/shared/types.ts", "web/src/shared/billing.json"}:
        return {"papers"}
    if path.startswith("web/src/client/public/auth/look/"):
        return {"papers", "parts"}
    if path.startswith("web/") or path in {"README.md", "api/API.md", "crates/claude-budget/README.md", "dev/phone.py"}:
        return set()
    if path in {".env.example", "Dockerfile", "Dockerfile.dockerignore", "compose.yaml", "dev/check-image.sh"}:
        return {"parts"}
    if path == "crates/papers/tests/parts.rs":
        return {"papers", "parts"}
    if path.startswith(("crates/page-reader/src/", "crates/page-reader/tests/")):
        return WORKSPACE
    for library in LIBRARIES:
        if path.startswith((f"crates/{library}/src/", f"crates/{library}/tests/", f"crates/{library}/examples/")):
            return {"papers", library}
    if path.startswith("crates/papers/"):
        file = path.removeprefix("crates/papers/")
        if file in {"src/wire.rs", "tests/reader.rs"}:
            return WORKSPACE
        if file in {"src/api/mod.rs", "src/records/mod.rs", "src/tagger/mod.rs"}:
            return {"papers", "parts"}
        if file.startswith(("src/api/", "src/tagger/", "src/records/", "migrations/")) or file in {
            "src/date.rs", "src/files.rs", "tests/names.json", "tests/door.rs", "tests/photo.rs"
        }:
            return {"papers"}
    return ALL


def changed(base, ci):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT)

    refs = ["HEAD^1", "HEAD"] if ci else [git("merge-base", base, "HEAD").strip()]
    paths = git("diff", "--no-renames", "--no-relative", "--name-only", "-z", *refs, *INPUTS)
    if not ci:
        paths += git("ls-files", "--others", "--exclude-standard", "--full-name", "-z", *INPUTS)
    return os.fsdecode(paths).split("\0")[:-1]


def workspace_targets():
    metadata = subprocess.check_output(["cargo", "metadata", "--locked", "--no-deps", "--format-version=1"], cwd=ROOT)
    targets = set()
    for package in json.loads(metadata)["packages"]:
        for target in package["targets"]:
            kind = target["kind"][0]
            if target["test"] and kind in {"test", "example", "bench"}:
                targets.add((kind, target["name"]))
    targets -= {("test", "long"), ("test", "read")}
    return shlex.join([arg for kind, name in sorted(targets) for arg in (f"--{kind}", name)])


def commands(selected, split=False):
    if "page-reader" in selected:
        yield "sh dev/fetch.sh models"
        if split:
            yield "cargo test --workspace --locked --lib --bins " + workspace_targets()
            yield "cargo test --workspace --locked --doc"
        else:
            yield "cargo test --workspace --locked"
    elif "papers" in selected:
        libraries = sorted(selected & LIBRARIES)
        cargo = "cargo test --locked -p papers" + "".join(f" -p {name}" for name in libraries)
        targets = " --bin papers --test door --test photo"
        if libraries:
            targets += " --lib"
        if "job-queue" in libraries:
            targets += " --test queue"
        yield cargo + targets
        if libraries:
            yield cargo + " --doc"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="origin/master")
    parser.add_argument("--ci", action="store_true", help="Compare the GitHub merge commit to its first parent")
    parser.add_argument("--split", action="store_true", help="Run long and read in the parallel reader job")
    parser.add_argument("--run", action="store_true", help="Run the selected Cargo tests (requires TEST_DATABASE_URL)")
    args = parser.parse_args()
    try:
        selected = ALL if args.split and not args.ci else set().union(*(affected(path) for path in changed(args.base, args.ci)))
    except subprocess.CalledProcessError:
        print("No reliable diff; running all checks.")
        selected = ALL
    tests = list(commands(selected, args.split))
    if args.split and "page-reader" in selected:
        print("Run separately: long and read in the reader job")
    for command in tests:
        print(command)
    if "parts" in selected:
        print("Run separately: cargo test --package papers --test parts --locked -- --ignored --nocapture && sh dev/check-image.sh")
    omitted = sorted(ALL - selected)
    if "papers" in selected and "page-reader" not in selected:
        omitted.append("papers/tests/reader")
    print("Omitted:", ", ".join(omitted) or "nothing", flush=True)
    if args.ci and not args.run:
        job = {"parts": "parts", "reader": "page-reader"}.get(os.environ["GITHUB_JOB"], "papers")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print(f"run={str(job in selected).lower()}", file=output)
    if args.run and tests:
        if not os.environ.get("TEST_DATABASE_URL"):
            parser.error("Set TEST_DATABASE_URL to an empty PostgreSQL database for the selected tests")
        os.environ.setdefault("MODELS_PATH", str(ROOT / "models"))
        os.environ.setdefault("PDFIUM_PATH", str(ROOT / "models/libpdfium.so"))
        os.environ.setdefault("ORT_DYLIB_PATH", str(ROOT / "models/libonnxruntime.so"))
        for command in tests:
            subprocess.run(shlex.split(command), cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
