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
X0, X1, Y0, Y1 = -4.0, 245.0, -83.0, 108.0
TRAY_X1, RIM_X = 240.0, 236.0
WALL_Y = Y0 + 2.2                            # inside of the tray's wall beside our board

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
HOLES = [(bx(x), by(y)) for x, y in IFACE["mounting_holes"]["xy_mm"].values()]
FRONT_HOLES = [(x, y) for x, y in HOLES if x < 10 and y < -22]      # shared with the front panel's lugs
REST = [(bx(163), by(5))]                    # plain support under the corner that has no screw

CON = {c["ref"]: c for c in IFACE["connectors"]}
_j = IFACE["oculink"]
PORT = (bx(_j["shell_front_x_mm"]), by(_j["centre_y_mm"]), BOARD_TOP + _j["plug_centre_line_above_board_mm"])      # OCuLink: middle of the receptacle's face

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
SINK_Y = (5.85, 103.35)
SINK_TOP = CARD_HIGH + 14.5                  # from one photo, +/- 1 or more
RESTS = [(165.6, 5.6, 15.8), (164.6, 47.0, 59.0), (164.6, 88.0, 100.0)]        # under the card's tail, on bare card: X from, Y
PIN_X, PIN_Y, PIN_W = (165.9, 170.7), (10.7, 53.5), 4.8                       # the lid's pins, on bare card above two of the rests
LIP = [(16.0, 48.6), (76.3, 88.4)]           # behind the bracket's lower edge; clear of its two ears and the RJ45's pins while the card slides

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

# Gate at the heatsink's tail end. Strips of one silicone foam, 4.8 (3/16 in) thick, fill what is left.
GATE_X = (128.0, 132.0)
SIDE_Y = (0.6, 3.0)                          # wall between plenum and board
FOAM_T = 4.8
GATE_Z = SINK_TOP + 3.0                      # lower edge of the lid's gate
RIB_Z = CARD_LOW - 3.6                       # top of the tray's rib under the card
LOW_WALL = (CARD_LOW - 0.4, CARD_HIGH + 0.6)                 # gap between the tray's and the lid's half of that wall
LID_WALL, POCKET = 105.5, 0.85               # inside of the lid's side wall, and the pocket for its strip
PIN_GAP = 2.4
BLEED = [(139.0, 152.0, 3.4, 10.9), (156.0, 169.0, 3.4, 10.9)]        # holes in that wall for our board, X and Z
JETS = [(14.0, 24.0, 33.2, 37.2), (28.0, 38.0, 33.2, 37.2)]   # over the port cages, Y and Z

# Fan screws, M3 through the whole fan, two per fan. Both rows leave the space between them free around FLANGE_X.
# Inner row: pan heads behind the fans, nuts sunk into the plate. Outer row: sunk heads outside, nuts between the rows.
INNER_SCREW, OUTER_SCREW, NUT_SUNK = 25.0, 30.0, 1.4
NUT, NUT_H, PAN, PAN_H = 5.5, 2.4, 5.6, 2.4   # M3: nut across flats and its height, pan head

PAD = 3.0                                    # solid silicone on the three rests that carry the card's tail
RECESS = (16.5, 1.5)                         # pocket around the reset button: diameter, and X of its floor

SENSOR = (12.8, -19.2, 33.0)                 # tie point under the front panel's lug, in the warm air on its way out

# OCuLink plug. SFF-8611, table 5-5: an external cable's housing is 17.0 x 7.5 x 25 at most and reaches at most 2.6 below
# the middle of the shell, with a flex relief 7.75 long behind it. The table sets no limit for the latch's press tab.
PLUG, PLUG_LOW, RELIEF = (17.0, 7.5, 25.0), 2.6, 7.75
SEAT = 1.8                                   # seated housing in front of the receptacle's face: 5.95 of snout, 4.15 deep
PORT_HOLE = (18.6, PORT[2] - 3.2, PORT[2] + 6.2)       # opening for the housing: width, and Z
FINGER = (PORT[2] + 2.4, PORT[2] + 11.7, -0.4)         # recess for the finger on the latch: Z, and X of its floor
SHELF, SHELF_Z = 41.0, 1.2                   # the cable's support: how far it reaches forward, and its underside
SHELF_TOP = PORT[2] - PLUG_LOW - 0.3
TIE_X = (32.0, 37.5)                         # two cable ties through the support, from the front panel
TIE_SLOTS = ((3.6, 5.0), (7.9, 9.3))         # for a round cable and for a flat one, from the middle
LUG_T = 2.5                                  # front panel's lugs on our board

# 12 V: the free end of a short EPS extension, Molex 39-01-2081 or alike, 18.0 x 9.6 x 23.9.
EPS_Y, EPS_Z, EPS = -33.5, 18.8, (23.9, 18.0, 9.6)
TWIST = (142.0, 208.0)                       # X where the lead's half twist begins and ends

# M3 heat-set inserts, 4.0 mm hole: the common 5.7 mm long one, and the 4 mm short one.
M3_HOLE, INSERT, DEPTH, SHORT = 3.4, 4.0, 6.5, 5.2
SCREW_Z = 6.0                                # row of screws along the front, rear and card side
BLOCK_TOP = 9.4                              # top of the blocks that take them
