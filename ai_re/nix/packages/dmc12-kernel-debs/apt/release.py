#!/usr/bin/env python3
"""Stage, sign and publish the five-package DMC-12 archive."""
import argparse
import datetime
import email.utils
import gzip
import hashlib
import json
import lzma
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from email.parser import BytesParser
from pathlib import Path
from urllib.parse import quote

HOST = "https://apt.owo.me/"
PIN = "D07FF380DA63A64F3D2A7DDDE65DAC3AC0958F9C"
SOURCE_HASH = "7f2c0b0b97ed13cabf80cfa37979602033222be9b9b357caa2a9ddce1ba63d4e"
TRIAL_HASH = "1c2fcd1bd88f260d6f8ba8b17a51bb439c1b70e7f0f40939a691e5e95ea68b30"
DIST = "dists/trixie/"
INDEX = "main/binary-arm64/"
RELEASE = DIST + "Release"
SIGNED = DIST + "InRelease"
INDEXES = [INDEX + "Packages" + ext for ext in ("", ".gz", ".xz")]
HASHES = {"SHA256": hashlib.sha256, "SHA512": hashlib.sha512}


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fetch(name):
    with urllib.request.urlopen(HOST + quote(name, safe="/+"), timeout=90) as response:
        return response.read()


def write(root, name, data):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as out:
        out.write(data)


def source(root):
    data = fetch("owo.sources")
    require(sha(data) == SOURCE_HASH, "unexpected archive source or key")
    write(root, "owo.sources", data)


def verify_signatures(root):
    data = (root / "owo.sources").read_bytes()
    require(sha(data) == SOURCE_HASH, "wrong archive source")
    armor = data.split(b"Signed-By:\n")[1]
    key = b"\n".join(b"" if line.strip() == b"." else line.strip() for line in armor.splitlines()) + b"\n"
    with tempfile.TemporaryDirectory() as tmp:
        ring = Path(tmp) / "archive.gpg"
        ring.write_bytes(subprocess.check_output(["gpg", "--dearmor"], input=key))
        for files in ([SIGNED], [RELEASE + ".gpg", RELEASE]):
            cmd = ["gpgv", "--keyring", ring, "--status-fd", "1"]
            if files == [SIGNED]:
                cmd.extend(["--output", Path(tmp) / "verified"])
            status = subprocess.check_output(cmd + [root / name for name in files])
            require(f"[GNUPG:] VALIDSIG {PIN} ".encode() in status, "wrong signing key")
        require((Path(tmp) / "verified").read_bytes() == (root / RELEASE).read_bytes(),
                "InRelease and Release disagree")


def packages(files):
    records = {}
    payloads = {}
    for path in files:
        raw = subprocess.check_output(["dpkg-deb", "-f", path]).rstrip()
        fields = BytesParser().parsebytes(raw)
        name, version = fields["Package"], fields["Version"]
        require(name not in records and fields["Architecture"] == "arm64", "duplicate or wrong architecture")
        require(not any(k in fields for k in ("Filename", "Size", *HASHES)), "unexpected index field")
        require(re.fullmatch(r"[a-z0-9.-]+", name) and re.fullmatch(r"[0-9][a-z0-9.+~-]*", version),
                "invalid package name or version")
        data = path.read_bytes()
        dest = f"pool/main/{name[0]}/{name}/{name}_{version}_arm64.deb"
        payloads[dest] = data
        entry = raw + f"\nFilename: {dest}\nSize: {len(data)}\n".encode()
        for label, digest in HASHES.items():
            entry += f"{label}: {digest(data).hexdigest()}\n".encode()
        records[name] = (fields, entry + b"\n")
        if name == "dmc12-trial-boot":
            require(sha(data) == TRIAL_HASH, "unexpected trial helper")
    require("linux-image-dmc12" in records, "missing image metapackage")
    version = records["linux-image-dmc12"][0]["Version"]
    release = version.rsplit("-", 1)[0]
    require(re.fullmatch(r"7\.3\.\d+-dmc12\.\d+", release), "unexpected kernel series or suffix")
    image, headers = f"linux-image-{release}", f"linux-headers-{release}"
    require(set(records) == {image, headers, "linux-image-dmc12", "linux-headers-dmc12",
                             "dmc12-trial-boot"}, "wrong package set")
    for name, (fields, _) in records.items():
        if name.startswith("linux-"):
            require(fields["Version"] == version, "inconsistent kernel version")
    for name, dep in [(headers, image), ("linux-image-dmc12", image),
                      ("linux-headers-dmc12", headers), ("linux-headers-dmc12", "linux-image-dmc12")]:
        require(f"{dep} (= {version})" in records[name][0]["Depends"].split(", "), "wrong dependency")
    return payloads, b"".join(records[n][1] for n in sorted(records)), version


def metadata(date, indexes):
    text = f"""Origin: apt.owo.me
Label: owo.me DMC-12
Suite: trixie
Codename: trixie
Date: {date}
Architectures: arm64
Components: main
Description: DMC-12 kernels for Debian 13
Acquire-By-Hash: yes
"""
    payloads = {}
    for label, digest in HASHES.items():
        text += label + ":\n"
        for name, data in indexes.items():
            value = digest(data).hexdigest()
            text += f" {value} {len(data)} {name}\n"
            payloads[f"{DIST}{INDEX}by-hash/{label}/{value}"] = data
    return payloads, text.encode()


def stage(root, kernel, trial):
    payloads, index, version = packages([*kernel.glob("*.deb"), *(kernel / "tracking").glob("*.deb"), trial])
    indexes = dict(zip(INDEXES, [index, gzip.compress(index, mtime=0), lzma.compress(index)]))
    date = email.utils.format_datetime(datetime.datetime.now(datetime.timezone.utc), usegmt=True)
    hashed, release = metadata(date, indexes)
    for name, data in (payloads | hashed).items():
        write(root, name, data)
    for name, data in indexes.items():
        write(root, DIST + name, data)
    write(root, RELEASE, release)
    print("Unsigned stage:", version, sha(release))


def validate(root, snapshot=False):
    indexes = {name: (root / (DIST + name)).read_bytes() for name in INDEXES}
    index, gz, xz = indexes.values()
    require(gzip.decompress(gz) == lzma.decompress(xz) == index, "compressed indexes disagree")
    release = (root / RELEASE).read_bytes()
    date = BytesParser().parsebytes(release)["Date"]
    hashed, expected = metadata(date, indexes)
    require(expected == release, "Release checksum mismatch")
    names = re.findall(r"^Filename: (.+)$", index.decode(), re.MULTILINE)
    require(len(names) == 5, "expected five packages")
    for name in names:
        require(re.fullmatch(r"pool/main/[dl]/[a-z0-9.-]+/[a-z0-9.+_~-]+\.deb", name)
                and ".." not in name, "invalid package path")
    for name in [*names, *hashed]:
        if snapshot:
            write(root, name, fetch(name))
    payloads, generated, version = packages([root / name for name in names])
    require(index == generated, "Packages checksum or control mismatch")
    for name, data in hashed.items():
        require((root / name).read_bytes() == data, "by-hash mismatch")
    return payloads | hashed, {DIST + name: data for name, data in indexes.items()}, version


def secret(path, field):
    return subprocess.check_output(
        ["bao", "kv", "get", "-mount=secret", "-field=" + field, path]
    ).decode().strip()


def sign(root):
    record = json.loads(subprocess.check_output(
        ["bao", "kv", "get", "-mount=secret", "-format=json", "infra/apt/apt.owo.me"]
    ))["data"]["data"]
    require(record["fingerprint"] == PIN, "unexpected signing key")
    with tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
        env = dict(os.environ, GNUPGHOME=tmp)
        cmd = ["gpg", "--no-options", "--batch", "--no-tty"]
        try:
            subprocess.run(cmd + ["--import"], input=record["private_key"].encode(), env=env, check=True)
            for name, flags in [(SIGNED, ["--clearsign"]), (RELEASE + ".gpg", ["--armor", "--detach-sign"])]:
                subprocess.run(cmd + ["--local-user", PIN + "!", "--digest-algo", "SHA256",
                                      "--pinentry-mode", "loopback", "--passphrase-fd", "0",
                                      "--output", root / name, *flags, root / RELEASE],
                               env=env, input=(record["passphrase"] + "\n").encode(), check=True)
        finally:
            subprocess.run(["gpgconf", "--kill", "gpg-agent"], env=env, check=True)
    verify_signatures(root)


def verify_public(name, data):
    for pause in (0, 1, 2, 4):
        time.sleep(pause)
        try:
            if fetch(name) == data:
                return
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise
    raise SystemExit("public object differs: " + name)


def publish(root, previous, rollback):
    verify_signatures(previous)
    verify_signatures(root)
    _, _, prior = validate(previous)
    immutable, indexes, version = validate(root)
    subprocess.run(["dpkg", "--compare-versions", version, "lt" if rollback else "gt", prior], check=True)
    require(version.rsplit("-", 1)[0] != prior.rsplit("-", 1)[0], "would overwrite the fallback")
    account = secret("infra/cloudflare-r2", "account_id")
    auth = {"Authorization": "Bearer " + secret("infra/cloudflare-api", "api_token")}
    base = f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/apt-owo-me/objects/"

    def read(name):
        request = urllib.request.Request(base + quote(name), headers=auth)
        with urllib.request.urlopen(request, timeout=90) as response:
            return response.read()

    def guard():
        current = read(SIGNED)
        require(current == (previous / SIGNED).read_bytes() or
                (rollback and current == (root / SIGNED).read_bytes()), "unexpected live release")

    def upload(name, data, fixed=False):
        if fixed:
            try:
                require(read(name) == data, "refusing to replace " + name)
                verify_public(name, data)
                return
            except urllib.error.HTTPError as exc:
                if exc.code != 404:
                    raise
        cache = "public, max-age=31536000, immutable" if fixed else "no-cache, max-age=0, must-revalidate"
        headers = auth | {"Content-Type": "application/octet-stream", "Cache-Control": cache}
        request = urllib.request.Request(base + quote(name), headers=headers, data=data, method="PUT")
        with urllib.request.urlopen(request, timeout=120) as response:
            require(response.status in (200, 201, 204), "upload failed: " + name)
        verify_public(name, data)
        print("Verified", name, flush=True)

    guard()
    for name, data in immutable.items():
        upload(name, data, fixed=True)
    guard()
    for name, data in indexes.items():
        upload(name, data)
    for name in (RELEASE, RELEASE + ".gpg", SIGNED):
        if name == SIGNED:
            guard()
        upload(name, (root / name).read_bytes())


def main():
    os.umask(0o077)
    require(os.geteuid() != 0, "run as an unprivileged user")
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action in ("snapshot", "stage", "sign", "verify", "publish", "rollback"):
        sub = commands.add_parser(action)
        sub.add_argument("root", type=Path)
        if action == "stage":
            sub.add_argument("kernel", type=Path)
            sub.add_argument("trial", type=Path)
        if action in ("publish", "rollback"):
            sub.add_argument("--from", dest="previous", required=True, type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    if args.action in ("stage", "snapshot"):
        root.mkdir(parents=True)
        source(root)
    if args.action == "stage":
        stage(root, args.kernel, args.trial)
        validate(root)
    elif args.action == "sign":
        validate(root)
        sign(root)
    elif args.action in ("publish", "rollback"):
        publish(root, args.previous.resolve(), args.action == "rollback")
    else:
        snapshot = args.action == "snapshot"
        if snapshot:
            for name in [SIGNED, RELEASE, RELEASE + ".gpg", *(DIST + n for n in INDEXES)]:
                write(root, name, fetch(name))
        verify_signatures(root)
        _, _, version = validate(root, snapshot)
        print("Verified", version, "InRelease SHA256", sha((root / SIGNED).read_bytes()))


if __name__ == "__main__":
    main()
