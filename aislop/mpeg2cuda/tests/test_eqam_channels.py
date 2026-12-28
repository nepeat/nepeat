"""eqam_channels.py must not save a page it does not fully understand (offline)."""
import contextlib
import importlib.util
import io
import re
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "eqam_channels.py"
spec = importlib.util.spec_from_file_location("eqam_channels", SCRIPT)
eqam = importlib.util.module_from_spec(spec)
spec.loader.exec_module(eqam)

ROW = """<tr><td>{n}</td>
<td><input type="text" name="streamGroupAddress{n}" value="{address}"></td>
<td><input disabled type="text" name="streamSourceAddress{n}A" value=""></td>
<td><input type="text" name="streamName{n}" value="{name}"></td>
<td><input name="proIdiomEnable{n}" type="checkbox"></td></tr>
<tr><td><input disabled type="text" name="streamSourceAddress{n}B" value=""></td></tr>
"""


class FakeUnit:
    """The unit's login and edit pages. Keeps every save it receives."""

    def __init__(self, mode="MPTS", cut_before=None):
        self.mode, self.cut_before, self.saves = mode, cut_before, []
        self.slots = {n: ("", "") for n in range(1, 17)}
        self.slots[1] = ("UDP://192.0.2.1:5000", "OTHER")
        for n, (name, port) in eqam.PLAN.items():
            self.slots[n] = (f"UDP://192.0.2.9:{port}", name)

    def edit_page(self):
        rows = "".join(ROW.format(n=n, address=a, name=name) for n, (a, name) in self.slots.items())
        page = (f"<html><body><table><tr><td>Mode: {self.mode}</td></tr></table>"
                f'<form action="statusedit.cgi" method="post"><table>{rows}</table>'
                '<input name="session_id" value="" type="hidden">'
                '<input value="Save" name="btnSave" type="submit"></form></body></html>\n')
        return page[:page.index(self.cut_before)] if self.cut_before else page

    def open(self, url, data=None, timeout=None):
        body = ""
        if "/login.cgi" in url:
            body = "status.cgi?session_id=42" if data else '<input name="session_id" value="7">'
        elif "/statusedit.cgi" in url:
            if data:
                sent = dict(urllib.parse.parse_qsl(data.decode(), keep_blank_values=True))
                self.saves.append(sent)
                for n in self.slots:
                    if f"streamGroupAddress{n}" in sent:
                        self.slots[n] = (sent[f"streamGroupAddress{n}"], sent[f"streamName{n}"])
            body = self.edit_page()
        return io.BytesIO(body.encode("latin-1"))


def apply(unit):
    """Run the script with --apply against `unit`; return its exit status and output."""
    out = io.StringIO()
    with mock.patch.object(eqam.urllib.request, "build_opener", return_value=unit), \
            mock.patch("sys.argv", ["eqam_channels.py", "--apply"]), \
            contextlib.redirect_stdout(out):
        try:
            eqam.main()
        except SystemExit as e:
            return e.code, out.getvalue()


class EqamChannelsTest(unittest.TestCase):
    def test_complete_mpts_page_is_saved(self):
        unit = FakeUnit()
        status, out = apply(unit)
        self.assertEqual(status, 0)
        self.assertIn("verify: OK", out)
        self.assertEqual(len(unit.saves), 1)
        self.assertEqual(len(unit.saves[0]), 34)
        self.assertFalse([k for k in unit.saves[0] if re.match("proIdiom|streamSource", k)])
        self.assertEqual(unit.slots[1], ("UDP://192.0.2.1:5000", "OTHER"))

    def test_other_mode_is_not_saved(self):
        unit = FakeUnit(mode="SPTS")
        status, out = apply(unit)
        self.assertEqual(unit.saves, [])
        self.assertIn("SPTS", str(status))
        self.assertNotIn("verify: OK", out)

    def test_cut_off_page_is_not_saved(self):
        for cut in ('<input type="text" name="streamGroupAddress5"', '<input name="session_id"', "</form>"):
            with self.subTest(cut=cut):
                unit = FakeUnit(cut_before=cut)
                status, out = apply(unit)
                self.assertEqual(unit.saves, [])
                self.assertIn("incomplete", str(status))
                self.assertNotIn("verify: OK", out)


if __name__ == "__main__":
    unittest.main()
