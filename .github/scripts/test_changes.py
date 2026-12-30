#!/usr/bin/env python3
"""Tests of changes.py on a small copy of the workspace, with the changes of real pull requests."""

import hashlib
import unittest

import yaml

from changes import decide

APPS = {"binventory": "aislop/binventory", "papers": "aislop/papers/web", "stripes": "aislop/stripes"}
WORKFLOW = {"binventory": ".github/workflows/binventory.yml", "papers": ".github/workflows/papers-web.yml"}


class Files:
    """A commit that exists only in memory."""

    def __init__(self, texts):
        self.texts = texts
        self.files = {path: hashlib.sha1(text.encode()).hexdigest() for path, text in texts.items()}

    def read(self, path):
        return self.texts[path]


def importer(packages, dev=None, frontend="../frontend"):
    kinds = {"dependencies": {"@aislop/frontend": f"link:{frontend}", **packages}, "devDependencies": dev or {}}
    return {kind: {name: {"specifier": "*", "version": version} for name, version in found.items()} for kind, found in kinds.items()}


def workspace():
    lock = {
        "lockfileVersion": "9.0",
        "settings": {"autoInstallPeers": True},
        "importers": {
            "binventory": importer(
                {"@fontsource/barlow-semi-condensed": "5.3.1", "hono": "5.0.5", "preact": "11.3.0"},
                {"vitest": "5.1.2(vite@8.4.6)"},
            ),
            "frontend": {
                "dependencies": {"preact": {"specifier": "*", "version": "11.3.0"}},
                "devDependencies": {
                    "eslint": {"specifier": "*", "version": "10.17.0"},
                    "typescript": {"specifier": "*", "version": "@typescript/typescript6@6.0.2"},
                    "vite": {"specifier": "*", "version": "8.4.6"},
                },
            },
            "papers/web": importer(
                {"@fontsource/barlow-semi-condensed": "5.3.1", "marked": "18.4.4", "preact": "11.3.0"}, frontend="../../frontend"
            ),
        },
        "packages": {
            name: {"resolution": {"integrity": f"sha512-{name}"}}
            for name in (
                "@fontsource/barlow-semi-condensed@5.3.1", "@typescript/typescript6@6.0.2", "eslint@10.17.0", "hono@5.0.5",
                "marked@18.4.4", "picomatch@4.0.7", "postcss@8.5.35", "preact@11.3.0", "vite@8.4.6", "vitest@5.1.2",
            )
        },
        "snapshots": {
            "@fontsource/barlow-semi-condensed@5.3.1": {},
            "@typescript/typescript6@6.0.2": {},
            "eslint@10.17.0": {},
            "hono@5.0.5": {},
            "marked@18.4.4": {},
            "picomatch@4.0.7": {},
            "postcss@8.5.35": {},
            "preact@11.3.0": {},
            "vite@8.4.6": {"dependencies": {"postcss": "8.5.35"}},
            "vitest@5.1.2(vite@8.4.6)": {"dependencies": {"picomatch": "4.0.7", "vite": "8.4.6"}},
        },
    }
    texts = {
        "aislop/package.json": '{"packageManager": "pnpm@12.31.0"}',
        "aislop/pnpm-workspace.yaml": "packages: [binventory, papers/web, frontend]\nallowBuilds: {esbuild: true}\n",
        "aislop/frontend/README.md": "",
        "aislop/frontend/package.json": '{"exports": {"./base.css": "./src/base.css"}}',
        "aislop/frontend/src/base.css": "",
        "aislop/frontend/src/controls.tsx": "import { h } from 'preact';",
        "aislop/frontend/src/vite.ts": "import { defineConfig } from 'vite';",
        "aislop/frontend/shots/run.ts": "",
        "aislop/binventory/README.md": "",
        "aislop/binventory/package.json": "{}",
        "aislop/binventory/vite.config.ts": "import { client } from '@aislop/frontend/vite';",
        "aislop/binventory/vite.server.config.ts": "",
        "aislop/binventory/dev/shots.ts": "import { startLocal } from './local.js';\nimport { tours } from './tours.js';",
        "aislop/binventory/dev/local.ts": "import { createApp } from '../src/server/app.js';",
        "aislop/binventory/dev/tours.ts": "",
        "aislop/binventory/dev/ship.ts": "",
        "aislop/binventory/src/client/index.html": '<script src="/main.tsx"></script>',
        "aislop/binventory/src/client/main.tsx": "import '@fontsource/barlow-semi-condensed/600.css';\nimport { codes } from '../shared/codes.js';",
        "aislop/binventory/src/server/app.ts": "import { Hono } from 'hono';\nimport { row } from '../shared/rows.js';",
        "aislop/binventory/src/shared/codes.ts": "",
        "aislop/binventory/src/shared/rows.ts": "",
        "aislop/binventory/test/codes.test.ts": "",
        "aislop/papers/Cargo.toml": "",
        "aislop/papers/crates/papers/src/main.rs": "",
        "aislop/papers/web/dev/shots.ts": "run('tsx', ['dev/demo.ts']);",
        "aislop/papers/web/dev/demo.ts": "",
        "aislop/papers/web/dev/repairs.ts": "",
        "aislop/papers/web/src/client/index.html": "",
        "aislop/papers/web/src/client/styles.css": "@import '@fontsource/barlow-semi-condensed/600.css';",
        "aislop/papers/web/src/client/text.ts": "import { marked } from 'marked';",
        ".github/workflows/binventory.yml": "",
        ".github/workflows/papers-web.yml": "",
        ".github/workflows/frontend-shots.yml": "",
        ".github/workflows/changes.yml": "",
        ".github/scripts/changes.py": "",
    }
    return texts, lock, {"importers": {".": {"packageManagerDependencies": {"pnpm": {"version": "12.31.0"}}}}}


def commit(texts, lock, tooling):
    return Files({**texts, "aislop/pnpm-lock.yaml": yaml.dump_all([tooling, lock])})


def update(lock, name, old, new):
    """What Renovate does to the lock file for a new version of a package."""
    for part in ("packages", "snapshots"):
        lock[part] = {f"{name}@{new}" if key == f"{name}@{old}" else key: value for key, value in lock[part].items()}
    if f"{name}@{new}" in lock["packages"]:
        lock["packages"][f"{name}@{new}"] = {"resolution": {"integrity": f"sha512-{name}@{new}"}}
    for part in lock["snapshots"].values():
        if part.get("dependencies", {}).get(name) == old:
            part["dependencies"][name] = new
    for project in lock["importers"].values():
        for kind in project.values():
            if name in kind and kind[name]["version"] == old:
                kind[name]["version"] = new


class Decisions(unittest.TestCase):
    def setUp(self):
        self.texts, self.lock, self.tooling = workspace()
        self.before = commit(*workspace())

    def decide(self, app):
        reasons = decide(self.before, commit(self.texts, self.lock, self.tooling), APPS[app], WORKFLOW.get(app, ""))
        return "".join(what[0] for what, why in reasons.items() if why) or "-"

    def expect(self, **wanted):
        """t: the tests run, p: pictures are made, -: neither."""
        self.assertEqual({app: self.decide(app) for app in wanted}, wanted)

    def edit(self, *paths):
        for path in paths:
            self.texts[path] = self.texts.get(path, "") + "\n// changed"

    def add_stripes(self):
        self.texts["aislop/pnpm-workspace.yaml"] = "packages: [binventory, papers/web, stripes, frontend]\nallowBuilds: {esbuild: true}\n"
        self.edit("aislop/stripes/dev/shots.ts", "aislop/stripes/src/client/index.html")
        self.lock["importers"]["stripes"] = importer(
            {"@fontsource/barlow-semi-condensed": "5.3.1", "preact": "11.3.0"}, {"@types/w3c-web-hid": "1.0.7"}
        )
        self.lock["packages"]["@types/w3c-web-hid@1.0.7"] = {"resolution": {"integrity": "sha512-hid"}}
        self.lock["snapshots"]["@types/w3c-web-hid@1.0.7"] = {}

    def test_nothing(self):
        self.expect(binventory="-", papers="-")

    def test_a_new_app(self):
        """nepeat#784 added stripes."""
        self.add_stripes()
        self.expect(binventory="-", papers="-", stripes="tp")

    def test_a_font_of_two_apps(self):
        """nepeat#600 updates Barlow Semi Condensed."""
        self.add_stripes()
        self.before = commit(self.texts, self.lock, self.tooling)
        update(self.lock, "@fontsource/barlow-semi-condensed", "5.3.1", "6.0.1")
        self.edit("aislop/binventory/package.json", "aislop/papers/web/package.json")
        self.expect(binventory="tp", papers="tp")

    def test_lock_file_maintenance(self):
        """nepeat#343 updates everything in the lock file, here one package after the other."""
        for name, old, new, wanted in (
            ("preact", "11.3.0", "11.3.1", {"binventory": "tp", "papers": "tp"}),
            ("postcss", "8.5.35", "8.5.36", {"binventory": "tp", "papers": "tp"}),
            ("eslint", "10.17.0", "10.17.1", {"binventory": "t", "papers": "t"}),
            ("hono", "5.0.5", "5.0.6", {"binventory": "t", "papers": "-"}),
            ("picomatch", "4.0.7", "4.0.8", {"binventory": "t", "papers": "-"}),
            ("marked", "18.4.4", "18.4.5", {"binventory": "-", "papers": "tp"}),
        ):
            with self.subTest(name):
                self.setUp()
                update(self.lock, name, old, new)
                self.expect(**wanted)

    def test_a_note_on_the_same_package(self):
        """nepeat#343 also adds the C library to packages that did not change."""
        self.lock["packages"]["postcss@8.5.35"]["libc"] = ["glibc"]
        self.expect(binventory="t", papers="t")

    def test_the_same_version_with_other_contents(self):
        self.lock["packages"]["marked@18.4.4"]["resolution"]["integrity"] = "sha512-other"
        self.expect(binventory="-", papers="tp")

    def test_server(self):
        self.edit("aislop/binventory/src/server/app.ts", "aislop/binventory/src/shared/rows.ts")
        self.expect(binventory="t", papers="-")

    def test_scripts_tests_and_documents(self):
        for path in ("dev/ship.ts", "test/codes.test.ts", "README.md", "package.json", "vite.server.config.ts", "src/client/README.md"):
            with self.subTest(path):
                self.setUp()
                self.edit(f"aislop/binventory/{path}")
                self.expect(binventory="t", papers="-")

    def test_pages(self):
        for path in ("src/client/main.tsx", "src/client/public/icon.svg", "src/shared/codes.ts", "dev/tours.ts", "dev/local.ts", "vite.config.ts"):
            with self.subTest(path):
                self.setUp()
                self.edit(f"aislop/binventory/{path}")
                self.expect(binventory="tp", papers="-")

    def test_a_removed_file(self):
        del self.texts["aislop/binventory/src/shared/codes.ts"]
        self.expect(binventory="tp", papers="-")

    def test_a_program_that_the_tour_starts(self):
        self.edit("aislop/papers/web/dev/demo.ts")
        self.expect(binventory="-", papers="tp")

    def test_shared_frontend(self):
        self.edit("aislop/frontend/src/base.css")
        self.expect(binventory="tp", papers="tp")

    def test_shared_picture_runner(self):
        self.edit("aislop/frontend/shots/run.ts")
        self.expect(binventory="tp", papers="tp")

    def test_document_of_the_shared_frontend(self):
        self.edit("aislop/frontend/README.md")
        self.expect(binventory="t", papers="t")

    def test_exports_of_the_shared_frontend(self):
        self.texts["aislop/frontend/package.json"] = '{"exports": {"./base.css": "./src/installed.css"}}'
        self.expect(binventory="tp", papers="tp")

    def test_a_range_in_the_shared_frontend(self):
        self.lock["importers"]["frontend"]["dependencies"]["preact"]["specifier"] = "11.3.0"
        self.expect(binventory="t", papers="t")

    def test_a_project_that_leaves_the_workspace(self):
        self.texts["aislop/pnpm-workspace.yaml"] = "packages: [papers/web, frontend]\nallowBuilds: {esbuild: true}\n"
        self.expect(binventory="t", papers="-")

    def test_rust(self):
        self.edit("aislop/papers/crates/papers/src/main.rs", "aislop/papers/Cargo.toml")
        self.expect(binventory="-", papers="-")

    def test_shared_settings(self):
        for change in ("pnpm", "pnpm in the lock file", "overrides", "catalog", "settings"):
            with self.subTest(change):
                self.setUp()
                if change == "pnpm":
                    self.texts["aislop/package.json"] = '{"packageManager": "pnpm@12.32.0"}'
                elif change == "pnpm in the lock file":
                    self.tooling["importers"]["."]["packageManagerDependencies"]["pnpm"]["version"] = "12.32.0"
                elif change == "overrides":
                    self.lock["overrides"] = {"hono": "5.0.4"}
                elif change == "catalog":
                    self.texts["aislop/pnpm-workspace.yaml"] += "catalog: {hono: 5.0.5}\n"
                else:
                    self.lock["settings"]["autoInstallPeers"] = False
                self.expect(binventory="t", papers="t")

    def test_workflows(self):
        self.edit(".github/workflows/binventory.yml")
        self.expect(binventory="tp", papers="-")
        self.edit(".github/scripts/changes.py")
        self.expect(binventory="tp", papers="tp")

    def test_an_unknown_shared_file(self):
        self.edit("aislop/.npmrc")
        self.expect(binventory="t", papers="t")

    def test_it_fails_if_it_cannot_tell(self):
        with self.assertRaises(LookupError):
            self.decide("stripes")
        del self.lock["snapshots"]["postcss@8.5.35"]
        with self.assertRaises(LookupError):
            self.decide("binventory")


if __name__ == "__main__":
    unittest.main()
