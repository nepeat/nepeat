# thunderwire card renders

Every picture here is written by `./run render` from the files that would go to the fab and the printer:
the routed KiCad board, the two enclosure parts, and a few stand-in props. Nothing is retouched.

- [The board](#the-board)
- [The card](#the-card)
- [In a laptop](#in-a-laptop)
- [What is real and what is a stand-in](#what-is-real-and-what-is-a-stand-in)

## The board

48.8 x 27.2 mm, 0.8 mm, six layers, parts on both sides. KiCad's own ray tracer, straight from
`hw/thunderwire.kicad_pcb`.

**Top.** The USB-C plug on its tongue at the left, the ASM2464PD bridge (bare die on a green substrate),
the L-FW643E-2 FireWire controller (the black BGA next to it), the 1394b socket on the right. The flash is
the SOIC above the two chips; the input eFuse is in the lower left corner. The yellow squares on the two
ears beside the plug are the lands its shell is soldered to by hand; the two round pads above them,
`CC` and `VCN`, are for a USB-PD analyser. The narrow part of the outline is what sits inside the card
body, the wider part is in the lump.

![board, top](docs/renders/board_top.png)

**Bottom.** Seen from below, so the plug is on the right. The four buck converters along the lower edge,
the boost cell for cable power at the upper left, bypass capacitors under both BGAs, the fifteen
test pads in three rows, each with its name, and the cable marker U6 in the corner above the plug.

![board, bottom](docs/renders/board_bottom.png)

**Three-quarter view.**

![board, three-quarter view](docs/renders/board_iso.png)

## The card

Card body 32 x 30 x 6.8 mm, lump 19.7 x 30 x 13.4 mm. Tray in grey, lid in teal. Blender Cycles from
here on.

**Plug end.** The fixed plug, and on either side of the body the rails and latch pockets that the bay
holds the card by.

![the card, plug end](docs/renders/assembled_plug_end.png)

**FireWire end.** The 9-pin socket in the end wall of the lump. The parting line between tray and lid
runs at the top face of the board.

![the card, FireWire end](docs/renders/assembled_fw_end.png)

**From below.** The face that stays outside the laptop: the ceramic plate under the bridge, flush with
the floor, and the counterbore for the one screw in the lump.

![the card, from below](docs/renders/assembled_underside.png)

**Exploded.** Lid, board, tray, gap filler (drawn as the block it forms in the window), plate.

![exploded](docs/renders/exploded.png)

**Lid off.** The board in the tray.

![board in the tray, lid off](docs/renders/open_board_in_bottom.png)

**With a FireWire 800 cable.**

![the card with a cable](docs/renders/cable_fw.png)

## In a laptop

The card in a bay on the right-hand side of a laptop, the lump standing out past the edge.

**Cable plugged in.** The device at the other end of the cable is a cat.

![in a laptop, cable plugged in](docs/renders/in_laptop_cable.png)

**No cable.**

![in a laptop, no cable](docs/renders/in_laptop_no_cable.png)

## What is real and what is a stand-in

| In the pictures | Where it comes from |
|---|---|
| Board, tracks, pads, silkscreen | the routed board, exported by KiCad |
| Passives, SOIC / SOT / QFN parts | KiCad library models |
| ASM2464PD, FW643E, the plug, the socket, the TPD4S1394, the eight ESD diodes, the boost converter | plain bodies drawn from datasheet outlines in `case/shell.py`; the library has no model for them |
| Tray and lid | the printable solids in `case/out/`, the same files a slicer gets |
| Plate and gap filler | props at the sizes given in `case/out/report.txt`; neither is on the board's BOM |
| FireWire cable and plug | props |
| Laptop | a generic block model built in `render/render.py` with a bay the size of the card; not a model of any real machine, and not a fit check |
| Cat | built from spheres, cones and a torus in `render/render.py`. No FireWire port has been found on the real one |

Colours are arbitrary. The pictures are a few hundredths of a millimetre off in one place: KiCad exports
the board 0.76 mm thick (copper and laminate, without the solder mask that the shell's 0.80 mm
includes), so the plug sits that much lower in them than in the shell's own checks.
