# melondock chassis

A printed 1U case for a BlueField DPU dock. It sits on an ordinary rack shelf and holds the card, our board and six 40 mm fans. The computer connects through one OCuLink port on the front, directly or through a separate Thunderbolt to OCuLink adapter.

![Dock from the front](renders/hero.jpg)

**Status: designed and checked in CAD, never printed.** It fits revision C of our board, and every part of its routed layout was checked against the case. Measure the card's heatsink before printing, see below. The case for revision B, with a USB4 controller on the board, is on the branch `melondock-rev-b-case`.

| | Size | Limit |
|---|---|---|
| Width | 191 mm | 430 |
| Depth | 249 mm | 250 |
| Height | 39.5 mm, and 41 over the fans | 40, and 41 over the fans |

**With the support for the OCuLink cable the dock is 290 mm deep:** 249 mm of case and 41 mm in front of it. It does not fit completely on a 270.5 mm deep shelf; the support hangs over the front edge. The steel tab on the card's own bracket reaches 7.4 mm in front of the case, and plugs and cables at both ends come on top.

![On a 1U shelf with equipment above and below](renders/rack.jpg)

## Verdict on cooling

Estimates for a Dell 0JNDCM BlueField-2 with 25 C air at the rear of the dock and six Noctua NF-A4x20 PWM at full speed. The range is the 10th to 90th percentile.

| Load | All fans running | One fan stopped |
|---|---|---|
| Idle, 24 W | 48 C (44-52) | 50 C |
| Loaded, 42 W | 65 C (59-72) | 68 C |

- **The 40-50 C goal is just met at idle and missed under load.** The card warns at 105 C, so 65 C is safe, just warmer than asked. Louder fans do not close the gap.
- **Noise: about 23 dB(A), on Noctua's own figure for one fan plus the sum for six.** I found no independent test, and two rows close together may add a few dB.
- **There is no reserve.** The fans already run at full speed.
- **The air behind a rack counts one for one.** At 35 C there, a loaded card reaches about 75 C.
- **BlueField-3 at full slot power is not solved:** about 136 C at 75 W. At 35 W it is about 77 C, with wide error.
- **With every fan stopped, the card overheats and should shut itself down at 115 C.** The printed parts hold on paper, but only with 3 mm silicone pads under the card's tail.

Method, uncertainty and the fans-stopped case: [cooling.md](cooling.md). Raw output: [cooling.txt](cooling.txt).

## How the air moves

Cold air enters at the rear through two rows of fans and reaches the card's tail. Foam closes the ways over, beside and under the heatsink, so most of the air has to pass between its fins. It leaves at the front, above and beside the ports. Two slots send some air over the port cages. Two holes send some past our board to the grille above the OCuLink port. Nothing depends on the top, the bottom or the sides.

![Cut at half height, seen from above](renders/cutaway.jpg)

## Parts

![Lid off](renders/open.jpg)

![Exploded view](renders/exploded.jpg)

| Part | Job |
|---|---|
| `tray` | Floor under the card and our board; seat for the card's bracket; walls around the fans; cradle for the 12 V socket |
| `front_panel` | Ports, OCuLink, grille, lights and the reset button, sunk into a pocket so that brushing past it does not cut the power. Three lugs lie on our board and share its screws |
| `rear_panel` | Carries the outer fans |
| `lid` | Closes the air path, and holds the card in place |
| `fan_plate` | Carries the inner fans and drops into two grooves |
| `socket_clamp` | Holds the 12 V socket, so a pull on the lead goes into the case and not into our board |
| `cable_support` | Shelf under the OCuLink plug, with two cable ties that hold the cable |

Print files: [print/stl](print/stl) and [print/step.zip](print/step.zip). Print settings, hardware list and assembly: [print-and-assembly.md](print-and-assembly.md).

![Our board, with the five screws that hold only the board](renders/board.jpg)

![Front](renders/ports.jpg)

![Rear, with the 12 V lead plugged in](renders/rear.jpg)

**OCuLink cable.** Use one with straight plugs and the latch's press tab on top. Look at a drawing or a picture of the plug before buying.

![OCuLink cable plugged in and tied down](renders/inlet.jpg)

- The opening takes the largest housing the standard allows for an external cable, 17 x 7.5 x 25 mm with a 7.75 mm flex relief [1].
- The press tab may rise 1.3 mm above a housing of 7.5 mm, no more, or it does not pass the opening.
- It may sit anywhere along the housing. The grille above the port is 3.6 mm further in than the front, so a fingertip reaches to 0.7 mm from the start of the housing. SFF-8611 asks for a release within the first 10 mm only on internal cables (table 5-3). For external ones it sets no limit (table 5-5) [1].
- Plugs with the latch on the underside exist too, for example Amphenol's "reverse active latch" [3]. The support covers that side, so they do not fit this case.
- Two ties hold the cable down on the support, round or flat, up to 7 mm thick. A pull goes into the front panel and from there through the lugs' screws into the tray, not into the receptacle.
- **Leave this cable in, and connect and disconnect at the computer's end.** Amphenol rates its receptacle for 50 matings at least [4]. Removing the cable means unplugging the 12 V first and cutting the two ties.

**12 V input.** The rear socket takes a PC supply's **EPS plug, also sold as CPU 12 V**, and nothing else; the panel says so. A graphics card's PCIe plug looks much the same but is wired differently.

**Service.** Unplug the 12 V lead and slide the dock off the shelf first. **Never seat or pull the card with 12 V connected:** the slot is live whenever the dock has power.

- 12 V lead: unplugs at the rear with the case closed.
- Card: peel the tape over the fans, seven screws, lid off, slide the card 10 mm away from the socket, lift it out.
- Outer fans: four screws and the one that joins the lid to the rear panel. They come off with the panel. Inner fans: lift out with the lid off.

## Changing it

Needs `uv`, and Blender 5.3 for the pictures (`nix run nixpkgs#blender`).

- `params.py` holds the dimensions. `board-interface.json` comes from the board and moves the screw posts, the socket, the OCuLink opening and the connectors.
- `uv run chassis.py` writes the print files. `uv run check.py` checks outside size, printed size, wall thickness, collisions, card removal, assembly order, cable lengths, foam and openings, and writes [check.txt](check.txt). With the board's STEP file as argument it also checks every part of the real layout, and that all eight screw holes are drilled. `uv run cooling.py` redoes the estimate.
- Pictures: `uv run render/export.py MESH [board.glb]`, then `blender -b -P render/scene.py -- MESH RAW`, then `uv run render/finish.py RAW MESH renders`.
- The board's STEP and GLB files are too big to keep here. They come from `kicad-cli pcb export step` and `glb`, with the origin at the board's bracket-end corner next to the card. The GLB includes copper, solder mask and lettering. Without a GLB the pictures show the board as plain blocks and say so.

## Not settled yet

- **Fan speed.** The fans run at full speed until a curve is written once through J11. That curve needs measurements first: how the sensor behind the front panel follows the card's own temperature is unknown.

## Measure before printing

These are estimates or scaled from pictures. One straight-down photo of each side of the card, with a ruler in it, would settle most of them.

| What | Used | Where from |
|---|---|---|
| Two tabs on the card's lower edge | x 0 to 15.4 and 33 to 41.3 mm, down to 4.5 mm above the edge of the contacts | NVIDIA's drawing [5], +/- 1 mm; both show in the photo [2] |
| Two steel ears of the bracket, under the card | 13.4 mm long, y 5.9 to 13 and 96.6 to 103.7 mm | same drawing; their thickness is my worst case |
| USB header at the tail | x 157.8 to 165, y 65.2 to 69.9 mm; 6 mm high is a guess | same drawing and photo |
| Bare spots for the lid's two pins and the three rests | within 3 to 5 mm of the tail edge | same drawing and photo |
| Heatsink outline | x 43 to 132 mm from the port end | one photo of the same part number [2], +/- 5 mm |
| Heatsink roof | 14.5 mm above the card; the foam takes 1 mm either way | same photo |
| Bracket face to card edge | 1.4 mm | estimate |

## Only a printed, running unit can prove

- card temperature and noise, including the hum of two fan rows
- that the foam seals, and that the air really crosses the fins
- temperature of the plastic and our board with the fans stopped
- that the card, plugs and cables fit: they are models here, not measured samples
- that the large flat PC FR parts print without lifting
- how hard the clamp holds the 12 V socket, and the ties the OCuLink cable
- whether the latch is easy to press: the finger in the check is a simple shape, 17 mm wide and 13 mm thick
- fire behaviour. The V-0 rating belongs to the filament maker's samples, not to these parts

## Sources, checked 2026-12-25

1. SFF-8611, tables 5-3 and 5-5: https://members.snia.org/document/dl/27937
2. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
3. https://studylib.net/doc/27813163/oculink-ca-tech-datasheet
4. https://cdn.amphenol-cs.com/media/wysiwyg/files/documentation/datasheet/inputoutput/io_oculink.pdf
5. NVIDIA BlueField-2 Ethernet DPU user guide, page 29, for the MBF2H532C: https://docs.nvidia.com/nvidia-bluefield-2-ethernet-dpu-user-guide.pdf . x runs from the card's bracket edge, y up from the edge of the contacts
