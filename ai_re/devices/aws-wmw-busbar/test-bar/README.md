# Bench bus bar for one device

Two copper strips in a printed block that plug into the 12 V connector of one device and take their power from a bench or server supply.

**This is a design. Nothing has been printed, built or powered.** Sizes are in mm.

![Closed, open, seated on the connector, and the view into the socket](pictures/test-bar.png)

*The + and - tags in the picture are only an example.*

| | |
|---|---|
| Current limit | **60 A continuous, with an 80 A fuse.** Not for 100 A or more. See [Heat](#heat) |
| Bar into the connector | 18.0, set by a stop. Amphenol allows 14.85 to 20.10 |
| Bars | 3.0 x 30, 14.0 apart, 17.0 between centres |
| Block | 108 x 170 x 42, feet included. Fits a 220 x 220 bed |
| Force when plugging in | 80 N at most, from Amphenol's specification |
| **Unknown: the device's polarity** | The sources disagree. Use a meter. See [Bring-up](#bring-up) |
| **Unknown: the device's maximum current** | Read its label. If it needs more than 60 A, do not use this |
| Unproven: the size of the connector | The model comes from one scan, good to about 1 %. Print the [fit test](#1-print-the-fit-test) first |

## How it works

- **The strips point at the connector end first.** So 30 wide stock covers all seven fingers (20.7), and the strips run straight back to the cables. Only a saw, a drill and a file are needed.
- **The step at the back of the socket is the stop.** It meets the tips of the connector's side walls, and Amphenol measures the depth from those same tips. The depth therefore depends on one drilled hole, not on the scan.
- **One plastic pin through both strips takes the push and pull.** It lies in the split between the two halves, so it cannot fall out. It carries no current.
- **Copper, lug and steel are the only things under the M8 bolts.** No plastic is clamped, so no joint can loosen because plastic creeps.
- **The two bolts are 40 apart along the block, with a printed wall between them.** With the lid on, no metal of either pole can be reached except through the socket.
- **The socket surrounds the connector and ends 2 past the strips.** A dropped tool cannot bridge them while plugged in. A finger can still reach in when it is unplugged, so fit the cap.
- **The tags drop into the lid from inside.** Either tag fits either pole. They can only be swapped with the lid off.

## Copper

Buy **3.0 mm metric** strip. 1/8 inch is 3.18, which is thicker than the 3.0 ± 0.1 the connector takes.

![Cut list](pictures/copper.png)

| Bar | Length | Pin hole, from the mating end | Bolt hole, from the mating end |
|---|---|---|---|
| A, short | 80 | 38 | 65 |
| B, long | 120 | 38 | 105 |

- All four holes are 8.5, on the middle line, 15 from each edge. One 230 strip gives both bars.
- **The 38 matters most: keep it within 0.5.** An error there changes the depth by the same amount. Clamp the two bars together with the mating ends level and drill that hole through both.
- File a 0.5 to 1 chamfer on both faces of the mating end, and remove every burr. Then polish the first 20 with 400 grit. Amphenol asks for Ra 1.6 or better.
- Amphenol also asks for silver over nickel plating. Bare copper is a compromise for a bench. It tarnishes, so clean it before each session and expect more resistance than 0.20 mOhm.

## Parts and prices

Prices in US dollars, seen on the linked pages on **2027-01-01**, without tax or shipping. Shipping for the eBay supply was 6.75. Packs are counted in full.

| Part | Needed | Seller | Price |
|---|---|---|---|
| **Holder and copper** | | | |
| Copper strip 3 x 30 x 230, C110 | 1 | [uxcell, Amazon](https://www.amazon.com/uxcell-Copper-Sheets-Repairs-Electrical/dp/B0FSCQ29G5) | 13.89 |
| PETG, 1 kg. About 460 g with the fit test | 1 | [Polymaker](https://shop.polymaker.com/products/petg) | 19.99 |
| *or ABS, 1 kg* | | [Polymaker](https://shop.polymaker.com/products/polylite-abs) | *18.99* |
| M8 x 25 bolt, nut, flat and lock washer, stainless, 10 sets | 2 sets | [Amazon](https://www.amazon.com/dp/B08XZP9DCN) | 8.59 |
| M4 x 35 socket screws, 10 | 7 | [RC4WD](https://store.rc4wd.com/Steel-Socket-Head-Cap-Screws-M4-x-35mm-10_p_3375.html) | 4.99 |
| M4 nuts, 50 | 7 | [Imperial](https://www.imperialsupplies.com/item/9215945) | 1.11 |
| M4 washers, 0.05 each | 7 | [Bolt Depot](https://boltdepot.com/Product-Details?product=4514) | 0.35 |
| **Cable and fuse** | | | |
| Lugs, 2 AWG, 5/16 inch (M8), 10 | 2, and 2 at the supply | [Selterm](https://selterm.com/products/2-awg-5-16-stud-tinned-copper-battery-cable-ends-wire-lugs-marine-grade-md0256p) | 19.25 |
| Lugs, 2 AWG, #10 (M5), 10, for the fuse holder | 2 | [Selterm, Amazon](https://www.amazon.com/SELTERM-Battery-Electrical-Terminal-Connectors/dp/B09CGXDXLG) | 23.32 |
| Cable, 2 AWG welding, red, 3.26 per foot | 4 ft | [ProWire](https://prowireandcable.com/2-awg-welding-cable-red/) | 13.04 |
| Cable, 2 AWG welding, black, 3.18 per foot | 4 ft | [ProWire](https://prowireandcable.com/2-awg-welding-cable-black/) | 12.72 |
| MIDI fuse 80 A, Littelfuse 0498080.M | 1, plus spares | [DigiKey](https://www.digikey.com/en/products/detail/littelfuse-inc/0498080-M/553451) | 2.91 |
| In-line MIDI fuse holder, 04980921GXM5 | 1 | [Newark](https://www.newark.com/littelfuse/04980921gxm5/fuse-holder-inline-200a-32v/dp/63T7798) | 9.83 |
| **Supply, one of these** | | | |
| Used HP 1200 W supply with breakout board and 6 cables. One unit, or best offer | 1 | [eBay](https://www.ebay.com/itm/168952085468) | 48.00 |
| &nbsp;&nbsp;Bus bar pair for the [joint](supply.md), 250 A, 4 studs and 6 screws each | 1 pair | [MOFEEZ, Amazon](https://amazon.com/clp/B09J23SRCW) | 19.99 |
| &nbsp;&nbsp;Ring terminals, 12-10 AWG, #8, 25 | 12 | [Pacer, Peak Gear](https://peakgearco.com/products/pacer-12-10-awg-heat-shrink-ring-terminal-8-stud-size-25-pack-te10-8r-25) | 23.97 |
| &nbsp;&nbsp;Power cord, C13, 14 AWG, 6 ft. The kit has none | 1 | [CDW](https://cdw.com/product/tripp-lite-heavy-duty-computer-power-extension-cord-5-15p-c13-14awg-15a-6ft/1740988) | 12.99 |
| New Mean Well RSP-1500-12, 125 A, adjustable 10 to 13.5 V. Tariff included | 1 | [TRC](https://trcelectronics.com/products/mean-well-rsp-1500-12) | 488.16 |
| **Optional** | | | |
| V-0 filament instead of PETG: Prusament PETG V0, 1 kg | 1 | [Prusa](https://www.prusa3d.com/product/prusament-petg-v0-natural-1kg/) | 46.74 |
| Hydraulic crimper, if you cannot borrow one | 1 | [TEMCo TH0006](https://temcoindustrial.com/hydraulic-cable-lug-crimper-th0006-v2-0-5-us-ton-12-awg-to-00-2-0-electrical-terminal-cable-wire-tool-kit-with-18-die-sets) | 134.10 |
| DC clamp meter, UNI-T UT210E, 100 A. Strongly advised with the HP supply | 1 | [eBay](https://ebay.com/itm/385051500245) | 45.99 |
| M8 spring washers, DIN 6796, better than the split ones in the kit | 2 | small pack: price not found | |
| 4 screws, M5, for the bench. Heat shrink. 2 cable ties | | not priced | |

| Total | |
|---|---|
| Holder and copper only | **$48.92** |
| With cable, fuse, the used server supply and its joint | **$234.94** |
| With cable, fuse and the new adjustable supply | **$618.15** |

**Before buying a supply:**

- **The eBay unit reads 12.7 V without load**, according to its seller. That is 0.2 V above AWS's own 12.5 V shelves and 0.1 V above the Open Rack v2 range. Whether the device accepts it is unknown. See [supply.md](supply.md#what-127-v-means).
- **2 AWG does not fit a server breakout board.** Its six small cables go to a pair of bus bars first. See [supply.md](supply.md#the-joint).
- **On a 120 V outlet the HP supply is rated for 75 A, so the 80 A fuse may never blow.** Watch the current yourself.
- **The terminals of the RSP-1500-12 were not checked** against these lugs. At full load it draws 17 A from a 115 V outlet.
- **Neither is a supply for the first test.** Neither has a current limit you can turn down. Use a small bench supply for that.

## Print

| File | Count | Note |
|---|---|---|
| [fit-gauge.stl](stl/fit-gauge.stl) | 1 | Print first |
| [fit-strip.stl](stl/fit-strip.stl) | 2 | Print first. Plastic stand-ins for the copper |
| [base.stl](stl/base.stl), [lid.stl](stl/lid.stl) | 1 each | 211 g and 193 g |
| [pin.stl](stl/pin.stl) | 1 | 100 % infill, and it must lie flat as supplied |
| [cap.stl](stl/cap.stl) | 1 | |
| [tag-plus.stl](stl/tag-plus.stl), [tag-minus.stl](stl/tag-minus.stl) | 1 each | A second colour helps |

All files are already turned the right way up and need no supports. Use 0.2 layers, 4 walls and 100 % infill.

### PETG or ABS

The holder fits either. **Keep the 60 A limit with both**, because the contacts, joints and cable do not improve with the plastic.

| | PETG | ABS |
|---|---|---|
| Softens under load, 0.45 MPa | 68 °C ([Prusament](https://prusament.com/wp-content/uploads/2022/10/PETG_Prusament_TDS_2021_10_EN.pdf)) | 100 °C ([PolyLite](https://polymaker.com/wp-content/uploads/lana-downloads/TDS_Polymaker_PolyLite-ABS_V5.6_2025-12-30_EN.pdf)) |
| Stop when the copper reaches | 55 °C | 75 °C |
| Creep | Starts to matter well below 68 °C | Less at the same temperature |
| Shrinkage, typical | 0.2 to 0.4 % | 0.5 to 0.8 %. The block also tends to warp |
| Burning | **Not flame rated** | **Not flame rated.** Burns readily with thick smoke |
| Printing indoors | Little smell | Gives off styrene and fine particles. Use a closed printer that vents outdoors |

**Plain PETG and plain ABS can both catch fire from a bad joint.** Use a V-0 filament if this will run unattended or for long: Prusament PETG V0 is [UL listed as V-0](https://iq.ul.com/ul/cert.aspx?ULID=104636411) from 0.75 thick, for its own printers and settings. It softens at 68 °C too, so the 60 A limit stays.

## Assembly

### 1. Print the fit test

1. Measure the gauge between the outer faces of its two bar slots. It should read **20.4**. Divide 20.4 by your reading and scale the slicer in X and Y by that. Expect about 1.006 for ABS. Print the gauge again if the change is more than 0.3 %.
2. Lay the two plastic strips and the pin in the gauge. They should drop in without force.
3. **With the device unplugged from everything**, push the gauge onto its connector. It must slide on by hand until the step meets the connector's side walls.
4. Hold it seated and measure from the bench to the gauge's underside. That is how far to raise the block. If the gauge sits lower than the device, raise the device instead.

If it binds, stop and note where. Do not file the connector.

### 2. Build

1. Cut, drill and polish the copper. Try both bars in the gauge.
2. Crimp the lugs and cover the barrels with heat shrink.
3. Bolt each lug to the **outer** face of its bar, with the cable pointing away from the mating end. Order: bolt head, flat washer, copper, lug, flat washer, lock washer, nut. The head is on the inner side. Tighten to about 15 Nm, dry. [Accu](https://www.accu.co.uk/p/387-stainless-steel-fasteners-recommended-tightening-torques) gives 25 as the most for stainless M8.
4. Put the pin through both bars, then lower everything into the base together. The bar ends stand 18.0 past the step. **Measure it: 17 to 19 is good.**
5. Press the cables into the toothed grooves. Put a cable tie tight around each one just inside the block, so that a pull lands on the tie and not on the lug.
6. Push M4 nuts into the side slots. Leave the lid off until the polarity is known.
7. Fix the block to the bench or a plate with four M5 screws. The slots allow 3 of sideways movement. Plug the device in first, then tighten, so that the block does not push the connector sideways.

## Bring-up

**Never plug in or unplug with the supply on.** The connector is rated for 50 matings.

1. **Find the device's polarity. Do not guess it from the slot.**
   - Trace the red and black wires from the connector to the board, and read the board's own + and - markings.
   - Check with a meter that each slot really connects to that marking.
   - Do not use the chassis to find the negative slot. The Open Rack documents contradict each other about it.
   - Seen from behind the device with the connector's rib up, **bar A is in the left slot**. Open Rack v2 puts positive there, but a second device of the same owner looks wired the other way round. See [../open-rack.md](../open-rack.md).
2. Drop the tags into the lid to match, screw the lid on, and mark both cables. The fuse goes in the **positive** cable, close to the supply.
3. Without the device: check for no continuity between the bars. Then switch the supply on, and check voltage **and sign** at the socket against the tags. Switch off and wait for zero volts.
4. Plug the device in until it stops. Connect a **bench supply limited to 1 A**, set to 12.2 V. Raise the limit in small steps. If the voltage stays near zero, switch off: that is a short or reversed polarity.
5. Measure the large supply at the socket before the device is plugged in, and compare it with the [voltage table](supply.md#what-127-v-means). Then change to it, with the fuse fitted. Run 15 minutes each at about 20, 40 and 60 A, if the device can draw that much.
6. Tape a thermocouple to each bolt before closing the lid and lead its wire out beside the cable. **Stop at 55 °C with PETG, or 75 °C with ABS.** One pole much hotter than the other means a bad joint or contact.

A server supply can trip, or keep feeding a fault, without blowing the fuse. Stay with it while it runs.

## Heat

From [heat.py](heat.py). **An estimate, not a test.**

| Current | Both bars | Both lug joints | Both contacts | Total | 2 AWG, per metre | Rise of the copper | Rise if contacts are twice as bad |
|---|---|---|---|---|---|---|---|
| 50 A | 0.08 W | 0.25 W | 1.0 W | **1.3 W** | 1.4 W | 11 K | 16 K |
| **60 A** | 0.12 W | 0.36 W | 1.4 W | **1.9 W** | 2.1 W | 16 K | **24 K** |
| 100 A | 0.34 W | 1.00 W | 4.0 W | **5.3 W** | 5.7 W | 43 K | 66 K |
| 150 A | 0.76 W | 2.25 W | 9.0 W | **12.0 W** | 12.9 W | 98 K | 148 K |

- **The strips are not the problem: 13 and 21 microohm.** The contacts make about three quarters of the heat.
- **60 A** keeps the copper at 46 to 54 °C in a 30 °C room, below the 68 °C where PETG softens. It is also 75 % of the 80 A fuse.
- **100 A** could reach 73 to 96 °C. That is too hot for PETG and has no margin in ABS.
- At 60 A the bars, joints and contacts lose 32 mV, and 101 mV with one metre of cable each way.

Assumed: 0.20 mOhm per contact (Amphenol's maximum, on silver plating), 0.05 mOhm per lug joint, still air at 8 W/m²K, plastic at 0.2 W/mK, copper at 50 °C, and no heat leaving through the device.

## Fit check

[check_fit.py](check_fit.py) compares the holder with [the connector model](../cad/README.md). **No collisions** in 25 positions:

- seated, in the middle and at ± 0.55 sideways and up or down
- seated, with the connector 1 % smaller and 1 % larger
- on the way in, 3 to 25 before the stop, at ± 0.55

| Smallest distance, seated | |
|---|---|
| Nose plates to the block behind them | 1.8 |
| Socket to washers / screw heads / panel | 4.6 / 9.5 / 5.5 |
| Copper to panel | 7.5 |
| Bolt and lug A to bolt and lug B, with a wall between | 10.1 |

- Revision A of the guide allows ± 2.97 misalignment. That is the connector floating in its panel, not play in this socket, so line the block up before tightening it.
- The fingers are left out of the check, because the bars are meant to push them aside.
- Only the modelled part of the rear panel was checked. Anything else that sticks out more than 25 near the connector may hit the block.

## Sources

| What | Where |
|---|---|
| Bar size, pitch, chamfer, plating, mating depth | [GS-20-0451 revision A](https://cdn.amphenol-cs.com/media/wysiwyg/files/documentation/gs-20-0451.pdf), 2020. An older draft gives 20.10 as the *minimum* depth. Do not use it |
| Mating force, contact resistance | [GS-12-1222 revision A](https://www.amphenol-cs.com/media/wysiwyg/files/documentation/gs-12-1222.pdf), 2025. It names 10129052, the sister of 10130664 |
| Connector shape | [../measurements.csv](../measurements.csv) |

## Change it

    uv run test_bar.py     # writes stl/ and test-bar.step
    uv run check_fit.py    # fails if anything collides
    uv run heat.py
    uv run render.py

The sizes are at the top of [test_bar.py](test_bar.py). Set `CABLE` if your cable is not 12.0 thick.
