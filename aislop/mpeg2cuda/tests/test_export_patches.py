"""Exercise the patch exporter in a local disposable FFmpeg-shaped repository."""
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


EXPORT = Path(__file__).resolve().parents[1] / "scripts" / "export_patches.sh"


class PatchExportTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.tree = self.root / "ffmpeg"
        self.tree.mkdir()
        self.patches = self.root / "patches"
        self.patches.mkdir()
        (self.patches / "0001-original.patch").write_bytes(b"old patch\n")
        (self.patches / "notes").write_bytes(b"keep these bytes\x00")
        self.script = self.root / "scripts" / EXPORT.name
        self.script.parent.mkdir()
        shutil.copy2(EXPORT, self.script)
        self.env = {**os.environ, "FFMPEG_TAG": "base", "GIT_CONFIG_GLOBAL": os.devnull,
                    "GIT_CONFIG_NOSYSTEM": "1"}
        self.git("init", "-q", "-b", "mpeg2_cuda")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.commit_file("source", "base")
        self.git("tag", "base")

    def git(self, *args):
        subprocess.run(["git", "-C", self.tree, *args], check=True,
                       env=self.env, capture_output=True)

    def commit_file(self, name, contents):
        (self.tree / name).write_text(contents)
        self.git("add", name)
        self.git("commit", "-qm", contents)

    def export(self):
        return subprocess.run([self.script], env=self.env, capture_output=True, text=True)

    def files(self):
        return {p.name: p.read_bytes() for p in self.patches.iterdir()}

    def assert_preserved(self, reason):
        before = self.files()
        result = self.export()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)
        self.assertEqual(self.files(), before)

    def test_refuses_empty_range_and_empty_commit(self):
        self.assert_preserved("empty commit range")
        self.commit_file("source", "one")
        self.git("commit", "--allow-empty", "-qm", "empty step")
        self.assert_preserved("empty commit ")

    def test_refuses_merge_even_when_both_parents_apply_cleanly(self):
        self.git("checkout", "-qb", "side")
        self.commit_file("side", "independent change")
        self.git("checkout", "-q", "mpeg2_cuda")
        self.commit_file("source", "main change")
        self.git("merge", "-q", "--no-ff", "-m", "merge side", "side")
        self.assert_preserved("merge commits")

    def test_missing_scratch_checkout_preserves_patches(self):
        shutil.rmtree(self.tree)
        self.assert_preserved("ffmpeg")

    def test_refuses_partial_export_even_when_omitted_commits_cancel_out(self):
        self.commit_file("source", "first change")
        self.commit_file("source", "temporary change")
        self.commit_file("source", "first change")
        # Simulate a partial output whose final tree still matches the branch.
        tools = self.root / "bin"
        tools.mkdir()
        wrapper = tools / "git"
        git = shlex.quote(shutil.which("git"))
        wrapper.write_text(f'''#!/bin/sh
if [ "$3" = format-patch ]; then
    {git} "$@" || exit $?
    for dest in "$@"; do :; done
    rm "$dest"/0002-*.patch "$dest"/0003-*.patch
else
    exec {git} "$@"
fi
''')
        wrapper.chmod(0o755)
        self.env["PATH"] = f"{tools}:{self.env['PATH']}"
        self.assert_preserved("expected 3 patches")

    def test_replaces_only_patch_files_after_verification(self):
        self.commit_file("source", "first change")
        self.commit_file("source", "second change")
        result = self.export()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(set(self.files()), {"0001-first-change.patch", "0002-second-change.patch", "notes"})
        self.assertEqual(self.files()["notes"], b"keep these bytes\x00")


if __name__ == "__main__":
    unittest.main()
