#!/usr/bin/env python3
"""Point the Blonder Tongue EQAM-420B (dev unit) at totalblonder's streams.

The unit runs in MPTS mode: each of its 16 slots is one RF carrier and takes a
whole transport stream, so program and channel numbers come from the stream.

Reads the unit's own form (Main > Status > Edit = statusedit.cgi), re-posts
every field with its current value and changes only the slots listed in PLAN.
Prints the changes first; --apply posts them and re-reads the page to verify.

Unicast input semantics (manual + this unit): a slot's "Stream" entry is
UDP://<sender ip>:<port>; the sender transmits to the GigE data port.

usage: eqam_channels.py [--apply] [--host 10.60.30.10] [--user Admin --password pass]
"""
import argparse, html.parser, http.cookiejar, re, sys, urllib.parse, urllib.request

SENDER = "10.60.2.209"
# slot: (name, port), the carriers in nix/nixos/machine/sea420-desktop/totalblonder-channels.nix
PLAN = {
    2: ("TESTCAT", 5900),  # RF 48: 900 TESTCAT, 901 TESTSAX
    3: ("TESTNYA", 5902),  # RF 49: 902 TESTNYA, 903 TSTCRAB
    4: ("CARAMEL", 5904),  # RF 50: 904 TSTCARA, 905 TSTFISH
}
# every field of the edit page in MPTS mode; a save needs all of them
FIELDS = {"session_id"} | {
    name.format(slot)
    for slot in range(1, 17)
    for name in ("streamGroupAddress{}", "streamSourceAddress{}A", "streamSourceAddress{}B",
                 "streamName{}", "proIdiomEnable{}")
}


class Form(html.parser.HTMLParser):
    """collect name -> value of inputs, selects (selected option) of a page

    `order` holds only what a browser would send back: no disabled fields and
    no unchecked boxes. Posting an unchecked box would switch it on.
    """
    def __init__(self):
        super().__init__()
        self.fields, self.order = {}, []
        self._select, self._first = None, None

    def handle_starttag(self, tag, a):
        a = dict(a)
        if tag == "input" and a.get("name") and a.get("type", "text") not in ("submit", "button"):
            if a.get("type") in ("checkbox", "radio"):
                if "checked" in a:
                    self._set(a["name"], a.get("value", "on"))
                else:
                    self.fields.setdefault(a["name"], None)
            else:
                self._set(a["name"], a.get("value", ""), send="disabled" not in a)
        elif tag == "select":
            self._select, self._first = a.get("name"), None
        elif tag == "option" and self._select:
            v = a.get("value", "")
            if self._first is None:
                self._first = v
                self._set(self._select, v)
            if "selected" in a:
                self._set(self._select, v)

    def handle_endtag(self, tag):
        if tag == "select":
            self._select = None

    def _set(self, k, v, send=True):
        if send and k not in self.order:
            self.order.append(k)
        self.fields[k] = v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--host", default="10.60.30.10")
    ap.add_argument("--user", default="Admin")
    ap.add_argument("--password", default="pass")
    o = ap.parse_args()
    base = f"http://{o.host}/cgi-bin"
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    get = lambda u: op.open(u, timeout=20).read().decode("latin-1")
    post = lambda u, d: op.open(u, urllib.parse.urlencode(d).encode(), timeout=30).read().decode("latin-1")

    page = get(f"{base}/login.cgi")
    sid = re.search(r'name="session_id" value="(\d+)"', page)
    r = post(f"{base}/login.cgi", {"txtUserName": o.user, "txtPassword": o.password,
                                   "session_id": sid.group(1) if sid else "", "btnSubmit": "Submit"})
    m = re.search(r"session_id=(\d+)", r)
    if not m:
        sys.exit("login failed")
    s = m.group(1)
    op.addheaders = [("Cookie", f"session_id={s}")]

    def read():
        """the edit page's form; exits unless it is the whole page, in MPTS mode"""
        page = get(f"{base}/statusedit.cgi?session_id={s}")
        mode = re.findall(r">\s*Mode:\s*([^<]*?)\s*<", page)
        if mode != ["MPTS"]:
            sys.exit(f"the edit page shows mode {', '.join(mode) or 'unknown'}, PLAN is for MPTS")
        f = Form()
        f.feed(page)
        odd = sorted(FIELDS ^ set(f.fields))
        if odd or not page.rstrip().endswith("</html>"):
            sys.exit(f"the edit page is incomplete or not the expected one, fields that differ: {odd}")
        f.fields["session_id"] = s
        return f

    want = {}
    for slot, (name, port) in PLAN.items():
        want[f"streamGroupAddress{slot}"] = f"UDP://{SENDER}:{port}"
        want[f"streamName{slot}"] = name

    ok = True
    try:
        f = read()
        missing = [k for k in want if k not in f.order]
        if missing:
            sys.exit(f"fields not found: {missing}")
        changes = {k: (f.fields[k], v) for k, v in want.items() if f.fields[k] != v}
        print(f"{len(f.fields)} fields, {len(changes)} to change")
        for k, (a, b) in changes.items():
            print(f"   {k}: {a!r} -> {b!r}")
        if o.apply and changes:
            data = [(k, want.get(k, f.fields[k])) for k in f.order]
            data.append(("btnSave", "Save"))
            post(f"{base}/statusedit.cgi", data)
            print("   saved, reading the page back")
            after = read()
            bad = {k: after.fields.get(k) for k, v in want.items() if after.fields.get(k) != v}
            # nothing else may have moved
            moved = {k: (f.fields[k], after.fields.get(k)) for k in f.fields
                     if k not in want and k != "session_id" and after.fields.get(k) != f.fields[k]}
            print(f"   verify: {'OK' if not bad and not moved else 'MISMATCH'}"
                  + (f" not applied {bad}" if bad else "") + (f" other fields moved {moved}" if moved else ""))
            ok = not bad and not moved
    finally:
        get(f"{base}/status.cgi?logout=1&session_id={s}")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
