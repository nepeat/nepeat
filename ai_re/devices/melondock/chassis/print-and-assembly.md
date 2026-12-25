# Printing and assembly

## Printing

Every part fits a Creality K2 or Bambu Lab P2S: at most 250 x 250 x 250 mm with a 5 mm brim. Nothing needs the larger K2 Plus. The STL files are already turned the way they print.

**Material: Bambu PC FR for everything.** It deflects at 108 to 113 C under load and is sold as UL 94 V-0 [1][2]. PETG and PLA soften too early to touch the duct. ASA (92 to 100 C) is too close to 99 C for the parts near the card.

| Setting | Value |
|---|---|
| Drying | 80 C for 8 h |
| Nozzle, bed | 260-280 C; 100 C on PEI with glue (the datasheet allows 90-110 C) |
| Layers and walls | 0.2 mm; 4 walls; 25% infill |
| Brim | 5 mm on `base`, `bay`, `hood`, both panels and `partition` |
| Filament | 895 cm3, 1.06 kg if solid. Buy two spools |

| Part | Copies | Face on the bed | Supports |
|---|---|---|---|
| `base`, `bay` | 1 each | underside | none |
| `port_panel` | 1 | inner face | none |
| `tail_panel` | 1 | outer face | none |
| `hood` | 1 | port end, standing 234 mm tall | two pads, 11 x 11 x 4 mm, under the lugs near the bed |
| `partition` | 1 | card side | none |
| `tail_duct` | 1 | tail wall | none |
| `duct_lid_1slot` | 1 | top, upside down | none |
| `duct_lid_2slot` | only for a two-slot card | top, upside down | none |
| `fan_spacer`, `slot_blank`, `port_plate`, `bracket_clamp` | 1 each | as supplied | none |
| `module_stop` | 4 | side | none |

**Warping is the main print risk.** PC FR asks for a 45 to 60 C chamber [1]. The P2S advertises 50 C from its own heat [3]. The K2 has no chamber heater [4]. Print `fan_spacer` first as a test, warm the closed printer for 30 minutes, and use the P2S for `hood`, `base` and `bay` if you can. If they still lift, print the hood, tail panel and bay in ASA: they stay near 40 C with the fans stopped. ASA burns, though, so that gives up the V-0 rating of the shell.

Bambu's older printers lose an 18 x 28 mm corner at the front left [5]; I found no figure for the P2S. Centre the widest parts towards the back and they clear it.

## Hardware

| Item | Count | For |
|---|---|---|
| M3 heat-set insert, 4.0 mm hole, up to 6 mm long | 43 | all joints |
| M4 heat-set insert, 5.6 mm hole, 8 mm long | 4 | fans |
| M3 x 6 | 6 | board |
| M3 x 8 | 14 | hood sides 6, port plate 4, partition to tail duct 2, duct lid 2 |
| M3 x 10 | 21 | panels to base 6, panels to hood 4, feet of partition and duct 4, port panel to partition 3, bay 4 |
| M3 x 12 | 6 | bracket clamp 2, module stops 4 |
| M3 nut and washer | 4 | module stops |
| M4 x 70 with washer | 4 | both fans and the spacer |
| Arctic P12 Pro PWM | 2 | |
| 12 mm momentary panel button, two wires | 1 | reset, to J7 |
| 3 mm LED: two green, one red | 3 | power, host, fan fault, to J8. No resistors: the board has them |
| Silicone foam strip, 3 x 10 mm | 1 m | duct seals. Not polyurethane: it touches the heatsink |
| Hook-and-loop strap, 20 mm | 2 | Thunderbolt enclosure |
| Rubber feet, 10 mm, at least 4 mm tall | 4 | |
| OCuLink SFF-8611 4i cable, 250 to 500 mm | 1 | see step 3 |

## Assembly

Unplug everything first. The 12 V input can deliver 20 A.

1. Press in the inserts. Fit the button and lights to `port_panel`.
2. Screw both panels to `base`, then the board to its six posts.
3. Plug the OCuLink cable into J1 and lead it down through the opening in the base. It has about 36 mm of height to turn round in, so choose a flat or thin cable that allows a bend of 18 mm radius, or let it curve sideways across the bay.
4. Join `tail_duct` to `partition`: tab into notch, two screws from the fan side. Then fit fan, spacer, fan with the M4 screws. Both fans blow towards the partition.
5. Lower that unit in. Fix it with four screws from under the base and three through the port panel. Plug in both fans.
6. Stick foam on the edge of the duct floor below the card, on the duct wall behind the card's tail, on the gate where it meets the heatsink, and under the lid.
7. Seat the card with its tail in the groove. Fit `slot_blank` beside a one-slot card. Screw down `bracket_clamp`.
8. Lower `duct_lid_1slot`. The gate drops between the rails and presses its foam on the heatsink's roof. It must not cover the square openings in the roof.
9. Put the Thunderbolt enclosure on the ribs in `bay`, USB-C towards the ports. Set the four stops against it and strap it down. Connect the OCuLink cable. Screw the bay to the base from below, then fit `port_plate`.
10. Plug in the 12 V lead and tie it to the anchor bar. Tie the USB-C cable to the tongue on `port_plate`.
11. Lower the hood: six side screws, four through the panels.

**Taking the card out:** hood (10 screws), bracket clamp (2), duct lid (2), then lift straight up.

**Cleaning:** with the hood off, the fans and the tail end of the fins are open to a brush or compressed air. Hold the rotors still.

## First power-up

1. Run the fans alone. Both must spin, and stopping either must light the fault light.
2. Hold a strip of tissue at the ports: it should blow outwards. At the gate and the card's top edge it should stay still.
3. Log card and room temperature at idle, then loaded, at two fan speeds. Compare with [cooling.md](cooling.md).
4. Do the fans-stopped test only while watching, and stop it at 105 C.

## Sources, checked 2026-12-25

1. https://wiki.bambulab.com/filament-acc/abs-asa-pc/4adf3c9827a0475d8777e9b8cfd11fbe.pdf
2. https://us.store.bambulab.com/products/pc-fr
3. https://bambulab.com/en/p2s
4. https://www.creality.com/blog/which-to-buy-k2-series-3d-printers
5. https://wiki.bambulab.com/en/knowledge-sharing/print-volume-limitations
