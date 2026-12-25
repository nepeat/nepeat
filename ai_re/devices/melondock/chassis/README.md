# melondock chassis

A printed 1U case for a BlueField DPU in a Thunderbolt dock. It sits on an ordinary rack shelf and holds the card, our board, six 40 mm fans and a bought Thunderbolt 5 NVMe enclosure.

**Status: designed and checked in CAD, never printed. Do not print it yet.** The Thunderbolt controller is moving onto our own board, so the bought enclosure, its tray and lid, the front opening for it and the OCuLink cable will go. Everything here still describes the version with the enclosure.

The pictures use the chassis CAD and the 3D model of the routed board. The card, fans, enclosure and cables are simplified bodies. The pictures are older than the current fan screws, fan leads and sunk reset button.

![Dock from the front](renders/hero.jpg)

| | Size | Limit |
|---|---|---|
| Width | 266 mm | 430 |
| Depth | 249 mm | 250 |
| Height | 39.5 mm, and 41 over the fans | 40, and 41 over the fans |

The steel tab on the card's own bracket reaches 7.4 mm further forward. So do the network plugs, and the small tongue under the USB-C plug, which can be left off.

![On a 1U shelf with equipment above and below](renders/rack.jpg)

## Verdict on cooling

Estimates for a Dell 0JNDCM BlueField-2 with 25 C air at the rear of the dock and six Noctua NF-A4x20 PWM at full speed. The range is the 10th to 90th percentile.

| Load | All fans running | One fan stopped |
|---|---|---|
| Idle, 24 W | 48 C (44-51) | 49 C |
| Loaded, 42 W | 65 C (58-71) | 67 C |

- **The 40-50 C goal is met at idle and missed under load.** The card warns at 105 C, so 65 C is safe, just warmer than asked. Louder fans do not close the gap.
- **Noise: about 23 dB(A), on Noctua's own figure for one fan plus the sum for six.** I found no independent test, and two rows close together may add a few dB.
- **There is no reserve.** The fans already run at full speed.
- **The air behind a rack counts one for one.** At 35 C there, a loaded card reaches about 75 C.
- **BlueField-3 at full slot power is not solved:** about 133 C at 75 W. At 35 W it is about 75 C, with wide error.
- **With every fan stopped, the card overheats and should shut itself down at 115 C.** The printed parts hold on paper, but only with 3 mm silicone pads under the card's tail.

Method, uncertainty and the fans-stopped case: [cooling.md](cooling.md). Raw output: [cooling.txt](cooling.txt).

## How the air moves

Cold air enters at the rear through two rows of fans and reaches the card's tail. Foam closes the ways over, beside and under the heatsink, so most of the air has to pass between its fins. It leaves at the front, above and beside the ports. Two slots send some air over the port cages. Two holes send some past our board and the Thunderbolt enclosure. Nothing depends on the top, the bottom or the sides.

![Cut at half height, seen from above](renders/cutaway.jpg)

## Parts

![Lids off](renders/open.jpg)

![Exploded view](renders/exploded.jpg)

| Part | Job |
|---|---|
| `tray_card` | Floor under the card and our board; seat for the card's bracket; walls around the fans; cradle for the 12 V socket |
| `tray_tb` | Floor under the Thunderbolt enclosure and the OCuLink cable's loops |
| `front_panel`, `rear_panel` | One piece each. They hold the two trays together. The front has the reset button, sunk into a pocket so that brushing past it does not cut the power, the lights and the tie point for the temperature sensor. The rear carries the outer fans |
| `lid_card` | Closes the air path, and holds the card in place |
| `lid_tb` | Lid over the enclosure |
| `fan_plate` | Carries the inner fans and drops into two grooves |
| `socket_clamp` | Holds the 12 V socket, so a pull on the lead goes into the case and not into our board |
| `usb_rest` | Tongue under the USB-C plug, with slots for a cable tie |

![Our board, with its six screws](renders/board.jpg)

![Front](renders/ports.jpg)

![Rear, with the 12 V lead plugged in](renders/rear.jpg)

Print files: [print/stl](print/stl) and [print/step.zip](print/step.zip). Print settings, hardware list and assembly: [print-and-assembly.md](print-and-assembly.md).

**Service.** Slide the dock off the shelf first.

- 12 V lead: unplugs at the rear with the case closed.
- Card: peel the tape over the fans, seven screws, lid off, slide the card 10 mm away from the socket, lift it out.
- Outer fans: five screws and the one that joins the lid to the rear panel. They come off with the panel. Inner fans: lift out with the card's lid off.

## Changing it

Needs `uv`, and Blender 5.3 for the pictures (`nix run nixpkgs#blender`).

- `params.py` holds the dimensions. `board-interface.json` comes from the board and moves the screw posts, the socket and the connectors.
- `uv run chassis.py` writes the print files. `uv run check.py` checks outside size, printed size, wall thickness, collisions, card removal, assembly order, cable bends and openings, and writes [check.txt](check.txt). With the board's STEP file as argument it also checks every part of the real layout; the saved result was made that way. `uv run cooling.py` redoes the estimate.
- Pictures: `uv run render/export.py MESH [board.glb]`, then `blender -b -P render/scene.py -- MESH RAW`, then `uv run render/finish.py RAW MESH renders`.
- The board's STEP and GLB files are too big to keep here. They come from `kicad-cli pcb export step` and `glb`, with the origin at the board's bracket-end corner next to the card. The GLB includes copper, solder mask and lettering. Without a GLB the pictures show the board as plain blocks and say so.

## Not settled yet

- **Our board** is routed but has never been built. This case fits revision A, `board-interface.json` 1.0. Version 1.1 moves nothing; it corrects J1's plug and marks J3 as not fitted. The CAD still keeps room for J3's plug.
- **Fan speed.** The fans run at full speed until a curve is written once through J11. That curve needs measurements first: how the sensor behind the front panel follows the card's own temperature is unknown.
- **OCuLink cable.** Drawn as a round 0.5 m cable in one U-turn and one full loop, tightest bend 30 mm. That is the one minimum a cable maker states [1], so there is no margin, and J1's plug really starts about 3 mm further back than drawn. Left as it is, because the cable is going away. A flat ribbon would have to be folded instead; not tried.

## Measure before printing

These are estimates or scaled from pictures.

| What | Used | Where from |
|---|---|---|
| Heatsink outline | x 43 to 132 mm from the port end | one photo of the same part number [2], +/- 5 mm |
| Heatsink roof | 14.5 mm above the card; the foam takes about 1 mm either way | same photo |
| Bracket face to card edge | 1.4 mm | estimate |
| Enclosure body | 133 x 72 x 24 mm | listed for the OWC Express 1M2 80G [3] |
| Its USB-C port | 11 mm off centre, 6 mm above the bottom | scaled from OWC's photos [4] |
| How the OCuLink cable leaves the enclosure | in the middle of the back, 14 mm above its bottom | assumption, no sample. The enclosure's cover may have to be cut or left off |

## Only a printed, running unit can prove

- card temperature and noise, including the hum of two fan rows
- that the foam seals, and that the air really crosses the fins
- temperature of the plastic, our board and the enclosure with the fans stopped
- that the card, plugs and cables fit: they are models here, not measured samples
- that the large flat PC FR parts print without lifting
- how hard the clamp holds the 12 V socket
- fire behaviour. The V-0 rating belongs to the filament maker's samples, not to these parts

## Sources, checked 2026-12-25

1. https://www.minisascables.com/cab-8611i4-8611i4_oculink-sff-8611-4i-to-oculink-sff-8611-4i-cable-straight-to-straight
2. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
3. https://ssd-tester.com/owc_express_1m2_80g.html and https://www.accutechdata.com/Products?sku=OWCUS4V2EXP1M2
4. https://www.owc.com/solutions/express-1m2-80g
