"""Exercise the real listener, FFmpeg and a local Discord multipart receiver."""
import datetime as dt
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import queue
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
from urllib.request import Request, urlopen


def check_form(content_type, data):
    msg = BytesParser(policy=policy.default).parsebytes(
        f"Content-Type: {content_type}\r\n\r\n".encode() + data)
    parts = {p.get_param("name", header="content-disposition"):p for p in msg.iter_parts()}
    body = json.loads(parts["payload_json"].get_payload(decode=True))
    label = body.get("content", "")
    assert body["embeds"][0]["image"]["url"] == "attachment://emma.webp"
    webp = parts["files[0]"].get_payload(decode=True)
    assert webp[:4] == b"RIFF" and webp[8:12] == b"WEBP"
    canvas = None
    durations = []
    pos = 12
    while pos+8 <= len(webp):
        size = int.from_bytes(webp[pos+4:pos+8], "little")
        if webp[pos:pos+4] == b"VP8X":
            canvas = tuple(int.from_bytes(webp[i:i+3], "little") + 1 for i in (pos+12, pos+15))
        if webp[pos:pos+4] == b"ANMF":
            durations.append(int.from_bytes(webp[pos+20:pos+23], "little"))
        pos += 8 + size + size%2
    assert canvas == (1920, 1080), canvas
    assert sum(durations) == 7000 and 1 < len(durations) <= 168 and min(durations) >= 41, durations
    print(f"validated {canvas}, {len(durations)} frames, {sum(durations)} ms, {len(webp)} bytes")
    return label


class Discord(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == "/discord?wait=true"
        label = check_form(self.headers["Content-Type"], self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        self.end_headers()
        receipt = "test-receipt" if "TEST · Protect Alarm Manager" in label else "smoke-receipt"
        self.server.labels.put(label)
        self.wfile.write(json.dumps({"id": receipt}).encode())


def main():
    binary = sys.argv[1] if len(sys.argv) >= 2 else "target/debug/live-emma-reaction"
    live = "--live" in sys.argv[2:]
    with TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), Discord) as discord:
        discord.labels = queue.Queue()
        threading.Thread(target=discord.serve_forever, daemon=True).start()
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            listen = f"127.0.0.1:{s.getsockname()[1]}"
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=60,pad=2560:1440:1120:630",
            "-t","7","-c:v","mpeg2video","-f","mpegts",tmp+"/0.ts"],check=True)
        start = int(time.time())-20
        iso = dt.datetime.fromtimestamp(start,dt.timezone.utc).isoformat()
        Path(tmp,"live.m3u8").write_text(f"#EXTM3U\n#EXTINF:7,\n#EXT-X-PROGRAM-DATE-TIME:{iso}\n0.ts\n")
        env = dict(os.environ, EMMA_BUFFER=tmp, EMMA_LISTEN=listen, EMMA_MODE="live" if live else "refire",
            DISCORD_WEBHOOK=f"http://127.0.0.1:{discord.server_port}/discord")
        p = subprocess.Popen([binary], env=env)
        try:
            for _ in range(50):
                try:
                    urlopen(f"http://{listen}/healthz").close()
                    break
                except OSError:
                    time.sleep(.1)
            trigger = {"device":"FAKE_MAC","key":"person","eventId":"smoke"}
            payload = {"timestamp":1000*start+1000,"alarm":{"triggers":[trigger],"metadata":"x"*(256*1024)}}
            def fire():
                req = Request(f"http://{listen}/protect",data=json.dumps(payload).encode(),
                              headers={"Content-Type":"application/json"})
                with urlopen(req) as res:
                    return res.status, res.read()
            assert fire()[0] == 204
            trigger["key"] = "animal"
            if live:
                assert fire()[0] == 202
                assert discord.labels.get(timeout=60) == ""
                return
            assert fire() == (200,b"smoke-receipt")
            assert "EVENT REFIRE" in discord.labels.get(timeout=5)
            del trigger["device"]
            assert fire() == (200,b"already delivered or processing")
            trigger["eventId"] = "testEventId"
            for _ in range(2):
                assert fire() == (200,b"test-receipt")
        finally:
            p.terminate()
            p.wait()
            discord.shutdown()


if __name__ == "__main__":
    main()
