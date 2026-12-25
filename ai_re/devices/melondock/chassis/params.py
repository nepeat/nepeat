"""Dimensions of the melondock chassis, mm.

x = 0: outer face of the card bracket, +x to the card's tail.
y = 0: middle of the card's PCB, heatsink side is -y. The fans blow towards +y into a plenum
       that opens only at the card's tail, so air crosses the heatsink from tail to ports.
z = 0: top of the board.
"""
import json
import os
from pathlib import Path

HERE = Path(__file__).parent

# Card. PCIe CEM envelope; the 57.15 key distance is public, 1.4 to the bracket face
# and the 3.0 seating height are estimates to check on a real card.
CARD_X0, CARD_LEN = 1.4, 167.65
KEY_X = CARD_X0 + 57.15
CARD_T = 1.57
CARD_SEAT = 3.0
CARD_H = {"half": 68.90, "full": 111.15}
ONE_SLOT, TWO_SLOT = 14.47, 34.79
BRACKET_TOP, BRACKET_BOTTOM = 109.0, -12.0
SLOT_PITCH = 20.32

# Board: copied from the board thread's interface file, converted to chassis axes.
IFACE = json.loads(Path(os.environ.get("BOARD_INTERFACE", HERE / "board-interface.json")).read_text())
_kx = IFACE["slot"]["key_center_x_mm"]
_cy = IFACE["slot"]["card_plane_y_mm"]


def bx(x):
    return x - _kx + KEY_X


def by(y):
    return _cy - y


BOARD = dict(
    x0=bx(0), x1=bx(IFACE["board"]["outline_mm"][0]),
    y0=by(IFACE["board"]["outline_mm"][1]), y1=by(0), t=IFACE["board"]["thickness_mm"],
    holes=[(bx(h["x_mm"]), by(h["y_mm"])) for h in IFACE["mounting_holes"]],
)
EPS_Y = next(by(c["y_mm"]) for c in IFACE["connectors"] if c["ref"] == "J2")

J1_Y = next(by(c["y_mm"]) for c in IFACE["connectors"] if c["ref"] == "J1")

# Bought Thunderbolt 5 NVMe enclosure in the bay below the board (spec A9): OWC Express 1M2 80G,
# 133 x 72 x 24. The port offset is scaled from OWC's photos; measure it on a sample.
# The stops take widths of 50 to 80.
MODULE = dict(x0=-1.0, l=133.0, w=72.0, h=24.0, yc=-45.0, usb_y=-11.0, usb_z=6.0)
BAY_H, BAY_FLOOR, BAY_WALL, BAY_RIB = 36.0, 3.0, 2.4, 5.0

# Fans, in series
FAN, FAN_T, FAN_HOLES, FAN_GAP = 120.0, 25.0, 105.0, 10.0
FANS = 2
FAN_X, FAN_Z = 148.0, 80.0

# Partition between the intake side and the card side
PART_Y1, PART_T, PLENUM = -40.0, 3.0, 12.0
PART_Y0 = PART_Y1 - PART_T
FAN_Y = PART_Y0 - PLENUM                     # face of the first fan
INTAKE_Y = FAN_Y - FANS * FAN_T - (FANS - 1) * FAN_GAP
GASKET = 2.4
PART_Z0, PART_Z1, PART_X1 = 12.0, 141.0, 212.0

# Tail duct. The gate closes the space over the heatsink's roof, so it must land on the roof:
# on a 0JNDCM that is x 44 to 133, with a square opening at about x 102 to 111.
GATE_X, GATE_T, GATE_GAP = 119.5, 3.0, 2.5   # gap is filled with 4 mm foam
DUCT_Z0, DUCT_T, DUCT_X1 = 11.8, 2.4, 207.0
CARD_TOP = CARD_SEAT + CARD_H["full"]
LID_Z0, LID_T = CARD_TOP + 3.05, 2.4
OPENING = (125.5, 196.0, 16.5, 113.0)        # in the partition: x from, to, z from, to
CABLE_NOTCH = (176.0, 196.0, 97.0)           # for a card's own 8-pin cable: x from, to, z from

JET_X, JET_Z, JET_D = 27.0, 38.0, 14.0       # room air onto the port cages
BLEED = (100.0, 158.0, 4.3)                  # slot in the plenum floor above the power parts

# Shell
WALL = 2.4
PANEL = 4.0
FLOOR_TOP, FLOOR_T, RIM = -9.6, 4.0, 10.0
RIM_TOP = -5.0
BOTTOM = FLOOR_TOP - FLOOR_T
LEN = 226.0                                  # inside, port panel to tail panel
IN_Y0, IN_Y1 = INTAKE_Y - GASKET, 27.4
IN_Z1 = 143.4
FIT = 0.3
RIM_Z = (BOTTOM + RIM_TOP) / 2

# M3 and M4 heat-set inserts: hole for a common 4.0 / 5.6 mm insert
M3_HOLE, M3_INSERT, M3_DEPTH = 3.4, 4.0, 6.5
M4_HOLE, M4_INSERT, M4_DEPTH = 4.5, 5.6, 11.0
SIDE_X = [22.0, 105.0, 204.0]
LUG = 11.0
BAY_TOP = BOTTOM
BAY_IN = BAY_TOP - BAY_H                     # inside floor of the bay
BAY_BOTTOM = BAY_IN - BAY_FLOOR
BAY_POST_X = [44.0, 172.0]
