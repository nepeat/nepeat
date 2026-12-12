import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from xml.etree import ElementTree

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


class PlaylistTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.probe = self.root / "ffprobe"
        self.probe.write_text('#!/bin/sh\nprintf "%s\\n" "$DURATION"\n')
        self.probe.chmod(0o755)
        self.compiler = self.root / "tstabcomp"
        self.compiler.write_text('#!/bin/sh\nprintf table > "$2"\n')
        self.compiler.chmod(0o755)
        self.env = {**os.environ, "EPG_901": "Lineup show|default description",
                    "DURATION": "3600.5", "PLAYLIST_901": "clip.ts"}
        self.clip = self.root / "clip.ts"
        self.clip.write_bytes(b"media fixture")
        (self.root / "clip.ts.epg").write_text("Playlist show|playlist description")
        (self.root / "cvct.bin").write_bytes(b"fixture")

    def plan(self):
        return subprocess.run([sys.executable, "-I", SCRIPTS / "playlist_plan.py", "901",
                               self.root, self.probe, "--prefix", self.root / "plan"],
                              env=self.env, capture_output=True)

    def titles(self, *playlist):
        command = [sys.executable, "-I", SCRIPTS / "psip_tables.py", "--dir", self.root,
                   "--media", self.root, "--local", "901", "--progs", "901",
                   "--tstabcomp", self.compiler, "--ffprobe", self.probe, *playlist]
        # The guide must continue using playout's resolved inputs even if the
        # environment/ffprobe subsequently supplies different media or durations.
        env = {**self.env, "DURATION": "0", "PLAYLIST_901": "gone.ts"}
        process = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            for _ in range(1200):
                if (self.root / "stt.xml").exists() or process.poll() is not None:
                    break
                time.sleep(0.025)
            self.assertTrue((self.root / "eit0.xml").exists())
            return [node.attrib for node in ElementTree.parse(self.root / "eit0.xml").iter()]
        finally:
            process.terminate()
            _, err = process.communicate(timeout=3)
            if err:
                sys.stderr.write(err.decode())

    def test_guide_uses_the_playout_manifest(self):
        self.assertEqual(self.plan().returncode, 0)
        manifest = self.root / "plan.json"
        self.assertEqual(json.loads(manifest.read_text())["entries"], [[str(self.clip), 3600.5]])
        self.assertIn("duration 3600.5", (self.root / "plan.ffconcat").read_text())
        self.assertIn("Playlist show", str(self.titles("--playlist", manifest)))

    def test_missing_playlist_falls_back_to_lineup_guide(self):
        self.clip.unlink()
        self.assertEqual(self.plan().returncode, 1)
        self.assertIn("Lineup show", str(self.titles()))

    def test_invalid_duration_cannot_schedule_a_clip(self):
        for raw in ["0", "-1", "1e-25", "NaN", "inf", "garbage"]:
            with self.subTest(raw=raw):
                self.env["DURATION"] = raw
                self.assertEqual(self.plan().returncode, 2)
                self.assertFalse((self.root / "plan.json").exists())


if __name__ == "__main__":
    unittest.main()
