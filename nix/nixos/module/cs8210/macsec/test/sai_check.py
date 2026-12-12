"""Drive the SAI ABI probe and verify gates and associations directly on the fake PHY."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

spec = importlib.util.spec_from_file_location('cm', sys.argv[1])
cm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cm)
tx0 = ('tx', 0, 7)
tx1 = ('tx', 1, 11)
rx0 = ('rx', 0, 0x100000021 + 64)
rx_updated = ('rx', 0, 0x100000090 + 64)
states = [
    ('tx', 0, 1, {tx0}),
    ('rx-created', 0, 1, {tx0}),
    ('rx-rejected', 0, 1, {tx0}),
    ('both', 0, 0, {tx0, rx0}),
    ('rekey', 0, 0, {tx1, rx_updated}),
    ('rx-only', 1, 0, {rx_updated}),
]


def step(probe, phase):
    marker = probe.stdout.readline().strip()
    assert marker == phase, (phase, marker, probe.poll())


def resume(probe):
    probe.stdin.write('\n')
    probe.stdin.flush()


def verify(probe, interrupt=False):
    step(probe, 'start')
    status = cm.collect(3)[3]
    assert status['mode'] == 'bypass' and not status['sa']
    resume(probe)
    for phase, tx_drop, rx_drop, associations in states:
        step(probe, phase)
        status = cm.collect(3)[3]
        assert (status['tx_drop'], status['rx_drop']) == (tx_drop, rx_drop), phase
        assert {(sa['dir'], sa['an'], sa['next_pn']) for sa in status['sa']} == associations, phase
        assert all(sa['sci'] == '02456789abcd0001' for sa in status['sa']), phase
        if phase == 'rx-created':
            Path(os.environ['FAKE_REJECT_WINDOW']).touch()
        if interrupt and phase == 'both':
            probe.kill()
            return
        resume(probe)
    step(probe, 'done')
    status = cm.collect(3)[3]
    assert status['mode'] == 'bypass' and not status['sa']
    resume(probe)
    assert probe.wait(timeout=20) == 0


# Leave both directions active in phy_server. A fresh SAI must remove the
# stale associations before accepting port objects or installing new keys.
for crash in (True, False):
    with subprocess.Popen([sys.argv[2]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as probe:
        try:
            verify(probe, interrupt=crash)
        finally:
            probe.kill()
    print('crash with live associations' if crash else 'restart, rekey and teardown passed', flush=True)
env = {**os.environ, 'CS8210_SDK_RUN': os.path.join(os.environ['CS8210_SDK_RUN'], 'missing')}
subprocess.run([sys.argv[2], 'missing-server'], env=env, check=True, timeout=20)
print('unreachable PHY refused switch creation')
