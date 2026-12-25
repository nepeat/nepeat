# melondock chassis

A printed case for a BlueField DPU in a Thunderbolt dock: the card, our board, two quiet fans, and a bought Thunderbolt 5 NVMe enclosure in a bay underneath. Outside size 234 x 150 x 199 mm, plus the bracket shelf and cable tongue at the port side.

**Status: designed and checked in CAD, never printed.** The pictures use the real chassis CAD. Until the board is finished they show a placeholder built from its interface file, and say so.

![Assembled dock](renders/hero.jpg)

## Verdict on cooling

Estimates for a Dell 0JNDCM BlueField-2 in a 25 C room with two Arctic P12 Pro fans. The range is the 10th to 90th percentile.

| Load | 19 dB(A), 1300 rpm | 28 dB(A), 1800 rpm | 43 dB(A), 3000 rpm |
|---|---|---|---|
| Idle, 24 W | 47 C (43-51) | 44 C (40-47) | 41 C (38-44) |
| Loaded, 42 W | 64 C (57-71) | 58 C (52-64) | 53 C (47-59) |

- **The 40-50 C goal is met at idle, with quiet fans. Under load it is probably missed at any speed.** The card warns at 105 C, so 58-64 C is safe, just warmer than asked.
- **Two fans, one behind the other.** At equal noise they are only 2 to 4 C better than one. The real reason is that one can stop: the loaded figure then rises from 64 to about 73 C at 1300 rpm, and speeding the other up to 1800 rpm brings it back to about 63 C.
- **BlueField-3 at full power is not solved.** A 75 W single-slot card is estimated at 78 C or more, and a 150 W card at about 91 C, both at full speed and with wide error. Treat those lids as fit-ready, not cooling-ready.

Method, uncertainty and the fans-stopped case: [cooling.md](cooling.md). Raw output: [cooling.txt](cooling.txt).

## How the air moves

The 0JNDCM's heatsink is closed on top and its fins run along the card, so air blown at its face would hit a lid. The fans fill a sealed plenum that opens only at the card's tail. Air passes the voltage regulators, runs through the fins, and leaves at the ports and the top grille. A 14 mm jet sends room air onto the port cages, and a slot sends some down over the board's power parts and into the enclosure bay.

![Section through the dock at mid height](renders/cutaway.jpg)

## Parts

![Port side](renders/ports.jpg)

![Exploded view](renders/exploded.jpg)

| Part | Job |
|---|---|
| `base` | Carries the board on six posts; 12 V cable anchor; opening for the OCuLink cable |
| `port_panel`, `bracket_clamp`, `slot_blank` | Hold the card's bracket; reset button; power, host and fan-fault lights |
| `tail_panel` | 12 V entry and vents |
| `partition`, `fan_spacer` | Hold the fans and separate cold air from warm |
| `tail_duct` | Seals the card's tail and holds it in a groove, so the slot does not carry the card |
| `duct_lid_1slot` | Closes the duct over a one-slot card. Its gate rests on the heatsink's roof |
| `duct_lid_2slot` | The same for a two-slot card, with a notch for an 8-pin cable |
| `hood` | Outer shell |
| `bay`, `port_plate`, `module_stop` | Hold the Thunderbolt enclosure and its USB-C cable |

Print files: [print/stl](print/stl) and [print/step.zip](print/step.zip). Print settings, hardware list and assembly: [print-and-assembly.md](print-and-assembly.md).

## Changing it

Needs `uv`, and Blender 5.3 for the pictures (`nix run nixpkgs#blender`).

- `params.py` holds the dimensions. `board-interface.json` comes from the board and moves the posts, cable anchor and openings.
- `uv run chassis.py` writes the print files. `uv run check.py` checks printed size, wall thickness, collisions, card removal and assembly order, and writes [check.txt](check.txt). `uv run cooling.py` redoes the estimate.
- Pictures: `uv run render/export.py MESH [board.glb]`, then `blender -b -P render/scene.py -- MESH RAW`, then `uv run render/finish.py RAW MESH renders`.

## Measure before printing

These are estimates or scaled from pictures.

| What | Used | Where from |
|---|---|---|
| Heatsink outline and roof height | x 43 to 132 mm from the port end, roof up to 14.5 mm above the card | one photo of the same part number [1], +/- 5 mm |
| Bracket face to card edge; height of the seated card | 1.4 mm; 3.0 mm above the board | estimate |
| Enclosure body | 133 x 72 x 24 mm | listed for the OWC Express 1M2 80G [2] |
| Its USB-C port | 11 mm off centre, 6 mm above the bottom | scaled from OWC's photos [3] |
| How the OCuLink cable leaves the enclosure | nothing assumed; its lid must stay off or be cut, or use a flat ribbon adapter | no sample |

The bay takes enclosures 50 to 80 mm wide and up to about 29 mm tall. A different USB-C position needs only a new `port_plate`.

## Only a printed, running unit can prove

- card temperature and noise, including the hum of two fans in series
- that the foam seals, and that the air really crosses the fins
- temperature of the plastic, the board and the enclosure with the fans stopped and the card still running
- that the card, plugs and cables fit: the card and enclosure here are models, not measured samples
- that large PC FR parts print flat without a heated chamber
- fire behaviour. The V-0 rating belongs to the filament maker's samples, not to these parts

## Sources, checked 2026-12-25

1. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
2. https://ssd-tester.com/owc_express_1m2_80g.html and https://www.accutechdata.com/Products?sku=OWCUS4V2EXP1M2
3. https://www.owc.com/solutions/express-1m2-80g
