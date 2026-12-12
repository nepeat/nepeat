import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image

from emmanet import curate


class CropCacheTests(unittest.TestCase):
    def test_failed_crop_is_retryable_and_old_score_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp)
            image = cache / "example.png"
            items = [(str(image), [1, 1, 5, 5])]
            (cache / "id_v2b_test.json").write_text('{"old": 1.0}')
            identity = Mock()
            identity.load_identity.return_value = (None, {"cfg": {"img_size": 4}})
            identity.score_pils.return_value = [0.125]
            with patch.object(curate, "CACHE", cache), patch.dict(sys.modules, {"emmanet.identity": identity}):
                with self.assertRaisesRegex(ValueError, "example.png"):
                    curate.id_scores(items, "test")
                identity.score_pils.assert_not_called()
                self.assertFalse((cache / "id_v2b_test_v2.json").exists())
                ds = curate._CropDS(items, lambda im: im)
                with self.assertRaisesRegex(ValueError, "example.png"):
                    ds[0]
                Image.new("RGB", (8, 8), "red").save(image)
                self.assertEqual(ds[0][0].getpixel((0, 0)), (255, 0, 0))
                self.assertEqual(curate.id_scores(items, "test").tolist(), [0.125])
                self.assertEqual(curate.id_scores(items, "test").tolist(), [0.125])
                identity.score_pils.assert_called_once()
