#!/usr/bin/env python3
"""Observe one CS8210 port LED setting and restore the measured register values."""
import argparse
from contextlib import suppress
import json
import math
import os
from pathlib import Path
import re
import subprocess
import signal
import sys
import tempfile
from time import time


# SKU coordinates and H1 register table. H2 walked the cage 3 colour mask.
SWCTRL = {3: 0x1378C, 31: 0x1370C}
COLOR = 0x136AC
BLINK_CTL, BLINK, PRESCALER = 0x13528, 0x13518, 0x13520
WATCH = (*SWCTRL.values(), COLOR, BLINK_CTL, BLINK, PRESCALER)


def settings(cage, slot, code, colour_bit, blink):
    changes = [(SWCTRL[cage], 3 << (2 * slot), code << (2 * slot))]
    if colour_bit is not None:
        mask = 1 << (3 * slot + colour_bit)
        changes.append((COLOR, mask, 0))
    if blink:
        changes.append((BLINK_CTL, 2, 2))
    return changes


def register_text(writes, indent=''):
    return ''.join(f'{indent}{addr:#x} {mask:#x} {value:#x}\n' for addr, mask, value in writes)


def checked_registers(output, writes):
    lines = output.splitlines()
    if 'sai-script: 0 failed steps' not in lines:
        raise ValueError("incomplete or failed sai-script run")
    summary = f'post-init registers: {len(writes)} listed, {len(writes)} applied, 0 mismatched, 0 failed'
    if summary not in lines:
        raise ValueError(f"missing successful write summary: {summary}")
    regs = {int(addr, 16): int(val, 16) for addr, val in
            re.findall(r'^0x([0-9a-f]+) = 0x([0-9a-f]+)$', output, re.M)}
    if not set(WATCH) <= regs.keys():
        raise ValueError("incomplete panel register readback")
    for addr, mask, val in writes:
        if regs[addr] & mask != val:
            raise ValueError(f"unexpected readback at {addr:#x}: {regs[addr]:#x}")
    return {addr: regs[addr] for addr in WATCH}


def check_temperature():
    path = Path('/run/prometheus-textfile/fand.prom')
    match = re.search(r'^fand_sensor_temperature_celsius\{sensor="asic"\} (\S+)$', path.read_text(), re.M)
    temp = float(match[1]) if match else math.nan
    if time() - path.stat().st_mtime > 60 or not 0 < temp < 80:
        raise ValueError("need a recent ASIC temperature below 80 C")


def phase_script(cage, label, hold):
    steps = [{'op': 'create_switch', 'attrs': [['INIT_SWITCH', 'bool', True], ['PORT_STATE_CHANGE_NOTIFY', 'ptr', 'port_state']]},
             {'op': 'get', 'obj': 'switch', 'attr': ['PORT_LIST', 'oidlist', 64], 'as': 'ports'}]
    for port in ((3, 17) if cage == 3 else (31, 32)):
        steps.append({'op': 'set', 'obj': f'$ports[{port - 1}]', 'attr': ['ADMIN_STATE', 'bool', True]})
    steps.extend([{'op': 'print', 'text': f'LOOK NOW: {label} on cage {cage} ({hold} s)'},
                  {'op': 'sleep', 'ms': hold * 1000}, {'op': 'diag', 'cmd': 'regs'}, {'op': 'remove_switch'}])
    return {'name': label, 'steps': steps}


def observe(args, probes):
    if not sys.stdin.isatty() or os.geteuid() != 0:
        raise ValueError("--observe requires a root terminal at the bench")
    unit = 'sonic.target'
    def systemctl(*cmd):
        return subprocess.check_output(['systemctl', *cmd], text=True).strip()

    pid = int(systemctl('show', 'sonic-syncd.service', '-p', 'MainPID', '--value'))
    proc = Path('/proc') / str(pid)
    argv = proc.joinpath('cmdline').read_bytes().decode().split('\0')
    profile = Path(argv[argv.index('-p') + 1]).read_text()
    mapped = {Path(line.split()[-1]) for line in proc.joinpath('maps').read_text().splitlines()
              if re.search(r'/libsai\.so(\.\d+)*$', line)}
    libsai, = mapped
    runner = libsai.parent.parent / 'bin/sai-script'
    if not runner.is_file() or 'SAI_TERALYNX_LIBIFCS=' not in profile:
        raise ValueError("expected a running CS8210 Rust SAI installation")
    if any(line.startswith(('SAI_TERALYNX_POST_INIT_REGS=', 'SAI_TERALYNX_DIAG_REGS=')) for line in profile.splitlines()):
        raise ValueError("active profile already specifies a custom register list")
    library_path = next(x.split('=', 1)[1] for x in proc.joinpath('environ').read_bytes().decode().split('\0')
                        if x.startswith('LD_LIBRARY_PATH='))
    cwd = proc.joinpath('cwd').resolve(strict=True)
    systemctl('is-active', unit)
    members = systemctl('show', unit, '-p', 'ConsistsOf', '--value').split()
    check_temperature()
    # Keep the original values and transcripts if recovery is interrupted.
    work = Path(tempfile.mkdtemp(prefix='cs8210-panel-', dir='/run'))
    print(f"session files: {work}", flush=True)
    watch, post = work / 'watch', work / 'post'
    watch.write_text(''.join(f'{a:#x}\n' for a in WATCH))
    (work / 'profile').write_text(profile.rstrip() + f'\nSAI_TERALYNX_DIAG_REGS={watch}\nSAI_TERALYNX_POST_INIT_REGS={post}\n')

    def phase(label, writes, hold):
        post.write_text(register_text(writes))
        script = work / f'{label}.json'
        script.write_text(json.dumps(phase_script(args.cage, label, hold)))
        cmd = ['timeout', '-k', '5s', '90s', runner, '--libsai', libsai, work / 'profile', script]
        with (work / f'{label}.txt').open('w') as log, subprocess.Popen(
                cmd, cwd=cwd, env={**os.environ, 'LD_LIBRARY_PATH': library_path},
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True) as child:
            try:
                for line in child.stdout:
                    log.write(line)
                    if line.startswith(('LOOK NOW:', 'event port')):
                        print(line, end='', flush=True)
                if child.wait():
                    raise ValueError(f"{label} failed; see {log.name}")
            finally:
                if child.poll() is None:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGKILL)
        return checked_registers((work / f'{label}.txt').read_text(), writes)

    lease = Path('/run/asic-lease')
    lease.mkdir()
    try:
        (lease / 'owner').write_text(f"led-panel {os.getpid()}\n")
        systemctl('stop', unit, *members)
        systemctl('start', 'sonic-cs8210-credo.service')
        for fd in Path('/proc').glob('[0-9]*/fd/*'):
            with suppress(FileNotFoundError):
                if fd.readlink() == Path('/dev/ipd'):
                    raise ValueError(f"another process holds /dev/ipd: {fd}")
        baseline = phase('baseline', [], 15)
        if baseline[BLINK_CTL] & 2:
            raise ValueError("blink timer active at baseline, cannot verify frozen counters")
        for label, description, changes in probes:
            restore = [(a, mask, baseline[a] & mask) for a, mask, _ in reversed(changes)]
            if args.clear_colour_bit and not (baseline[COLOR] & changes[0][1]):
                raise ValueError(f'{label} already clear at baseline; no change to observe')
            if args.blink:
                restore += [(a, 0xffffffff, baseline[a]) for a in (BLINK, PRESCALER)]
            (work / 'restore.regs').write_text(register_text(restore))
            check_temperature()
            try:
                measured = phase(f'test-{label}', changes, 20)
                if args.clear_colour_bit and measured != {**baseline, COLOR: baseline[COLOR] & ~changes[0][1]}:
                    raise ValueError(f'{label} changed other watched bits; see {work}')
            finally:
                if phase(f'restore-{label}', restore, 10) != baseline:
                    raise ValueError(f"panel registers differ from baseline; see {work}")
            print(f"{description}: panel registers restored", flush=True)
    finally:
        try:
            systemctl('start', unit)
            systemctl('is-active', 'sonic-syncd.service')
        finally:
            (lease / 'owner').unlink(missing_ok=True)
            lease.rmdir()


def probe_plan(args, parser):
    if args.clear_colour_bit:
        if args.cage != 3 or args.code or args.blink or args.colour_bit is not None:
            parser.error('--clear-colour-bit uses only the cage 3 colour mask')
        for bit in dict.fromkeys(args.clear_colour_bit):
            yield f'colour-bit-{bit}', f'colour mask bit {bit}', [(COLOR, 1 << bit, 0)]
        return
    if not args.code:
        parser.error('--slot and --all-slots require --code')
    if args.colour_bit is not None and args.cage != 3:
        parser.error('the verified colour-mask address is for cage 3')
    if args.all_slots and (args.cage != 3 or args.colour_bit is not None or args.blink):
        parser.error('--all-slots uses the verified cage 3 override word alone')
    codes = list(dict.fromkeys(args.code))
    for slot in (['all'] if args.all_slots else dict.fromkeys(args.slot)):
        for code in codes:
            if args.all_slots:
                changes = [(SWCTRL[3], 0xffff, code * 0x5555)]
            else:
                changes = settings(args.cage, slot, code, args.colour_bit, args.blink)
            label = f'slot-{slot}' if len(codes) == 1 else f'slot-{slot}-code-{code}'
            yield label, f'slot {slot}, code {code}', changes


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--cage', type=int, choices=SWCTRL, default=3)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument('--slot', type=int, nargs='+', choices=range(8))
    group.add_argument('--all-slots', action='store_true', help='apply one override code to all eight slots together')
    group.add_argument('--clear-colour-bit', type=int, nargs='+', choices=range(24),
                       help='clear one cage 3 colour-mask bit at a time and restore between bits')
    p.add_argument('--code', type=int, nargs='+', choices=range(1, 4))
    p.add_argument('--colour-bit', type=int, choices=range(3), help="clear this slot's colour bit on cage 3")
    p.add_argument('--blink', action='store_true')
    p.add_argument('--observe', action='store_true', help='stop SONiC for the batch of measurements on the switch')
    args = p.parse_args()
    probes = list(probe_plan(args, p))
    for _, description, changes in probes:
        print(description)
        print(register_text(changes, '  '), end='')
    if args.observe:
        def stop(signum, frame):
            raise SystemExit(f"panel observation interrupted by signal {signum}")
        for sig in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, stop)
        observe(args, probes)


if __name__ == '__main__':
    main()
