"""Slow build and artifact checks, gated behind `just slow-test`.

These build whole systems or inspect built kernel packages; they are kept out
of `just test` so the regular tiers stay quick and so each slow step can be
selected on its own, e.g.:

    just slow-test -k dmc12          # build + inspect dmc12-kernel-debs
    just slow-test -k headers        # one artifact group
    just slow-test -k host           # build every nix/ NixOS host
    just slow-test -k cs8210         # one host

The DMC-12 kernel packages are built from the root git flake (the DMC-12
system needs rust/consoled from the monorepo; path:./nix cannot evaluate it).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest

import nixtargets as nt

pytestmark = pytest.mark.slow

DEB_TARGET_ID = "git:packages.x86_64-linux.dmc12-kernel-debs"
NIX_HOSTS = [
    "sea420-desktop", "chickennugget", "cs8210", "tn48m",
    "bf2", "bf2-ram", "bf2-ram-gateway", "bf2-ram-doca",
]

_TOOL_CACHE: dict[str, str] = {}


def _run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, check=True, **kw)


def _tool(name: str, attr: str) -> str:
    """A tool from PATH, or built from the flake's nixpkgs when outside the devshell."""
    if name in _TOOL_CACHE:
        return _TOOL_CACHE[name]
    found = shutil.which(name)
    if not found:
        r = nt.run(nt.nix("build", "--no-link", "--print-out-paths", "--impure", "--expr",
                          f"{nt.PRELUDE} ({attr})"), nt.EVAL_TIMEOUT)
        assert r.returncode == 0, f"could not build {attr} for {name}:\n{nt.tail(r.stderr)}"
        for line in r.stdout.split():
            for sub in ("bin", "sbin"):
                candidate = Path(line) / sub / name
                if candidate.is_file():
                    found = str(candidate)
                    break
            if found:
                break
    assert found, f"{name} is not on PATH and not found in {attr}"
    _TOOL_CACHE[name] = found
    return found


def _deb_fields(deb: Path, *fields: str) -> dict[str, str]:
    r = _run([_tool("dpkg-deb", "p.dpkg"), "-f", str(deb), *fields])
    out: dict[str, str] = {}
    for line in r.stdout.splitlines():
        key, sep, value = line.partition(": ")
        if sep:
            out[key] = value
    return out


def _logical_kib(root: Path) -> int:
    total = 0
    for path in root.rglob("*"):
        if path.is_file() and not path.is_symlink():
            total += (path.stat().st_size + 1023) // 1024
    return total


def _elf_header(path: Path) -> tuple[int, int, list[int]]:
    """(e_type, e_machine, program-header types) of an ELF64 file."""
    data = path.read_bytes()
    assert data[:4] == b"\x7fELF", f"{path}: not an ELF"
    assert data[4] == 2, f"{path}: not ELF64"
    endian = "<" if data[5] == 1 else ">"
    e_type, e_machine = struct.unpack_from(endian + "HH", data, 16)
    e_phoff = struct.unpack_from(endian + "Q", data, 32)[0]
    e_phentsize, e_phnum = struct.unpack_from(endian + "HH", data, 54)
    ptypes = [
        struct.unpack_from(endian + "I", data, e_phoff + i * e_phentsize)[0]
        for i in range(e_phnum)
    ]
    return e_type, e_machine, ptypes


def _find_module(root: Path, ver: str, name: str) -> Path:
    mods = root / "lib/modules" / ver
    hits = [p for p in mods.rglob(f"{name}.ko*") if not p.name.endswith(".cer")]
    assert len(hits) == 1, f"expected one {name}.ko under {mods}, found {hits}"
    return hits[0]


@pytest.fixture(scope="session")
def dmc12_debs(tmp_path_factory):
    dpkg_deb = _tool("dpkg-deb", "p.dpkg")
    _tool("modinfo", "p.kmod")

    target = next((t for t in nt.targets() if t.id == DEB_TARGET_ID), None)
    assert target is not None, (
        f"{DEB_TARGET_ID} was not discovered; the root git flake only sees tracked files "
        "(git add -N the new files)")
    # The userspace headers are a separate output to keep them out of the APT feed.
    target = replace(target, ref=target.ref + "^out,uapi")
    r = nt.run(target.build_cmd(), nt.BUILD_TIMEOUT)
    if r.returncode != 0:
        pytest.fail(
            f"build of {DEB_TARGET_ID} failed (exit {r.returncode})\n"
            + (nt.failed_derivations(r.stderr) + "\n" if nt.failed_derivations(r.stderr) else "")
            + nt.tail(r.stderr),
            pytrace=False,
        )
    outs = [Path(path) for path in r.stdout.split()]
    assert len(outs) == 2, r.stdout
    out, uapi = sorted(outs, key=lambda path: not (path / "tracking").is_dir())
    assert not list(out.rglob("linux-libc-dev_*.deb"))
    assert len(list(uapi.glob("linux-libc-dev_*.deb"))) == 1

    work = tmp_path_factory.mktemp("dmc12-debs")
    packages: dict[str, dict] = {}
    for deb in sorted([*out.glob("*.deb"), *uapi.glob("*.deb")]):
        fields = _deb_fields(
            deb, "Package", "Version", "Architecture", "Installed-Size",
            "Depends", "Provides", "Multi-Arch", "Recommends", "Suggests",
        )
        name = fields.get("Package", "")
        if name.startswith("linux-image-"):
            kind = "image"
        elif name.startswith("linux-headers-"):
            kind = "headers"
        elif name == "linux-libc-dev":
            kind = "libc"
        else:
            pytest.fail(f"unexpected package {name!r} in {deb}", pytrace=False)
        assert kind not in packages, deb
        root = work / f"{kind}-root"
        control = work / f"{kind}-control"
        _run([dpkg_deb, "-x", str(deb), str(root)])
        _run([dpkg_deb, "-e", str(deb), str(control)])
        packages[kind] = {"deb": deb, "fields": fields, "root": root, "control": control}
    assert set(packages) == {"image", "headers", "libc"}, sorted(packages)
    return {"out": out, "packages": packages}


@pytest.fixture(scope="session")
def dmc12_ver(dmc12_debs):
    pkg = dmc12_debs["packages"]["image"]["fields"]["Package"]
    assert pkg.startswith("linux-image-")
    return pkg.removeprefix("linux-image-")


def test_dmc12_kernel_debs_package_set(dmc12_debs, dmc12_ver):
    """Three arm64 debs, consistent names/versions and the expected control fields."""
    pkgs = dmc12_debs["packages"]
    image, headers, libc = pkgs["image"], pkgs["headers"], pkgs["libc"]
    assert image["fields"]["Package"] == f"linux-image-{dmc12_ver}"
    assert headers["fields"]["Package"] == f"linux-headers-{dmc12_ver}"
    assert libc["fields"]["Package"] == "linux-libc-dev"

    versions = {p["fields"]["Version"] for p in (image, headers, libc)}
    assert len(versions) == 1, versions
    version = versions.pop()
    assert version.startswith(dmc12_ver + "-"), version
    for p in (image, headers, libc):
        assert p["fields"]["Architecture"] == "arm64"
        assert p["fields"]["Installed-Size"].isdigit()

    for kind in ("image", "headers"):
        meta = dmc12_debs["out"] / "tracking" / f"linux-{kind}-dmc12_{version}_arm64.deb"
        fields = _deb_fields(meta, "Package", "Depends")
        assert fields["Package"] == f"linux-{kind}-dmc12"
        assert f"linux-{kind}-{dmc12_ver} (= {version})" in fields["Depends"]

    assert "kmod" in image["fields"].get("Depends", "").split(", ")
    assert f"linux-image-{dmc12_ver} (= {version})" in headers["fields"].get("Depends", "")
    assert "linux-kernel-headers" in libc["fields"].get("Provides", "")
    assert libc["fields"].get("Multi-Arch") == "same"


@pytest.mark.parametrize("kind", ["image", "headers", "libc"])
def test_dmc12_kernel_debs_integrity(dmc12_debs, kind):
    """Installed-Size is logical KiB, md5sums cover every regular file, docs exist."""
    pkg = dmc12_debs["packages"][kind]
    root, control = pkg["root"], pkg["control"]
    assert int(pkg["fields"]["Installed-Size"]) == _logical_kib(root)

    md5sums = (control / "md5sums").read_text().splitlines()
    listed: dict[str, str] = {}
    for line in md5sums:
        digest, path = line.split("  ", 1)
        listed[path] = digest
    actual = {
        str(p.relative_to(root))
        for p in root.rglob("*")
        if p.is_file() and not p.is_symlink()
    }
    assert set(listed) == actual
    for path, digest in listed.items():
        assert hashlib.md5((root / path).read_bytes()).hexdigest() == digest, path

    pkg_name = pkg["fields"]["Package"]
    assert (root / f"usr/share/doc/{pkg_name}/copyright").is_file()
    assert (root / f"usr/share/doc/{pkg_name}/changelog.Debian.gz").stat().st_size > 0


def test_dmc12_kernel_debs_maintainer_scripts(dmc12_debs):
    """The image package ships the Debian kernel hook scripts, executable and valid sh."""
    control = dmc12_debs["packages"]["image"]["control"]
    for hook in ("preinst", "postinst", "prerm", "postrm"):
        path = control / hook
        assert path.is_file() and os.access(path, os.X_OK), hook
        _run(["sh", "-n", str(path)])
    postinst = (control / "postinst").read_text()
    assert "DEB_MAINT_PARAMS" in postinst
    assert "INITRD=Yes" in postinst
    assert "depmod -a" in postinst
    # Hook scripts are invoked directly, not through run-parts (older Debian
    # run-parts accepts only one directory).
    assert not [line for line in postinst.splitlines()
                if not line.lstrip().startswith("#") and "run-parts" in line]
    assert 'for hook in "$hookdir"/*' in postinst


def test_dmc12_kernel_image(dmc12_debs, dmc12_ver):
    """Image, config, System.map, DTB, both DMC-12 drivers and their module metadata."""
    root = dmc12_debs["packages"]["image"]["root"]
    image = root / f"boot/vmlinuz-{dmc12_ver}"
    assert image.stat().st_size > 1024 * 1024
    assert image.read_bytes()[0x38:0x3c] == b"ARMd"   # arm64 Image magic

    assert (root / f"boot/System.map-{dmc12_ver}").stat().st_size > 0
    config = (root / f"boot/config-{dmc12_ver}").read_text()
    assert "CONFIG_RUST=y" in config
    assert "CONFIG_MODULES=y" in config

    dtb = root / f"usr/lib/linux-image-{dmc12_ver}/amazon/alpine-v2-dmc12.dtb"
    assert dtb.read_bytes()[:4] == b"\xd0\x0d\xfe\xed"   # FDT magic

    mods = root / "lib/modules" / dmc12_ver
    for name in ("al_eth", "dmc12_cpld_reset"):
        ko = _find_module(root, dmc12_ver, name)
        info = _run([_tool("modinfo", "p.kmod"), "-F", "vermagic", str(ko)]).stdout.strip()
        assert info.startswith(dmc12_ver + " "), (name, info)
        assert "aarch64" in info, (name, info)
        assert info == _run([_tool("modinfo", "p.kmod"), "-F", "vermagic",
                             str(_find_module(root, dmc12_ver, "dmc12_cpld_reset"))]).stdout.strip()

    dep = (mods / "modules.dep").read_text()
    for name in ("al_eth", "dmc12_cpld_reset"):
        rel = str(_find_module(root, dmc12_ver, name).relative_to(mods))
        assert f"{rel}:" in dep
        assert rel in (mods / "modules.order").read_text().splitlines()
    assert (mods / "modules.dep.bin").stat().st_size > 0
    assert "al_eth" in (mods / "modules.alias").read_text()

    load = (root / f"usr/lib/modules-load.d/dmc12-{dmc12_ver}.conf").read_text().split()
    assert load == ["al_eth", "dmc12_cpld_reset", "mtdblock"]

    # Each image has its own postinst so multiple releases can coexist.
    postinst = (dmc12_debs["packages"]["image"]["control"] / "postinst").read_text()
    assert "dtb=amazon/alpine-v2-dmc12.dtb" in postinst
    assert '"/boot/$dtb"' in postinst
    assert "/usr/sbin/dmc12-trial-boot update" in postinst

    readme = (root / f"usr/share/doc/linux-image-{dmc12_ver}/README.Debian").read_text()
    assert "/extlinux/extlinux.conf" in readme
    assert "alpine-v2-dmc12.dtb" in readme
    assert "console=ttyS0,115200" in readme


def test_dmc12_kernel_headers(dmc12_debs, dmc12_ver):
    """Relocatable headers tree, generated build files, static arm64 host tools, no store leaks."""
    root = dmc12_debs["packages"]["headers"]["root"]
    h = root / f"usr/src/linux-headers-{dmc12_ver}"
    assert h.is_dir()

    link = root / "lib/modules" / dmc12_ver / "build"
    assert link.is_symlink()
    assert os.readlink(link) == f"/usr/src/linux-headers-{dmc12_ver}"

    makefile = (h / "Makefile").read_text()
    assert "/nix/store" not in makefile
    assert "VERSION =" in makefile

    for rel in (
        ".config",
        "Module.symvers",
        "include/config/auto.conf",
        "include/generated/autoconf.h",
        "scripts/module.lds",
        "scripts/mod/devicetable-offsets.h",
        "scripts/mod/elfconfig.h",
        "scripts/include/xalloc.h",
    ):
        assert (h / rel).is_file(), rel
    assert (h / "include/config/kernel.release").read_text().strip() == dmc12_ver
    assert (h / "arch/arm64/include/generated").is_dir()

    for rel in ("scripts/basic/fixdep", "scripts/mod/modpost"):
        tool = h / rel
        assert tool.is_file() and os.access(tool, os.X_OK), rel
        e_type, e_machine, ptypes = _elf_header(tool)
        assert e_type == 2, (rel, "not ET_EXEC")
        assert e_machine == 183, (rel, "not EM_AARCH64")
        assert 3 not in ptypes, (rel, "has PT_INTERP; not static")

    for path in h.rglob("*"):
        if path.is_symlink():
            assert not os.readlink(path).startswith("/nix/store"), path
        elif path.is_file():
            with path.open("rb") as f:
                head = f.read(512)
            if head.startswith(b"#!"):
                first = head.split(b"\n", 1)[0]
                assert b"/nix/store" not in first, f"{path}: Nix store shebang"


def test_dmc12_kernel_libc_dev(dmc12_debs):
    """linux-libc-dev has the arm64 multiarch asm layout and no asm at the old path."""
    root = dmc12_debs["packages"]["libc"]["root"]
    inc = root / "usr/include"
    assert (inc / "linux/limits.h").is_file()
    assert (inc / "asm-generic/errno.h").is_file()
    assert (inc / "aarch64-linux-gnu/asm/unistd_64.h").is_file()
    assert (inc / "aarch64-linux-gnu/asm/stat.h").is_file()
    assert not (inc / "asm").exists()


def test_nix_host_list_matches_flake():
    """NIX_HOSTS names the nix/ flake's NixOS hosts (update the list when a host is added)."""
    ref = f"path:{nt.monorepo() / 'nix'}#nixosConfigurations"
    r = nt.run(nt.nix("eval", "--json", ref, "--apply", "builtins.attrNames"), nt.EVAL_TIMEOUT)
    assert r.returncode == 0, nt.tail(r.stderr)
    assert sorted(json.loads(r.stdout)) == sorted(NIX_HOSTS)


@pytest.mark.parametrize("host", NIX_HOSTS)
def test_nix_host_build(host):
    """The nix/ flake's NixOS host toplevel builds (after a flake update, this is the slow gate)."""
    # cs8210 imports ai_re/... from the monorepo, so it needs the whole-worktree
    # git flake (the implicit `.` from nix/); path:./nix snapshots only nix/.
    if host == "cs8210":
        flake = f"git+file://{nt.monorepo()}?dir=nix"
    else:
        flake = f"path:{nt.monorepo() / 'nix'}"
    ref = f"{flake}#nixosConfigurations.{host}.config.system.build.toplevel"
    r = nt.run(
        nt.nix("build", "--no-link", "--print-out-paths", "--option", "log-lines", str(nt.LOG_TAIL),
               *nt.NIX_ARGS, ref),
        nt.BUILD_TIMEOUT,
    )
    if r.returncode != 0:
        pytest.fail(
            f"build of nix host {host} failed (exit {r.returncode})\n"
            + (nt.failed_derivations(r.stderr) + "\n" if nt.failed_derivations(r.stderr) else "")
            + nt.tail(r.stderr),
            pytrace=False,
        )
    out = r.stdout.strip().split()
    assert out and out[0].startswith("/nix/store/"), r.stdout
