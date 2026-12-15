# thunderwire renders

Every picture here is written by `./run render` from the files that would go to the fab and the printer:
the routed KiCad board, the two enclosure halves, and a few stand-in props. Nothing is retouched.

- [The board](#the-board)
- [The assembled unit](#the-assembled-unit)
- [With cables plugged in](#with-cables-plugged-in)
- [What is real and what is a stand-in](#what-is-real-and-what-is-a-stand-in)

## The board

53 x 28.5 mm, six layers, parts on both sides. KiCad's own ray tracer, straight from `hw/thunderwire.kicad_pcb`.

**Top.** USB-C on the left, the ASM2464PD bridge (bare die on a green substrate), the L-FW643E-2 FireWire
controller (the black 7 mm BGA next to it), the 1394b socket on the right. The silkscreen line along the bottom edge is the bonus. The two pale parts at
the ends are the side-view status LEDs: one on the USB-C tongue at the lower left, one beside the socket at the
upper right, its lens over the edge of the board.

![board, top](docs/renders/board_top.png)

**Bottom.** The four buck converters along the lower edge, the boost cell for cable power at the upper left, bypass
capacitors under both BGAs, and the fifteen test pads in a row along the top, each with its name.

![board, bottom](docs/renders/board_bottom.png)

**Three-quarter view.**

![board, three-quarter view](docs/renders/board_iso.png)

## The assembled unit

54.2 x 32.4 x 17.2 mm. Lid and base meet at the top face of the board. Blender Cycles from here on.

**USB-C end.** The one opening for the receptacle, and above it the threaded hole for a locking cable's screw:
on the port's centre line, 6.8 mm above its centre. The low extension of the opening to the right of the receptacle
is where the port LED sits, on the board's tongue.

![assembled, USB-C end](docs/renders/assembled_usbc_end.png)

**FireWire end.** The small window to the right of the socket is the status LED's (green: FireWire side powered;
orange: cable-power fault). Nothing is lit in these pictures.

![assembled, FireWire end](docs/renders/assembled_fw_end.png)

**From above.** Vent slots over the bridge chip's heatsink, and a paw print.

![assembled, from above](docs/renders/assembled_top.png)

**Exploded.** Lid, board with the 10 x 10 x 6 mm heatsink on the bridge, base.

![exploded](docs/renders/exploded.png)

**Lid off.** The board sitting in the base.

![board in the base, lid off](docs/renders/open_board_in_bottom.png)

## With cables plugged in

A Thunderbolt cable with a single locking screw on the left, a FireWire 800 cable on the right.

**From the USB-C side.** The screw passes over the plug and into the lid.

![cables, USB-C side](docs/renders/cables_usbc_side.png)

**From the FireWire side.**

![cables, FireWire side](docs/renders/cables_fw_side.png)

**From above.**

![cables, from above](docs/renders/cables_top.png)

## What is real and what is a stand-in

| In the pictures | Where it comes from |
|---|---|
| Board, tracks, pads, silkscreen | the routed board, exported by KiCad |
| Passives, SOIC / SOT / QFN parts | KiCad library models |
| ASM2464PD, FW643E, both connectors, the TPD4S1394, the eight ESD diodes, the boost converter, the two status LEDs | plain bodies drawn from datasheet outlines in `case/shell.py`; the library has no model for them |
| Lid and base | the printable solids in `case/out/`, the same files a slicer gets |
| Heatsink | a generic 10 x 10 x 6 mm stick-on part, not on the BOM |
| Cable plugs | props. The USB-C plug is drawn just inside the largest overmold the Type-C specification allows (12.35 x 6.5 mm), with the screw where the locking-connector specification puts it; the FireWire plug is a typical 9-pin overmold. Neither is a model of a particular product |

The colours are arbitrary. The solder mask in the Blender pictures is lighter than in KiCad's because the two
renderers shade the same export differently.

To make them again: `./run render` (about three minutes; `TW_SAMPLES=32` for a quick pass,
`TW_SHOTS=exploded,cables_top` for some of them).
