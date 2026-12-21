#!/usr/bin/env python3
"""spi-upgrade.py's Linux backend: put our standard-boot U-Boot (#uboot-dmc12-stage3app) in a
DMC-12's IPXE slot + BOOT_MODE from a *running Linux* (Debian, the vendor 4.19 OS, NixOS),
writing /dev/mtd0 (CS0) with mtd-utils. No serial console, no lab power, no TFTP.

Same layout, region allow-list, data-before-header order, intent/done journal
(inventory/<unit>/spi-upgrade.jsonl) and host model (dumps/<unit>/mtd0.bin.zst) as
spi-upgrade.py, whose pure functions this imports. What it can NOT do, unlike the serial tool:
  - no Route A rehearsal and no proof of the 'u' escape on this unit: a payload must have a
    passing rehearsal or boot record on a lab unit (--proven-on u01);
  - no power cycle and no smoke test: you reboot, and nothing here sees the boot.
So a broken payload on a console-less box needs hands (stage3 'u' key, or the clip).
Read debian.md before any --write.

Modes
  backup    read CS0 and CS1 twice each, require equal reads, store dumps/<unit>/mtd{0,1}.bin.zst
            + manifest.jsonl (acquire.py's format). Needed once per unit before anything else.
  status    read-only: fresh CS0 vs the model, layout, BOOT_MODE app, IPXE slots, env windows.
  install   IPXE 0 + BOOT_MODE (app 0x110)        update   inactive IPXE slot, then BOOT_MODE
  rollback  erase BOOT_MODE (stage3 -> factory U-Boot, the box boots as before)
  switch    --to ipxe0|ipxe1|factory: rewrite only BOOT_MODE

  spi-upgrade-linux.py --unit u02 --host erin@64.71.168.163 backup
  spi-upgrade-linux.py --unit u02 --host erin@64.71.168.163 status
  spi-upgrade-linux.py --unit u02 --host erin@64.71.168.163 install --proven-on u01          # dry run
  spi-upgrade-linux.py --unit u02 --host erin@64.71.168.163 install --proven-on u01 --write \
      --console-plan "who recovers a failed first boot, and how"
  spi-upgrade-linux.py --unit u02 --local status        # on the box itself (python3, mtd-utils, zstd)

Nothing is written without --write; each write asks for the unit id unless --yes.
"""
import argparse, hashlib, importlib.util, json, pathlib, shlex, subprocess, sys, tempfile, time, uuid

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
_spec = importlib.util.spec_from_file_location("spi_upgrade", ROOT / "spi-upgrade.py")
su = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(su)
alboot = su.alboot
Fail = su.Fail

CHIP = 0x1000000
ERASE = 0x10000                       # Linux spi-nor on this board erases 64 KiB blocks (4K sectors off)
FACTORY_ENV = (0xFD0000, 0x1000000)   # factory env pair: never written here
WRITEABLE = 0x400                     # MTD_WRITEABLE in /sys/class/mtd/mtdN/flags
ZSTD = ["zstd", "-q", "-T4", "-12"]


def say(msg):
    print(f"[spi-upgrade-linux] {msg}", flush=True)


def sha(b):
    return hashlib.sha256(b).hexdigest()


class Box:
    """Runs commands as root on the target: over ssh (--host) or here (--local)."""

    def __init__(self, a):
        self.a = a

    def run(self, cmd, data=None, timeout=300):
        argv = ["sudo", "-n", "sh", "-c", cmd]
        if self.a.host:
            argv = ["ssh", "-o", "BatchMode=yes", self.a.host, " ".join(shlex.quote(x) for x in argv)]
        p = subprocess.run(argv, input=data, capture_output=True, timeout=timeout)
        if p.returncode:
            raise Fail(f"{cmd!r} exited {p.returncode}: {p.stderr.decode(errors='replace').strip()[-300:]}")
        return p.stdout

    def read(self, dev, off=0, n=CHIP):
        out = self.run(f"dd if={dev} bs=64k iflag=skip_bytes,count_bytes skip={off} count={n} status=none",
                       timeout=600)
        if len(out) != n:
            raise Fail(f"{dev}: read {len(out):#x} of {n:#x} bytes at {off:#x}")
        return out

    def put(self, data):
        """Copy bytes to a root-only temp file on the box; returns its path."""
        path = self.run("umask 077; mktemp /run/spi-upgrade-linux.XXXXXX").decode().strip()
        self.run(f"cat > {path}", data=data)
        if self.run(f"sha256sum {path}").split()[0].decode() != sha(data):
            raise Fail("upload to the box changed the bytes")
        return path


def identify(box, st):
    """mtd0 must be CS0 (spi0.0), 16 MiB, with 64 KiB erase blocks; records whether it is writable."""
    info = box.run("for f in name size erasesize flags; do cat /sys/class/mtd/mtd0/$f; done; "
                   "readlink -f /sys/class/mtd/mtd0/device; uname -r").decode().split("\n")
    name, size, erase, flags, dev, kernel = (x.strip() for x in info[:6])
    st.update(mtd0_name=name, mtd0_dev=dev, kernel=kernel, mtd0_flags=flags)
    if not dev.endswith("spi0.0"):
        raise Fail(f"/dev/mtd0 is {dev}, not CS0 (spi0.0): refusing")
    if int(size) != CHIP or int(erase) != ERASE:
        raise Fail(f"/dev/mtd0 size {size} erasesize {erase}, expected {CHIP} / {ERASE}")
    st["mtd0_writable"] = bool(int(flags, 16) & WRITEABLE)


def fresh(box):
    a = box.read("/dev/mtd0")
    b = box.read("/dev/mtd0")
    if a != b:
        raise Fail("two reads of CS0 differ: unstable SPI reads, refusing")
    return a


def compare(st, img, unknown, cs0, what):
    """Bytes 0..MODEL_END outside the unknown ranges must equal the model."""
    bad = []
    for lo in range(0, su.MODEL_END, ERASE):
        hi = lo + ERASE
        if any(su.overlaps(u, lo, hi) for u in unknown):
            continue
        if cs0[lo:hi] != bytes(img[lo:hi]):
            bad.append(hex(lo))
    st[f"cs0_{what}"] = "matches model" if not bad else f"DIFFERS in blocks {bad[:8]}"
    if bad:
        raise Fail(f"CS0 {what} differs from the host model in {len(bad)} 64 KiB blocks {bad[:8]}")


def env_state(cs0, lo, hi):
    return alboot.state(cs0[lo:hi]) or "data"


# ---- backup -------------------------------------------------------------------------------
def mode_backup(a, box, st):
    d = ROOT / "dumps" / a.unit
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    have, _ = su.reimage.manifest_ok(a.unit)
    for idx in (0, 1):
        dev, name = f"/dev/mtd{idx}", f"mtd{idx}.bin"
        if name in have:
            st[name] = "already in manifest, skipped"
            continue
        r1, r2 = box.read(dev), box.read(dev)
        if r1 != r2:
            raise Fail(f"{dev}: two reads differ")
        digest = sha(r1)
        zst = d / (name + ".zst")
        with tempfile.NamedTemporaryFile(dir=d, delete=False) as t:
            t.write(r1)
        subprocess.run(ZSTD + ["-f", t.name, "-o", str(zst)], check=True)
        pathlib.Path(t.name).unlink()
        if sha(alboot.load(str(zst))) != digest:
            raise Fail(f"{zst}: decompressed hash differs")
        entry = {"file": name, "source": dev, "bytes": len(r1), "sha256": digest,
                 "zst_bytes": zst.stat().st_size, "zst_sha256": sha(zst.read_bytes()),
                 "zstd": " ".join(ZSTD[1:]),
                 "method": f"spi-upgrade-linux.py backup ({st.get('kernel')}, 2 equal reads)",
                 "date": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
        with (d / "manifest.jsonl").open("a") as f:
            f.write(json.dumps(entry) + "\n")
        with (d / "SHA256SUMS").open("a") as f:
            f.write(f"{digest}  {name}\n{entry['zst_sha256']}  {name}.zst\n")
        st[name] = digest[:16]


# ---- writes -------------------------------------------------------------------------------
def confirm(a, what):
    if a.yes:
        return
    if input(f"{what}\n  type the unit id ({a.unit}) to go on: ").strip() != a.unit:
        raise Fail("not confirmed; nothing written")


def write_region(a, box, img, off, length, obj, label):
    """Erase [off, off+length) (whole 64 KiB blocks), write obj's data, read back with the header
    still blank, write the header, read back. Bytes of the erased blocks outside the region must
    already be 0xff (true for the BOOT_MODE slot tail and the IPXE slots), else refuse."""
    if (off, length) not in su.WRITABLE:
        raise Fail(f"refusing {off:#x}/{length:#x}: not one of {sorted(su.WRITABLE)}")
    lo, hi = off - off % ERASE, -(-(off + length) // ERASE) * ERASE
    if su.overlaps(su.ENV_WINDOW, lo, hi) or su.overlaps(FACTORY_ENV, lo, hi):
        raise Fail("erase range would touch an env window")
    want_region = su.region(img, off, length, obj)
    new = bytearray(img)
    new[off:off + length] = want_region
    want_blocks = bytes(new[lo:hi])
    outside = bytes(img[lo:off]) + bytes(img[off + length:hi])
    if outside.count(0xFF) != len(outside):
        raise Fail(f"{label}: erase block {lo:#x}..{hi:#x} holds data outside the region")
    h = alboot.HDR
    cmds = [f"flash_erase -q /dev/mtd0 {lo:#x} {(hi - lo) // ERASE}"]
    if obj:
        cmds += [f"mtd_debug write /dev/mtd0 {off + h:#x} {len(obj) - h:#x} <data>",
                 f"mtd_debug write /dev/mtd0 {off:#x} {h:#x} <header>"]
    if not a.write:
        say(f"dry run, would run ({label}): " + "; ".join(cmds))
        return new
    confirm(a, f"[WRITES SPI CS0] {label}: " + "; ".join(cmds))
    rid = uuid.uuid4().hex[:12]
    su.log(a.unit, {"kind": "write", "phase": "intent", "id": rid, "label": label, "off": off,
                    "len": length, "sha256": sha(want_region), "file": su.keep(a, want_region),
                    "cmds": cmds, "backend": "linux"})
    data_f = box.put(obj[h:]) if obj else None
    hdr_f = box.put(obj[:h]) if obj else None
    try:
        box.run(cmds[0])
        if obj:
            box.run(f"mtd_debug write /dev/mtd0 {off + h:#x} {len(obj) - h:#x} {data_f} >/dev/null")
            mid = bytearray(want_blocks)
            mid[off - lo:off - lo + h] = b"\xff" * h
            if box.read("/dev/mtd0", lo, hi - lo) != bytes(mid):
                raise Fail(f"{label}: read-back before the header differs. Header still blank, so "
                           "stage3 cannot pick this object; re-run before any reboot")
            box.run(f"mtd_debug write /dev/mtd0 {off:#x} {h:#x} {hdr_f} >/dev/null")
        if box.read("/dev/mtd0", lo, hi - lo) != want_blocks:
            raise Fail(f"{label}: read-back after the last write differs. Do NOT reboot: "
                       "rollback --write, or rewrite this region")
    finally:
        if obj:
            box.run(f"rm -f {data_f} {hdr_f}")
    su.log(a.unit, {"kind": "write", "phase": "done", "id": rid, "label": label})
    return new


def proven(a, data, app):
    """A lab record that these exact bytes booted (or passed a rehearsal with escape) with this app."""
    bm = su.boot_mode_obj(app)
    for unit in a.proven_on:
        if su.booted(unit, data, app):
            return f"booted on {unit}"
        if su.rehearsed(unit, data, bm):
            return f"rehearsed on {unit}"
    return None


def mode_write(a, box, st, img, unknown):
    bm_lo, bm_hi = su.BOOT_MODE_OFF, su.BOOT_MODE_OFF + su.SECTOR
    if a.mode == "switch" and a.to == "factory":
        a.mode = "rollback"
    bm_unknown = any(su.overlaps(u, bm_lo, bm_hi) for u in unknown)
    if a.mode == "rollback":
        if su.boot_mode_app(img) == su.UBOOT_ID and not bm_unknown:
            raise Fail("BOOT_MODE already blank/invalid: stage3 boots the factory U-Boot")
        write_region(a, box, img, bm_lo, su.SECTOR, b"", "erase BOOT_MODE")
        return
    if bm_unknown:
        raise Fail("BOOT_MODE is an unknown range (torn write?): rollback --write first")
    if a.mode == "switch":
        inst = int(a.to[-1])
        data, why = su.slot_obj(img, inst)
        if data is None:
            raise Fail(f"IPXE {inst} holds no valid object ({why})")
        app = su.IPXE | inst << 28
        bm = su.boot_mode_obj(app)
        targets = []
    else:
        inst, app, data, bm = su.plan(a, img)
        targets = [su.IPXE_SLOTS[inst]]
        stray = [u for u in unknown if not any(t[0] <= u[0] and u[1] <= t[0] + t[1] for t in targets)]
        if stray:
            raise Fail(f"unknown flash ranges {stray} outside this run's targets: status/rollback first")
    st.update(inst=inst, app=hex(app), payload_sha256=sha(data), bootmode_sha256=sha(bm))
    why = proven(a, data, app)
    st["proof"] = why or "NONE"
    if not why and a.write:
        raise Fail(f"no boot or rehearsal record of these exact bytes with app {app:#x} on {a.proven_on}: "
                   "rehearse on a lab unit with spi-upgrade.py first (debian.md, phase 1)")
    if a.write and not a.console_plan:
        raise Fail("--console-plan TEXT is required with --write: who/what recovers this box if the "
                   "first boot fails (console, hands for the 'u' key, power). It is journaled.")
    st["console_plan"] = a.console_plan
    new = img
    for off, mx in targets:   # the whole inactive slot: no stale tail of a longer older build
        new = write_region(a, box, new, off, mx, data, f"IPXE {inst}")
    new = write_region(a, box, new, bm_lo, su.SECTOR, bm, f"BOOT_MODE -> IPXE {inst}")
    if a.write:
        cs0 = fresh(box)
        compare(st, new, [], cs0, "after")
        if su.boot_mode_app(bytearray(cs0[:su.MODEL_END])) != app:
            raise Fail("BOOT_MODE read back does not select the intended app")
        st["next"] = ("reboot only after debian.md's pre-reboot checklist; our U-Boot runs "
                      "'bootflow scan -lb' -> /boot/extlinux/extlinux.conf")


def mode_status(a, box, st, img, unknown):
    cs0 = fresh(box)
    compare(st, img, unknown, cs0, "now")
    st["unknown_ranges"] = [[hex(x), hex(y)] for x, y in unknown]
    live = bytearray(cs0[:su.MODEL_END])
    app = su.boot_mode_app(live)
    st["boot_mode"] = "factory U-Boot (blank)" if app == su.UBOOT_ID else hex(app)
    for n in su.IPXE_SLOTS:
        data, why = su.slot_obj(live, n)
        st[f"ipxe{n}"] = f"object sha256 {sha(data)[:16]}" if data else why
    st["our_env_window"] = env_state(cs0, *su.ENV_WINDOW)
    st["factory_env"] = env_state(cs0, *FACTORY_ENV)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("mode", choices=["backup", "status", "install", "update", "rollback", "switch"])
    p.add_argument("--unit", required=True)
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--host", help="user@address with passwordless sudo")
    g.add_argument("--local", action="store_true", help="run on the box itself")
    p.add_argument("--to", choices=["ipxe0", "ipxe1", "factory"])
    p.add_argument("--payload", type=pathlib.Path,
                   default=ROOT / "nixos-build/result-uboot-dmc12-stage3app/u-boot-ipxe-08000000.fimg")
    p.add_argument("--proven-on", action="append", default=[], metavar="UNIT",
                   help="lab unit whose journal proves these bytes (boot or rehearsal)")
    p.add_argument("--console-plan", help="how a failed first boot gets recovered (required with --write)")
    p.add_argument("--write", action="store_true")
    p.add_argument("--yes", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    if a.mode == "switch" and not a.to:
        p.error("switch needs --to")
    st = {"unit": a.unit, "mode": a.mode, "write": a.write, "backend": "linux"}
    box = Box(a)
    try:
        identify(box, st)
        if a.mode == "backup":
            mode_backup(a, box, st)
        else:
            img, unknown = su.model(a.unit)
            su.check_layout(img)
            if a.mode == "status":
                mode_status(a, box, st, img, unknown)
            else:
                if a.write and not st["mtd0_writable"]:
                    raise Fail("/dev/mtd0 is not writable on this kernel (MTD_WRITEABLE clear)")
                compare(st, img, unknown, fresh(box), "before")
                mode_write(a, box, st, img, unknown)
    except KeyboardInterrupt:
        st["failed"] = "interrupted: run status, then rollback --write if BOOT_MODE is unknown"
    except (Fail, subprocess.SubprocessError, OSError, KeyError, ValueError) as e:
        st["failed"] = f"{type(e).__name__}: {e}"
    except SystemExit as e:
        if not isinstance(e.code, str):
            raise
        st["failed"] = e.code
    if a.write:
        su.log(a.unit, {"kind": a.mode, **{k: v for k, v in st.items() if k != "unit"}})
    print(json.dumps(st) if a.json else "\n".join(f"  {k}: {v}" for k, v in st.items()))
    return 1 if "failed" in st else 0


if __name__ == "__main__":
    sys.exit(main())
