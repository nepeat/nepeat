# Printing and assembly

## Printing

Every part fits a Creality K2 or Bambu Lab P2S: at most 250 x 250 x 250 mm with a 5 mm brim. Nothing needs the larger K2 Plus. The STL files are already turned the way they print.

**Material: Bambu PC FR for everything.** It deflects at 108 to 113 C under load and is sold as UL 94 V-0 [1][2]. PETG and PLA soften too early to sit near the card.

| Setting | Value |
|---|---|
| Drying | 80 C for 8 h |
| Nozzle, bed | 260-280 C; 100 C on PEI with glue (the data sheet allows 90-110 C) |
| Layers and walls | 0.2 mm; 4 walls; 5 solid layers top and bottom, so the 2 mm floor and lid come out solid |
| Brim | 5 mm on the tray, the lid and both panels |
| Filament | 286 cm3, 338 g if solid. One 1 kg spool |

| Part | Copies | Face on the bed | Supports |
|---|---|---|---|
| `tray` | 1 | underside | none |
| `lid` | 1 | top, upside down | none |
| `front_panel`, `rear_panel` | 1 each | outside | none |
| `fan_plate`, `socket_clamp`, `cable_support` | 1 each | as supplied | none |

"None" counts short bridges, 13 mm at most, as printable. One is longer: 19 mm across the top of the OCuLink opening in `front_panel`, 1.6 mm wide. If it sags, nothing touches it.

**Warping is the main print risk.** The tray and the lid are large, flat and only 2 mm thick. PC FR asks for a 45 to 60 C chamber [1]. The P2S advertises 50 C from its own heat [3]. The K2 has no chamber heater [4]. Print `rear_panel` first as a test, warm the closed printer for 30 minutes, and use the P2S for the tray and the lid if you can.

Bambu's older printers lose an 18 x 28 mm corner at the front left [5]; I found no figure for the P2S. Centred on the bed, no part reaches that corner.

## Hardware

| Item | Count | For |
|---|---|---|
| M3 heat-set insert, 5.7 mm long, 4.0 mm hole | 14 | tray, posts, socket clamp, lid corner |
| M3 heat-set insert, 4.0 mm long, 4.0 mm hole [6] | 12 | board 8, front panel 4 |
| M3 x 6 countersunk | 4 | lid into the front panel 2, `cable_support` 2 |
| M3 x 8 countersunk | 6 | lid into the tray 2, side of the case 4 |
| M3 x 10 countersunk | 6 | front panel 3, rear panel 3 |
| M3 x 25 pan head, with nut | 6 | inner fans, two each |
| M3 x 30 countersunk, with nut | 6 | outer fans, two each |
| M3 x 6 pan head | 5 | board |
| M3 x 8 pan head | 3 | front panel's lugs, through the board |
| M3 x 12 pan head | 2 | socket clamp |
| Noctua NF-A4x20 PWM, the 12 V version | 6 | about $96 [7] |
| EPS 8-pin extension, 8 in | 1 | the shortest common one, for example StarTech EPS8EXT, $9.21 [8]. Check that its wires are 18 AWG or thicker: at 20 A each carries 5 A |
| 12 mm momentary panel button, two 150 mm wires | 1 | reset, to J7 |
| 3 mm LED: two green, one red, 150 mm wires | 3 | J8 pin 1 power, 2 host, 3 fan fault, 4 shared ground. No resistors: the board has them |
| 2N3904 transistor, TO-92, on a two-wire 150 mm lead rated 105 C or more | 1 | temperature sensor, to J9. Base and collector joined to pin 1, emitter to pin 2. Cover the legs with shrink tube |
| JST XH 2-pin plug with contacts [10] | 1 | the sensor's lead |
| Extra-soft silicone foam, 4.8 mm (3/16 in) thick, Rogers BISCO BF-1000, adhesive on one side | one sheet of 300 x 300 mm | duct seals. Do not use a firmer foam or polyurethane, see [Foam](#foam) |
| Solid silicone sheet, 3 mm and 0.5 mm | small piece | rests under the card, socket clamp |
| Rubber feet, 6.4 mm across, 1.9 mm high, 3M SJ5382 [9] | 7 | no higher, or the case gets too tall |
| Thin vinyl or polyester tape, 50 mm wide | 1 m | over and under the fans |
| Cable ties, 2.5 mm | 5 | 12 V wires 1, sensor 1, spare fan leads 1, OCuLink cable 2. Keep spares: these two are cut whenever that cable comes out |

### Cost

About $270 for one case if everything has to be bought, without the card, our board, the 12 V supply and the OCuLink cable. Small parts come in packs that last for several cases.

| Item | Price | Source |
|---|---|---|
| Six fans, $15.95 each | $96 | [7] |
| PC FR, 1 kg | $55, on sale for $33 | [2] |
| BF-1000 foam, 12 x 12 in sheet, 3/16 in, adhesive on one side | $38 | [12]. That shop shows no stock figure. $30 without adhesive |
| Silicone sheet, 3.2 mm, three pieces of 150 x 150 mm | $15 | [13] |
| Inserts, two packs of 100 | $8 and 9 EUR | [14], [6] |
| EPS extension | $9 | [8] |
| Screws, nuts, button, lights, sensor, feet, tape, ties | about $40 | my estimate, not looked up one by one |

## Foam

Every strip is cut from the same 4.8 mm sheet and squeezed to the gap.

| Place | Length x width, mm | Gap |
|---|---|---|
| Edge of the lid's gate, over the heatsink | 97.5 x 4 | 3.0 |
| Pocket in the lid's side wall, beside the heatsink | 22.7 x 4 | 2.85 |
| Lid's inner wall, on the other side of the heatsink | 17.5 x 4 | 2.85 |
| Rib across the tray, under the card; it ends at the low wall | 100.5 x 4 | 3.6 |
| Low wall between card and board, on top | 42.8 x 2.4 | 2.6 |
| Two pins in the lid, over the card's tail | 4.8 x 4.8, two | 2.4 |
| Cable notch in the duct wall | to fit, around the fan leads | |

Cut the lower ends of the two strips beside the heatsink at a slant, so that they slide down past it. If your heatsink is not 14.5 mm high, the foam over it takes about 1 mm either way.

**The foam has to be soft.** BF-1000 needs about 17 kPa to be squeezed by a quarter [15] and about 24 kPa at the 38% used over the heatsink [16]. Together the strips then lift the lid with about 13 N. A medium foam needs 69 kPa for the first quarter alone, four times as much, and pushes the lid up. [check.txt](check.txt) lists the force of each strip.

Put 3 mm solid silicone on the three rests under the card's tail: 12 x 6.4 mm on two of them, 10 x 5.4 mm on the one next to our board. Do not use a thinner sheet: it holds the card at the right height, and it keeps the plastic below its softening point if every fan stops. Solid means not foam.

## Assembly

Unplug everything first. The 12 V input can deliver 20 A. **Never seat or pull the card with 12 V connected.**

1. Press in the inserts. Fit the button and lights to `front_panel`. Stick on the foam and the rests' silicone.
2. Screw the fans on, two screws each, and tighten gently. **All six blow towards the front of the dock.**
   - Inner row: the nuts sit in the pockets on the front of `fan_plate`, and the M3 x 25 pan heads are behind the fans. Longer screws, or screws put in from the front, stop the lid from closing.
   - Outer row: M3 x 30 from outside through `rear_panel`, nuts on the inside.
   - The lead leaves the frame near a corner. Seen from the front, turn the two fans next to our board so that it comes out at the left, high up, and the other four so that it comes out at the right, low down. Pass every lead through the notch in the frame's edge into the space between the two rows [11].
3. Lower our board into the tray. Put in five of its eight screws, all but the three along the front edge. The corner at the rear, next to the card, has no screw; it lies on a plain rest.
4. Tie the temperature sensor under the small tab behind the front panel, next to the card's opening, with its lead pointing to the rear. Slide `front_panel` on from the front until its three lugs lie on the board. Three screws in the front, then the three M3 x 8 pan heads through the lugs and the board. Plug the sensor into J9.
5. Plug the EPS extension into J2. Lead its wires forward, turn them up once, and take them back over J2 to the rear. That turn leaves the lead upside down, so give it half a twist behind J2. Lay the socket end in its cradle, latch side up, flush with the outside. Add 0.5 mm silicone and `socket_clamp`. Tie the wires to the bar in front of it.

   **Check it with a meter before any power:** in the rear socket, the four contacts of the upper row, at the latch, must connect to +12 V on our board, and the four of the lower row to ground. The yellow wires are at the top at both ends.
6. Lay the outer fans' leads into the notch in the duct wall. Slide `rear_panel` on from the rear: three screws in the back, one low on the side.
7. Drop in `fan_plate` with its fans. Lead all six fan leads through the notch in the duct wall and over the 12 V wires. Each reaches with its own 200 mm; Noctua's extensions stay in the box.

   | Fan, counted from our board | Inner row | Outer row |
   |---|---|---|
   | first | J21 | J24 |
   | second | J22 | J25 |
   | third | J23 | J26 |

   Tie the spare length to the low bar behind the board. Plug in the button and the lights. Close the notch with foam. Tape over the bottom of both fan openings.
8. **Card:** hold it flat, 10 mm away from the socket, lower it until the bracket stands in its slot, then slide it into the socket. The bracket's tongue goes into its pocket.
9. Lid: straight down. Four screws in the top, three in the side.
10. Tape over the top of both fan openings. Nothing on top may be higher than 41 mm.
11. Stick on the feet. Screw on `cable_support`. With the 12 V lead unplugged, push in the OCuLink plug, press tab up, until it clicks. Put both ties round the cable and tighten them: through the inner slots for a round cable, through the outer ones for a flat one. The plug must not be pushed up or down.

**Taking the card out:** peel the tape, seven screws, lift the lid, slide the card 10 mm towards the open side, lift.

**Taking the OCuLink cable out:** unplug the 12 V lead, cut both ties, press the tab on top of the plug, pull.

**A card with its own 8-pin plug** cannot be used: our board has no output for it.

**Cleaning:** with the lid off, the fans and the tail end of the fins are open to a brush or compressed air. Hold the rotors still.

## First power-up

1. Run the fans alone. All six must spin, and stopping any one must light the fault light.
2. Hold a strip of tissue at the front: it should blow outwards. At the seams and the tape it should stay still.
3. Log the card's temperature and the air temperature at the rear, at idle and loaded. Compare with [cooling.md](cooling.md).
4. Do the fans-stopped test only while watching, and stop it at 105 C.

## Sources, checked 2026-12-25

1. https://wiki.bambulab.com/filament-acc/abs-asa-pc/4adf3c9827a0475d8777e9b8cfd11fbe.pdf
2. https://us.store.bambulab.com/products/pc-fr
3. https://bambulab.com/en/p2s
4. https://www.creality.com/blog/which-to-buy-k2-series-3d-printers
5. https://wiki.bambulab.com/en/knowledge-sharing/print-volume-limitations
6. https://www.ruthex.de/en/products/ruthex-gewindeeinsatz-m3s-100stuck-rx-m3x4-0-short-messing-gewindebuchsen-fur-3d-druck
7. https://www.amazon.com/clp/B071W93333
8. https://www.startech.com/en-us/products/eps8ext
9. https://multimedia.3m.com/mws/media/175691O/3m-tm-bumpon-tm-protective-products.pdf
10. https://www.jst-mfg.com/product/pdf/eng/eXH.pdf
11. Position of the lead, read from Noctua's drawing of the 5 V version, which has the same frame: https://cdn.noctua.at/media/8d1b5d38/Noctua%20NF-A4x20%205V%20Specification.pdf , page 2
12. https://dcc-hk.com/products/APPROVED-VENDOR-BF100031612AP-Foam-Rubber-Silicone-316In-12-x-12-In-20Y094 , the version without adhesive: https://dcc-hk.com/products/APPROVED-VENDOR-BF10003161212-Foam-Rubber-Silicone-316In-12-x-12-In-20Y093 . Larger pieces, 3 square feet at least, with an account: https://lgstechnologies.com/product/bf-1000-white-188-x-36-x-sf/
13. https://www.amazon.com/MATNIKS-Silicone-Rubber-6x6-Parent/dp/B07Q6MYRDQ
14. https://www.3djake.com/ruthex/threaded-insert-m3-100-pieces
15. https://www.rogerscorp.com/-/media/project/rogerscorp/documents/elastomeric-material-solutions/bisco/english/data-sheets/180-048-bf-1000-extra-soft-cellular-silicone.pdf
16. Rogers' curves for its silicone foams: https://www.stockwell.com/data-sheets/cfd-curves-silicone-foams.pdf
