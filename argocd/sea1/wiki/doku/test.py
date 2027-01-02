"""Exercise a disposable local PHP image, with synthetic mTLS and no cluster access."""

import base64
import http.client
import json
import os
import pathlib
import socket
import ssl
import subprocess
import tempfile
import time


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def request(status, data=None, path="/agent", user="agent-capy", context=None):
    ctx = context or client
    conn = http.client.HTTPSConnection("dokuwiki", port, context=ctx, timeout=10)
    conn.sock = ctx.wrap_socket(socket.create_connection(("127.0.0.1", port), 10), server_hostname="dokuwiki")
    headers = {"X-Wiki-User": user, "Content-Type": "application/json"}
    conn.request("GET" if data is None else "POST", path, None if data is None else json.dumps(data), headers)
    response = conn.getresponse()
    body = response.read()
    conn.close()
    assert response.status == status, (data, path, response.status, body[:150])
    if status == 200 and path == "/agent":
        return json.loads(body)
    return body


def exercise():
    request(400, path="/", user="erin", context=anonymous)
    request(403, path="/", user="")
    request(403, {"op": "list"}, user="erin")
    for path in ["/", "/doku.php?do=edit", "/doku.php?do=revert", "/doku.php?do=move",
                 "/lib/exe/mediamanager.php", "/lib/exe/ajax.php", "/lib/exe/fetch.php"]:
        request(403, {}, path=path)
    for path in ["/lib/exe/jsonrpc.php", "/lib/exe/xmlrpc.php", "/install.php", "/agent.php", "/conf/local.php"]:
        request(404, {}, path=path)
    for op in ["revert", "move", "upload", "media", "rename", "rpc"]:
        request(403, {"op": op, "id": "human"})
    assert "human" in request(200, {"op": "list"})["pages"]
    old = request(200, {"op": "read", "id": "human"})
    assert not old["ai"]
    prefix = "{{tag>ai}}\n====== Sample ======\n"
    request(403, {"op": "edit", "id": "human", "text": prefix, "version": old["version"]})
    request(409, {"op": "create", "id": "human", "text": prefix})
    request(403, {"op": "delete", "id": "human", "version": old["version"]})
    assert old == request(200, {"op": "read", "id": "human"})
    page = {"id": "test:page"}
    for text in ["", "No tag", "example\n" + prefix, "{{tag>aim}}\n", "<code>\n" + prefix + "</code>"]:
        request(403, {**page, "op": "create", "text": text})
    new = request(200, {**page, "op": "create", "text": prefix})
    assert request(200, {**page, "op": "read"})["ai"]
    page_html = request(200, path="/doku.php?id=test:page", user="erin")
    assert b'<span class="page-tag">#ai</span>' in page_html and b"plugins.local.php failed" not in page_html
    assert b"do=logout" in page_html and b"do=register" not in page_html
    recent = "/doku.php?id=start&do=recent&show_changes=both"
    link = recent.replace("&", "&amp;").encode()
    assert link in page_html and b"home-recent" not in page_html
    assert request(200, path="/", user="erin").count(link) == 2
    assets = "/lib/tpl/aislop/dist/"
    for name in ["wiki.css", "wiki.js"]:
        assert (assets + name).encode() in page_html
        assert request(200, path=assets + name, user="erin")
        request(403, path=assets + name)
    assert b'class="explorer"' in page_html and b'data-wiki-id="test:page"' in page_html
    for action in ["edit", "revisions", "index", "media", "search&q=sample"]:
        screen = request(200, path="/doku.php?id=human&do=" + action, user="erin")
        assert link in screen and (assets + "wiki.css").encode() in screen
        assert screen.count(b'id="index__tree"') == 1
    assert b'<link rel="icon" href="/lib/tpl/aislop/images/favicon.svg"' in page_html
    for icon in ["/lib/tpl/aislop/images/favicon.svg", "/lib/tpl/aislop/images/favicon.ico", "/lib/tpl/aislop/images/apple-touch-icon.png"]:
        assert request(200, path=icon, user="erin")
    request(200, {"op": "create", "id": "other:notes", "text": prefix}, user="agent-codex")
    docker("exec", container, "php84", "-r", """
        $_SERVER['REMOTE_USER'] = 'erin';
        define('DOKU_INC', '/wiki/');
        require 'inc/init.php';
        $id = 'media:sample.png';
        io_saveFile(mediaFN($id), file_get_contents('lib/tpl/dokuwiki/images/apple-touch-icon.png'));
        addMediaLogEntry(time(), $id, DOKU_CHANGE_TYPE_CREATE, 'Sample media');
    """)
    feed = request(200, path=recent, user="erin")
    assert b"agent-capy" in feed and b"agent-codex" in feed
    assert b"media:sample.png" in feed and b"<bdi>erin</bdi>" in feed.split(b'dw__recent')[1]
    assert b'selected="selected" value="both"' in feed
    request(403, {**new, "op": "edit", "text": "No tag"})
    edited = request(200, {**new, "op": "edit", "text": prefix + "Second draft"}, user="agent-codex")
    request(409, {**new, "op": "delete"})
    request(200, {**edited, "op": "delete"})
    request(404, {**page, "op": "read"})
    request(409, {**page, "op": "create", "text": prefix})
    changes = docker("exec", container, "cat", "/data/meta/test/page.changes")
    assert "agent-capy" in changes and "agent-codex" in changes


def layout(port, root):
    sample = pathlib.Path(__file__).parent / "rich/demo.txt"
    straddle = (
        "{{tag>ai}}\n====== Long page ======\n\nIntro paragraph.\n\n===== Before =====\n\nShort text.\n\n"
        "===== Beside the contents =====\n\n"
        + "This section is long enough to fill more than the contents box so its heading starts beside it.\n\n" * 6
        + "^ Bed ^ Morning light ^ New leaves ^\n| Fern | Shade | 8 |\n| Basil | Full sun | 15 |\n"
    )
    docker("exec", container, "sh", "-c", "mkdir -p /data/pages/layout")
    second = "{{tag>ai}}\n====== Second sample ======\n\nA second page with the sample word so search returns two hits.\n"
    for name, data in [("layout/sample.txt", sample.read_bytes()), ("layout/straddle.txt", straddle.encode()), ("layout/second.txt", second.encode())]:
        subprocess.run(["docker", "exec", "-i", container, "sh", "-c", f"base64 -d > /data/pages/{name}"],
                       input=base64.b64encode(data), check=True)
    graphs = pathlib.Path(__file__).parent / "rich/test/fixtures"
    docker("exec", container, "sh", "-c", "mkdir -p /data/pages/layout")
    for name in ["graph", "graphbig", "graphbad", "graphmany", "graphhostile", "network", "markup"]:
        subprocess.run(["docker", "exec", "-i", container, "sh", "-c", f"base64 -d > /data/pages/layout/{name}.txt"],
                       input=base64.b64encode((graphs / f"{name}.txt").read_bytes()), check=True)
    docker("exec", container, "php84", "/wiki/bin/indexer.php")
    theme = pathlib.Path(__file__).parent / "theme"
    if not (theme / "node_modules/playwright-core").exists():
        subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=theme, check=True)
    env = {**os.environ, "WIKI_URL": f"https://127.0.0.1:{port}", "WIKI_CERT": str(root / "gate/tls.crt"), "WIKI_KEY": str(root / "gate/tls.key")}
    subprocess.run(["npm", "test"], cwd=theme, env=env, check=True)


with tempfile.TemporaryDirectory() as tmp:
    root = pathlib.Path(tmp)
    subprocess.run(["bash", os.environ["TLS_SCRIPT"], "--local", tmp], check=True)
    anonymous = ssl.create_default_context(cafile=str(root / "gate/ca.crt"))
    client = ssl.create_default_context(cafile=str(root / "gate/ca.crt"))
    client.load_cert_chain(root / "gate/tls.crt", root / "gate/tls.key")
    container = docker("run", "-d", "--read-only", "--cap-drop", "ALL", "--user", f"{os.getuid()}:{os.getgid()}",
                       "--tmpfs", "/tmp", "--tmpfs", f"/data:uid={os.getuid()}", "-v", f"{tmp}/php:/tls:ro",
                       "-p", "127.0.0.1::8443", "dokuwiki:local")
    try:
        port = int(docker("port", container, "8443").split(":")[-1])
        for _ in range(50):
            if docker("exec", container, "sh", "-c", "test -S /tmp/wiki.sock && echo ready || true"):
                break
            time.sleep(0.2)
        docker("exec", container, "sh", "-c", "echo 'Example only {{tag>ai}}' > /data/pages/human.txt")
        exercise()
        print("PASS mTLS, role separation, page rules, conflict, history, denied paths and site-wide changes")
        layout(port, root)
        print("PASS layout edges in Chromium")
    finally:
        docker("rm", "-f", container)
