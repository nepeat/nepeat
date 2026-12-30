#!/usr/bin/env python3
"""Say whether a change needs the tests and the pictures of one project in aislop/.

  changes.py aislop/binventory [BASE] [HEAD]

Compares two commits, by default a merge with its first parent, prints why something has to run, and
writes tests=true|false and pictures=true|false to $GITHUB_OUTPUT. It fails if it cannot tell, and the
workflows then run everything.
"""

import json
import os
import posixpath
import re
import subprocess
import sys

import yaml

WORKSPACE = "aislop"
MANIFEST = f"{WORKSPACE}/package.json"
SETTINGS = f"{WORKSPACE}/pnpm-workspace.yaml"
LOCK = f"{WORKSPACE}/pnpm-lock.yaml"
CHECK = {".github/scripts/changes.py", ".github/workflows/changes.yml"}
SHOTS = ".github/workflows/frontend-shots.yml"

LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
SOURCE = (".ts", ".tsx", ".js", ".mjs", ".css", ".html")
# Whatever stands in quotes or in url() and could be the name of a file or a package.
NAMED = re.compile(r"""(?<=["'\x60])[\w@./+-]+(?=(?:\?[\w&=]+)?["'\x60])|(?<=url\()[\w@./+-]+(?=\))""")


class Tree:
    """The files of a commit."""

    blobs = None

    def __init__(self, commit):
        listed = subprocess.check_output(["git", "ls-tree", "-r", "-z", "--full-tree", commit]).decode()
        self.files = {}
        for entry in filter(None, listed.split("\0")):
            meta, path = entry.split("\t", 1)
            self.files[path] = meta.split()[2]

    def read(self, path):
        # One process for all files, because a check reads hundreds.
        Tree.blobs = Tree.blobs or subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.blobs.stdin.write(f"{self.files[path]}\n".encode())
        self.blobs.stdin.flush()
        _, kind, size = self.blobs.stdout.readline().decode().split()
        if kind != "blob":
            raise LookupError(f"{path} is a {kind}")
        text = self.blobs.stdout.read(int(size)).decode()
        self.blobs.stdout.read(1)
        return text


class Project:
    """What one project uses at one commit."""

    def __init__(self, tree, directory):
        self.tree = tree
        self.name = posixpath.relpath(directory, WORKSPACE)
        *self.tooling, self.lock = yaml.load_all(tree.read(LOCK), Loader=LOADER)
        self.importers = self.lock["importers"]
        self.linked = self.follow_links() if self.name in self.importers else []

    def dependencies(self, name):
        importer = self.importers[name]
        return {
            package: found["version"]
            for kind in ("dependencies", "devDependencies", "optionalDependencies")
            for package, found in importer.get(kind, {}).items()
        }

    def follow_links(self):
        """The project itself and the ones in the workspace that it uses."""
        names = [self.name]
        for name in names:
            for version in self.dependencies(name).values():
                if version.startswith("link:"):
                    other = posixpath.normpath(posixpath.join(name, version[len("link:"):]))
                    if other not in names:
                        names.append(other)
        return names

    def files_of(self, name):
        """The files of a project, without those of another project in one of its folders."""
        folder = f"{WORKSPACE}/{name}/"
        inner = tuple(f"{WORKSPACE}/{other}/" for other in self.importers if f"{WORKSPACE}/{other}/".startswith(folder) and other != name)
        return {path for path in self.tree.files if path.startswith(folder) and not (inner and path.startswith(inner))}

    def files(self):
        return set().union(*map(self.files_of, self.linked))

    def shared_settings(self):
        """What the shared files say to every project."""
        settings = yaml.load(self.tree.read(SETTINGS), Loader=LOADER)
        others = self.importers.keys() - set(self.linked)
        settings["packages"] = sorted(set(settings["packages"]) - others)
        return {
            MANIFEST: json.loads(self.tree.read(MANIFEST)),
            SETTINGS: settings,
            f"the pnpm version in {LOCK}": self.tooling,
            f"the settings in {LOCK}": {
                **{key: value for key, value in self.lock.items() if key not in ("importers", "packages", "snapshots")},
                ".": self.importers.get("."),
            },
        }

    def packages(self, names=None):
        """Each package that the project gets, directly or not, as the lock file describes it."""
        todo = [
            (package, version)
            for name in self.linked
            for package, version in self.dependencies(name).items()
            if not version.startswith("link:") and (names is None or package in names[name])
        ]
        found = {}
        while todo:
            package, version = todo.pop()
            key = f"{package}@{version}"
            if key not in self.lock["snapshots"]:
                key = version
            if key in found:
                continue
            snapshot = self.lock["snapshots"][key]
            found[key] = (snapshot, self.lock["packages"][key.split("(")[0]])
            for kind in ("dependencies", "optionalDependencies"):
                todo.extend(snapshot.get(kind, {}).items())
        return found

    def resolve(self, folder, at, name):
        """The file of the project that a name in another of its files means."""
        for start in (posixpath.dirname(at), folder):
            path = posixpath.normpath(posixpath.join(start, name))
            stem = re.sub(r"\.m?js$", "", path)
            for one in (path, f"{stem}.ts", f"{stem}.tsx", f"{path}/index.ts", f"{path}/index.tsx"):
                if one in self.tree.files:
                    return one
        return None

    def visible(self):
        """The files that a picture can depend on, and the packages that the pages use.

        Pages are the folders of src/ with an index.html. From those, the build and the picture tour it
        follows every name of a file, but not into the server.
        """
        folder = f"{WORKSPACE}/{self.name}"
        own = self.files_of(self.name)
        documents = {path for path in own if path.endswith(".md")}
        sites = tuple(
            posixpath.dirname(path) + "/" for path in own if re.fullmatch(rf"{re.escape(folder)}/src/[^/]+/index\.html", path)
        )
        tour = f"{folder}/dev/shots.ts"
        if not sites or tour not in own:
            raise LookupError(f"{folder} has no pages in src/ or no dev/shots.ts")
        todo = [path for path in own - documents if path.startswith(sites)] + [tour]
        if f"{folder}/vite.config.ts" in own:
            todo.append(f"{folder}/vite.config.ts")
        files = set(todo)
        named = {name: set() for name in self.linked}
        exports = {}
        for path in todo:
            if not path.endswith(SOURCE):
                continue
            for name in NAMED.findall(self.tree.read(path)):
                other = self.resolve(folder, path, name)
                if other in own and other not in files and re.match(rf"{re.escape(folder)}/(dev/|src/(?!server/)|vite\.)", other):
                    files.add(other)
                    todo.append(other)
                if not path.startswith(f"{folder}/dev/"):
                    named[self.name].add(name)
        for linked in self.linked[1:]:
            shared = f"{WORKSPACE}/{linked}/"
            exports[f"the exports of {WORKSPACE}/{linked}"] = json.loads(self.tree.read(f"{shared}package.json")).get("exports")
            for path in self.files_of(linked):
                if path.startswith((f"{shared}src/", f"{shared}shots/")):
                    files.add(path)
                    if path.startswith(f"{shared}src/") and path.endswith(SOURCE):
                        named[linked].update(NAMED.findall(self.tree.read(path)))
        used = {
            linked: {
                package
                for package in self.dependencies(linked)
                if any(name == package or name.startswith(f"{package}/") for name in names)
            }
            for linked, names in named.items()
        }
        # The same contents look the same, whatever else the lock file says about them.
        return files, exports | {key: package["resolution"] for key, (_, package) in self.packages(used).items()}


def differing(before, after):
    return sorted(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))


def decide(before, after, directory, workflow=""):
    """Why the tests and the pictures of a project have to run. Without a reason they do not."""
    changed = set(differing(before.files, after.files))
    old, new = Project(before, directory), Project(after, directory)
    if new.name not in new.importers:
        raise LookupError(f"{directory} is not in {LOCK}")
    if new.name not in old.importers:
        return {"tests": [f"{directory} is new"], "pictures": [f"{directory} is new"]}
    own = {workflow} | CHECK
    loose = {path for path in changed if posixpath.dirname(path) == WORKSPACE} - {MANIFEST, SETTINGS, LOCK}
    tests = sorted(changed & (old.files() | new.files() | own | loose))
    tests += differing(old.shared_settings(), new.shared_settings())
    tests += [
        f"the dependencies of {WORKSPACE}/{name}" for name in new.linked if old.importers.get(name) != new.importers[name]
    ]
    tests += differing(old.packages(), new.packages())
    if old.lock["lockfileVersion"] != new.lock["lockfileVersion"]:
        return {"tests": tests, "pictures": tests}
    (old_files, old_packages), (new_files, new_packages) = old.visible(), new.visible()
    pictures = sorted(changed & (old_files | new_files | own | {SHOTS})) + differing(old_packages, new_packages)
    return {"tests": tests, "pictures": pictures}


def main(directory, base="HEAD^1", head="HEAD"):
    # owner/repository/.github/workflows/name.yml@ref
    workflow = os.environ.get("GITHUB_WORKFLOW_REF", "").split("@")[0].split("/", 2)[-1]
    lines = []
    for what, reasons in decide(Tree(base), Tree(head), directory.rstrip("/"), workflow).items():
        lines.append(f"{what}={'true' if reasons else 'false'}")
        print(lines[-1])
        for reason in reasons[:20]:
            print(f"  {reason}")
        if len(reasons) > 20:
            print(f"  and {len(reasons) - 20} more")
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main(*sys.argv[1:])
