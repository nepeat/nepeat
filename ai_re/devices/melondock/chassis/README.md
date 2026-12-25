# melondock chassis

A printed 1U case for a BlueField DPU in a Thunderbolt dock. It sits on an ordinary rack shelf and holds the card, our board with its own USB4 controller, and six 40 mm fans.

**Status: designed and checked in CAD, never printed.** It fits revision B of our board as planned in `board-interface.json` 2.0-draft. That board is placed but not routed, so do not print yet. Pictures follow once the board is final.

| | Size | Limit |
|---|---|---|
| Width | 191 mm | 430 |
| Depth | 249 mm | 250 |
| Height | 39.5 mm, and 41 over the fans | 40, and 41 over the fans |

In front of the case, the steel tab on the card's own bracket reaches 7.4 mm further, and the support for the USB-C cable 38 mm. The network plugs stick out too.

## Verdict on cooling

Estimates for a Dell 0JNDCM BlueField-2 with 25 C air at the rear of the dock and six Noctua NF-A4x20 PWM at full speed. The range is the 10th to 90th percentile.

| Load | All fans running | One fan stopped |
|---|---|---|
| Idle, 24 W | 49 C (45-53) | 51 C |
| Loaded, 42 W | 67 C (60-73) | 70 C |

- **The 40-50 C goal is just met at idle and missed under load.** The card warns at 105 C, so 67 C is safe, just warmer than asked. Louder fans do not close the gap.
- **The USB4 controller needs a stick-on heatsink [1].** With it I expect 61 C (56-66) on top of the chip under load. If its board took no heat at all, it would be 77 C (71-82). The board's designer asks for 85 C at most.
- **Noise: about 23 dB(A), on Noctua's own figure for one fan plus the sum for six.** I found no independent test, and two rows close together may add a few dB.
- **There is no reserve.** The fans already run at full speed.
- **The air behind a rack counts one for one.** At 35 C there, a loaded card reaches about 77 C.
- **BlueField-3 at full slot power is not solved:** about 143 C at 75 W. At 35 W it is about 80 C, with wide error.
- **With every fan stopped, the card overheats and should shut itself down at 115 C.** The printed parts hold on paper, but only with 3 mm silicone pads under the card's tail. The USB4 controller may pass its limit too.

Method, uncertainty and the fans-stopped case: [cooling.md](cooling.md). Raw output: [cooling.txt](cooling.txt).

## How the air moves

Cold air enters at the rear through two rows of fans and reaches the card's tail. Foam closes the ways over, beside and under the heatsink, so most of the air has to pass between its fins. It leaves at the front, above and beside the ports. Two slots send some air over the port cages. Three holes send some past our board to the grille above the USB-C port, and the USB4 controller sits right behind that grille. Nothing depends on the top, the bottom or the sides.

## Parts

| Part | Job |
|---|---|
| `tray` | Floor under the card and our board; seat for the card's bracket; walls around the fans; cradle for the 12 V socket |
| `front_panel` | Ports, USB-C, grille, lights and the reset button, sunk into a pocket so that brushing past it does not cut the power. Three lugs lie on our board and share its screws |
| `rear_panel` | Carries the outer fans |
| `lid` | Closes the air path, and holds the card in place |
| `fan_plate` | Carries the inner fans and drops into two grooves |
| `socket_clamp` | Holds the 12 V socket, so a pull on the lead goes into the case and not into our board |
| `usb_support` | Shelf under the USB-C plug, with a groove and two cable ties that hold the cable |

Print files: [print/stl](print/stl) and [print/step.zip](print/step.zip). Print settings, hardware list and assembly: [print-and-assembly.md](print-and-assembly.md).

**USB-C cable.** The opening takes a plug housing of up to 14 x 8.5 mm, 32 mm long. The USB specification stops at 12.35 x 6.5 mm [3], and a Thunderbolt 4 cable from StarTech is drawn 27 mm long [4]. The ties hold the cable, so a pull goes into the front panel and from there through the lugs' screws into the tray, not into the receptacle.

**Service.** Slide the dock off the shelf first.

- 12 V lead: unplugs at the rear with the case closed.
- Card: peel the tape over the fans, seven screws, lid off, slide the card 10 mm away from the socket, lift it out.
- Outer fans: four screws and the one that joins the lid to the rear panel. They come off with the panel. Inner fans: lift out with the lid off.

## Changing it

Needs `uv`, and Blender 5.3 for the pictures (`nix run nixpkgs#blender`).

- `params.py` holds the dimensions. `board-interface.json` comes from the board and moves the screw posts, the socket, the USB-C opening and the connectors.
- `uv run chassis.py` writes the print files. `uv run check.py` checks outside size, printed size, wall thickness, collisions, card removal, assembly order, cable lengths and openings, and writes [check.txt](check.txt). With the board's STEP file as argument it also checks every part of the real layout. `uv run cooling.py` redoes the estimate.
- Pictures: `uv run render/export.py MESH [board.glb]`, then `blender -b -P render/scene.py -- MESH RAW`, then `uv run render/finish.py RAW MESH renders`.
- The board's STEP and GLB files are too big to keep here. They come from `kicad-cli pcb export step` and `glb`, with the origin at the board's bracket-end corner next to the card. The GLB includes copper, solder mask and lettering. Without a GLB the pictures show the board as plain blocks and say so.

## Not settled yet

- **Our board** is a placement plan. Connectors and holes may still move, and [check.txt](check.txt) was made with plain blocks instead of the real layout.
- **Fan speed.** The fans run at full speed until a curve is written once through J11. That curve needs measurements first: how the sensor behind the front panel follows the card's own temperature is unknown.

## Measure before printing

These are estimates or scaled from pictures.

| What | Used | Where from |
|---|---|---|
| Heatsink outline | x 43 to 132 mm from the port end | one photo of the same part number [2], +/- 5 mm |
| Heatsink roof | 14.5 mm above the card; the foam takes about 1 mm either way | same photo |
| Bracket face to card edge | 1.4 mm | estimate |

## Only a printed, running unit can prove

- card and USB4 controller temperature, and noise, including the hum of two fan rows
- that the foam seals, and that the air really crosses the fins
- temperature of the plastic and our board with the fans stopped
- that the card, plugs and cables fit: they are models here, not measured samples
- that the large flat PC FR parts print without lifting
- how hard the clamp holds the 12 V socket, and the ties the USB-C cable
- fire behaviour. The V-0 rating belongs to the filament maker's samples, not to these parts

## Sources, checked 2026-12-25

1. Heatsink for the USB4 controller, CTS BDN12-5CB/A01: https://www.ctscorp.com/Files/DataSheets/Passives/Heatsinks/CTS-BDN-Heatsink-Datasheet.pdf
2. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
3. https://www.usb.org/sites/default/files/USB%20Type-C%20Spec%20R2.0%20-%20August%202019.pdf , figure 3-11
4. https://media.startech.com/downloads/image/A40G2MB-TB4-CABLE_Diagram.pdf
