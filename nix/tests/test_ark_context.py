import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import urllib.error


spec = importlib.util.spec_from_file_location(
    "ark_context", Path(__file__).resolve().parents[1] / "scripts/update_ark_context.py"
)
ark = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ark)


def chat(model_id, **metadata):
    return {"id": model_id, "api_supported": {"chat/completions": True}, **metadata}


class ArkContextTests(unittest.TestCase):
    def test_uses_advertised_windows_and_skips_non_chat_and_unknown_limits(self):
        payload = {"data": [
            chat("kimi", context_window=1048576),
            chat("nested", token_limits={"context_window": 262144}),
            chat("router"),
            {"id": "video", "api_supported": {"contents/generations": True}, "context_window": 999},
        ]}
        overrides, skipped = ark.context_overrides(payload)
        self.assertEqual(overrides, {
            "kimi": {"contextWindow": 1048576},
            "nested": {"contextWindow": 262144},
        })
        self.assertEqual(skipped, 1)

    def test_does_not_infer_total_context_by_adding_independent_limits(self):
        overrides, skipped = ark.context_overrides({"data": [
            chat("known", context_window=128000),
            chat("unknown", token_limits={"max_input_token_length": 1048576, "max_output_token_length": 1048576}),
        ]})
        self.assertNotIn("unknown", overrides)
        self.assertEqual(skipped, 1)

    def test_rejects_invalid_windows_and_conflicting_duplicate_ids(self):
        for value in [True, 0, -1, 12.5, "1048576", 2**53]:
            with self.subTest(context=value), self.assertRaises(ValueError):
                ark.context_overrides({"data": [chat("kimi", context_window=value)]})
        with self.assertRaises(ValueError):
            ark.context_overrides({"data": [
                chat("kimi", context_window=128000),
                chat("kimi", context_window=1048576),
            ]})

    def test_repeated_refresh_preserves_file_timestamp_and_mode(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "contexts.json"
            overrides = {"kimi": {"contextWindow": 1048576}}
            self.assertTrue(ark.write_overrides(output, overrides))
            output.chmod(0o640)
            before = output.stat()
            self.assertFalse(ark.write_overrides(output, overrides))
            self.assertEqual(output.stat().st_mtime_ns, before.st_mtime_ns)
            ark.write_overrides(output, {"kimi": {"contextWindow": 2097152}})
            self.assertEqual(output.stat().st_mode & 0o777, 0o640)
            self.assertEqual(json.loads(output.read_text())["kimi"]["contextWindow"], 2097152)

    def test_invalid_response_preserves_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "contexts.json"
            output.write_text('{"previous": {"contextWindow": 1048576}}\n')
            original = output.read_bytes()
            for payload in [{}, {"data": []}, {"data": [chat("bad", context_window=False)]}]:
                with mock.patch.object(ark, "resolve_key", return_value="test-secret"), \
                        mock.patch.object(ark, "fetch_models", return_value=payload), \
                        contextlib.redirect_stderr(io.StringIO()) as errors:
                    self.assertEqual(ark.main(["--output", str(output)]), 1)
                self.assertEqual(output.read_bytes(), original)
                self.assertNotIn("test-secret", errors.getvalue())

    def test_http_error_body_cannot_leak_key(self):
        error = urllib.error.HTTPError(ark.BASE_URL, 401, "Unauthorized", {}, io.BytesIO(b"test-secret"))
        with mock.patch.object(ark, "resolve_key", return_value="test-secret"), \
                mock.patch.object(ark, "fetch_models", side_effect=error), \
                contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(ark.main([]), 1)
        self.assertIn("HTTP 401", errors.getvalue())
        self.assertNotIn("test-secret", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
