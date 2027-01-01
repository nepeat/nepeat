# /// script
# requires-python = ">=3.12"
# ///
"""Estimate losses and temperature of the test bar. An estimate to set a first limit, not a rating.

    uv run heat.py

Each pole is one lump of copper at one temperature. It loses heat through the plastic block and along its cable.
"""

from math import pi, sqrt

RHO20, ALPHA = 1.724e-8, 0.00393
AREA = 0.030 * 0.003                     # m2
PATH = {"A": 0.059, "B": 0.099}          # m, rear contact point to bolt
CONTACT = 0.20e-3                        # ohm per pole, Amphenol's maximum, on a silver-plated bar
JOINT = 0.05e-3                          # ohm per lug, bolt and crimp: ASSUMED
CABLE = 0.513e-3                         # ohm per m, 2 AWG at 20 degrees
H = 8.0                                  # W/m2K, still air, convection and radiation: ASSUMED
K_PLASTIC = 0.2                          # W/mK: ASSUMED
HOT = 1 + ALPHA * 30                     # copper at 50 degrees


def bar(k):
    return RHO20 * HOT * PATH[k] / AREA


def rise(amps, k, contact):
    """Rise over the room, all of the contact heat taken by the bar and none by the device."""
    perimeter, cable_area = pi * 0.012, 33.6e-6
    along_cable = sqrt(H * perimeter * 390 * cable_area)
    wetted, wall = 2 * 0.030 * 0.035, 0.012
    block = 1 / (wall / (K_PLASTIC * wetted) + 1 / (H * 0.015))
    cable_rise = amps**2 * CABLE * HOT / (H * perimeter)
    heat = amps**2 * (contact + bar(k) + JOINT)
    return (heat + along_cable * cable_rise) / (along_cable + block)


print(f"bar A {bar('A') * 1e6:.0f} uohm, bar B {bar('B') * 1e6:.0f} uohm\n")
print("| Current | Both bars | Both lug joints | Both contacts | Total | 2 AWG, per metre | Rise, pole B | Rise, contacts twice as bad |\n|---|---|---|---|---|---|---|---|")
for i in (50, 60, 80, 100, 150):
    b, j, c = i * i * (bar("A") + bar("B")), 2 * i * i * JOINT, 2 * i * i * CONTACT
    print(f"| {i} A | {b:.2f} W | {j:.2f} W | {c:.1f} W | {b + j + c:.1f} W | {i * i * CABLE * HOT:.1f} W | {rise(i, 'B', CONTACT):.0f} K | {rise(i, 'B', 2 * CONTACT):.0f} K |")
WIRE16 = 13.2e-3 * 0.61                  # ohm, one 16 AWG wire, 24 inches
PLUG_PIN = 10e-3                         # ohm per pin of a 6-pin plug: ASSUMED, typical limit for a new one
FUSE = 0.56e-3                           # ohm, Littelfuse 0498080


def feed(amps, cables=6, wires=3):
    """Volts lost between the breakout board and the bench bus bar, both ways, and heat in one cable."""
    per_cable = 2 * (WIRE16 + PLUG_PIN) / wires
    each = amps / cables
    return each * per_cable + amps * FUSE, each**2 * 2 * WIRE16 / wires


print("\n| Current | Good cables | Per cable | Per pin | Volts lost, breakout to junction, plus fuse | Heat in one cable |\n|---|---|---|---|---|---|")
for i, n in ((60, 6), (60, 5), (60, 4), (80, 6)):
    v, w = feed(i, n)
    print(f"| {i} A | {n} | {i / n:.1f} A | {i / n / 3:.1f} A | {1000 * v:.0f} mV | {w:.1f} W |")

print("\n| Current | Volts lost, bars, joints and contacts | And 2 x 1 m of cable |\n|---|---|---|")
for i in (50, 60, 100, 150):
    v = i * (bar("A") + bar("B") + 2 * JOINT + 2 * CONTACT)
    print(f"| {i} A | {1000 * v:.0f} mV | {1000 * (v + 2 * i * CABLE * HOT):.0f} mV |")
