import unittest

from pr_tests import ALL, LIBRARIES, ROOT, WORKSPACE, affected, commands


def select(*paths):
    return set().union(*(affected("aislop/papers/" + path) for path in paths))


class Selection(unittest.TestCase):
    def test_application_and_contract(self):
        for path in ("crates/papers/src/api/files.rs", "crates/papers/migrations/0021.sql", "web/src/shared/types.ts"):
            self.assertEqual(select(path), {"papers"})
        self.assertEqual(list(commands({"papers"})), ["cargo test --locked -p papers --bin papers --test door --test photo"])

    def test_library_and_its_consumer(self):
        for name in LIBRARIES:
            selected = select(f"crates/{name}/src/lib.rs")
            self.assertEqual(selected, {name, "papers"})
            tests, docs = commands(selected)
            self.assertIn(f"-p {name}", tests)
            self.assertIn("--lib", tests)
            self.assertIn("--doc", docs)
            for target in (ROOT / "crates" / name / "tests").glob("*.rs"):
                self.assertIn(f"--test {target.stem}", tests)

    def test_reader_and_shared_fixtures(self):
        for path in ("crates/page-reader/src/lib.rs", "crates/page-reader/tests/read.rs", "crates/papers/tests/reader.rs"):
            self.assertEqual(select(path), WORKSPACE)
        self.assertEqual(select("crates/papers/tests/papers/vet-bill.jpg"), ALL)
        self.assertEqual(list(commands(WORKSPACE)), ["sh dev/fetch.sh models", "cargo test --workspace --locked"])

    def test_parts(self):
        for path in ("Dockerfile", "Dockerfile.dockerignore", "compose.yaml", "dev/check-image.sh"):
            self.assertEqual(select(path), {"parts"})
        self.assertEqual(select("crates/papers/tests/parts.rs"), {"papers", "parts"})
        self.assertEqual(select("web/src/client/public/auth/look/icon.svg"), {"papers", "parts"})
        self.assertEqual(select("crates/page-reader/src/long.rs", "compose.yaml"), ALL)
        for file in ("main.rs", "reader.rs", "api/mod.rs", "records/mod.rs", "tagger/mod.rs"):
            self.assertIn("parts", select(f"crates/papers/src/{file}"))

    def test_unknown_inputs_and_build_changes_do_not_narrow_coverage(self):
        for path in ("Cargo.lock", "crates/sign-in/Cargo.toml", "dev/fetch.sh", "crates/new/src/lib.rs", "dev/pr_tests.py"):
            self.assertEqual(select(path), ALL)
        self.assertEqual(affected(".github/workflows/papers.yml"), ALL)

    def test_unrelated_files(self):
        self.assertEqual(select("README.md", "web/src/app.ts"), set())
        self.assertEqual(affected("aislop/binventory/Cargo.lock"), set())
