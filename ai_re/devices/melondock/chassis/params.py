"""Dimensions of the 1U melondock chassis, mm.

X = 0: outer face of the card's bracket, +X to the rear of the rack.
Y = 0: the board edge that faces the card, +Y towards the card.
Z = 0: the shelf, +Z up.
"""
import json
import os
from pathlib import Path

HERE = Path(__file__).parent

# Height: feet, floor, space for the board's solder tails, board, card (from the socket drawing), lid.
FEET, FLOOR_T, UNDER = 1.0, 2.0, 3.0
FLOOR = FEET + FLOOR_T                       # inside floor
TOP, LID_T = 39.5, 2.0
LID = TOP - LID_T                            # underside of the lid
FIT = 0.2
WALL_TOP = LID - 0.1

# Outline. Front panel X0 to 0, trays 0 to TRAY_X1, rear panel TRAY_X1 to X1.
X0, X1, Y0, Y1 = -4.0, 245.0, -158.0, 108.0
TRAY_X1, RIM_X = 240.0, 236.0
WALL = 2.5
SEAM = -82.5                                 # between the card tray and the Thunderbolt tray

# Our board. board-interface.json is the board thread's file; X = x + 3.55, Y = -y, Z = z + BOARD_TOP.
IFACE = json.loads(Path(os.environ.get("BOARD_INTERFACE", HERE / "board-interface.json")).read_text())
BOARD_DX = 3.55


def bx(x):
    return x + BOARD_DX


def by(y):
    return -y


BOARD_T = IFACE["board"]["thickness_mm"]
BOARD_TOP = FLOOR + UNDER + BOARD_T
_l, _w = IFACE["board"]["outline_mm"]
BOARD = dict(x0=bx(0), x1=bx(_l), y0=by(_w), y1=0.0)
_n = IFACE["board"]["notch_mm"]
NOTCH = (bx(_n["x"][0]), bx(_n["x"][1]), by(_n["y"][1]), by(_n["y"][0]))     # for J1's plug, open at the tail edge
HOLES = [(bx(x), by(y)) for x, y in IFACE["mounting_holes"]["xy_mm"].values()]
_r = IFACE["request_to_chassis"]["where_xy_mm"]
REST = (bx(_r[0]), by(_r[1]))                # plain support under the corner beside J3

# Card, flat, component side up. The 1.4 from bracket face to card edge is an estimate.
CARD_X0, CARD_LEN, CARD_T = 1.4, 167.65, 1.57
CARD_DY = -IFACE["socket"]["insertion_depth_mm"]
CARD_C = BOARD_TOP + IFACE["socket"]["card_centre_plane_z_mm"]
CARD_LOW, CARD_HIGH = CARD_C - CARD_T / 2, CARD_C + CARD_T / 2
TAIL = CARD_X0 + CARD_LEN
CARD_Y1 = 111.15 + CARD_DY                   # far edge of a full-height card
ONE_SLOT, BACK = 14.47, 2.67                 # component height limits, front and back
SLIDE = 10.0                                 # the card goes in this far from the socket, then slides
BRACKET_Z = (CARD_C - 2.8, CARD_C + 15.6)
BRACKET_Y = (-14.65, 98.35)                  # main plate; tab at the high end, tongue below the low end
TONGUE_Y, TONGUE_Z = -22.65, (CARD_C + 1.5, CARD_C + 11.5)
TAB_X = -11.4
SINK_X = (44.4, 133.4)
SINK_Y = (7.0, 102.0)
SINK_TOP = CARD_HIGH + 14.5                  # from one photo, +/- 1 or more

# Fans: two rows of three. Each row is screwed to a plate and leaves the case with it.
FAN, FAN_T, FAN_PAD, FAN_BORE, FAN_HOLES = 40.0, 20.0, 1.0, 38.0, 32.0     # Noctua NF-A4x20; silicone pads on both faces
FAN_Y = [4.5, 44.7, 84.9]
FAN_Z = 20.5
PLATE_X = (179.4, 181.8)                     # carries the inner row
ROW1 = (PLATE_X[1] + 0.1, PLATE_X[1] + 0.1 + FAN_T + 2 * FAN_PAD)     # each row's space, pads included
REAR_T = 2.5                                 # outer skin of the rear panel, carries the outer row
ROW2 = (X1 - REAR_T - 0.1 - FAN_T - 2 * FAN_PAD, X1 - REAR_T - 0.1)
STRIP_Y = (FAN_Y[0] - FAN / 2 - 0.3, FAN_Y[2] + FAN / 2 + 0.3)
STRIP_Z = (0.4, 41.0)                        # 41 is allowed over the fans only
DUCT_Y = (-18.0, -16.0)                      # wall between the fans and the board bay

# Gate at the heatsink's tail end; 'foam' fills what is left.
GATE_X = (128.0, 132.0)
SIDE_Y = (0.6, 3.0)                          # wall between plenum and board
BLEED = [(139.0, 152.0, 3.4, 10.9), (156.0, 169.0, 3.4, 10.9)]        # holes in that wall for our board, X and Z
JETS = [(14.0, 24.0, 33.2, 37.2), (28.0, 38.0, 33.2, 37.2)]   # over the port cages, Y and Z

# Fan screws, M3 through the whole fan, two per fan. Both rows leave the space between them free around FLANGE_X.
# Inner row: pan heads behind the fans, nuts sunk into the plate. Outer row: sunk heads outside, nuts between the rows.
INNER_SCREW, OUTER_SCREW, NUT_SUNK = 25.0, 30.0, 1.4
NUT, NUT_H, PAN, PAN_H = 5.5, 2.4, 5.6, 2.4   # M3: nut across flats and its height, pan head

PAD = 3.0                                    # solid silicone on the three rests that carry the card's tail
RECESS = (16.5, 1.5)                         # pocket around the reset button: diameter, and X of its floor

COIL = (62.0, -58.0)                         # spare length of the two long fan leads, above the front half of our board

SENSOR = (12.8, -19.2, 33.0)                 # tie point under the front panel's lug, in the warm air on its way out

# Thunderbolt enclosure: OWC Express 1M2 80G, port position scaled from photos.
MODULE = dict(x0=0.7, l=133.0, w=72.0, h=24.0, yc=-119.2, z0=10.6, usb_y=-11.0, usb_z=6.0)

# 12 V: the free end of a short EPS extension, Molex 39-01-2081 or alike, 18.0 x 9.6 x 23.9.
EPS_Y, EPS_Z, EPS = -33.5, 18.8, (23.9, 18.0, 9.6)

# M3 heat-set inserts, 4.0 mm hole: the common 5.7 mm long one, and the 4 mm short one.
M3_HOLE, INSERT, DEPTH, SHORT = 3.4, 4.0, 6.5, 5.2
SCREW_Z = 6.0                                # row of screws along the front, rear and card side
BLOCK_TOP = 9.4                              # top of the blocks that take them
