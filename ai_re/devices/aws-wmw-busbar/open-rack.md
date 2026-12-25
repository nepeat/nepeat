# Comparison with Open Rack

**It mates like the 12 V Open Rack v2 connector. It is not the standard v2 part.** Sizes are in mm, "±" is a 95 % range that includes ± 0.5 % for scale. The scan's scale is unproven until [caliper readings](caliper-checklist.md) arrive. No size was adjusted towards a standard.

![This part, Open Rack v2 at 12 V and Open Rack v3, at the same scale](pictures/comparison.png)

The bars in the picture are 3 mm examples. The bar for this part has not been measured.

## Which version

| Version | Device side | Verdict |
|---|---|---|
| **v3**, 48 V | One slot 6.50 ± 0.20 for one 6 mm blade with both poles; screws 40 apart | **Ruled out.** No scan error turns one 6.5 slot into two 4.5 slots |
| **v2**, 48 V | One slot, screws 40 ± 0.5 apart | **Ruled out**, same reason |
| **v2**, 12 V | One body, two slots 17 ± 0.5 apart, screws 60 ± 0.5 apart | **Matches** |
| **v1**, 12 V | Same bars as v2, but two separate one-slot clips on a plate | Unlikely. No drawing of the v1 plate was found, so it cannot be checked by size |

## Against the v2 drawing, 12 V

Drawing: [Open Rack Standard V2.0](https://www.opencompute.org/documents/openrack-standard-v20-overview/), figures 13 and 14, printed pages 24 and 25. Second reference: [Methode 5301-07830-00104](https://www.methodepowersolutions.com/wp-content/uploads/2020/07/Open_Compute_Project_Connector_Data_Sheet-V2-Verified.pdf), page 2, a v2 connector on sale.

| Feature | This part | v2 drawing | Methode | Fits v2? |
|---|---|---|---|---|
| Slot spacing | 17.03 ± 0.14 | 17 ± 0.5 | 17.0 | yes |
| Screw spacing | 60.06 ± 0.33 | 60 ± 0.5 | 60.0 | yes |
| Screw ÷ slot spacing, free of scale error | 3.527 ± 0.024 | 3.40 to 3.67 | 3.53 | yes |
| Nose tip in front of the flange | 35.54 ± 0.27 | 35.8 max (33.4 + 2.4) | 35.8 | yes, narrowly |
| Side walls in front of the flange | 26.88 ± 0.24 | not printed | 26.8 | same as Methode |
| Slot depth | 22.74 ± 0.17 | not printed | 22.7 | same as Methode |
| Slot floor above the screw pads | 1.75 ± 0.27 | 1.6 ± 0.5 | | yes |
| Rib thickness | 2.83 ± 0.17 | 2.7 ± 0.3 | | yes |
| Rib top above the centre line | 20.53 ± 0.18 | 20.1 ± 0.5 | | yes |
| **Slot width** | **4.47 and 4.53** | not printed, scales to about 3.5 | scales to about 3.7 | **about 1 wider than drawn** |
| **Height over the nose plates** | **26.60 ± 0.24** | not printed, scales to about 22.7; flange and body 24 max | 24.0 | **2.6 taller** |
| Washer diameter | 19.30 ± 0.16 | 20 | | 0.7 smaller |

- **Nose length was first reported as a mismatch. It is not one.** The drawing measures its 33.4 from the screw pads, which stand 2.4 in front of the flange. An earlier comparison measured from the chassis panel instead (34.11). The pads are hidden under the washers here, so the 2.4 is taken from the drawing. From the outside, the washers sit at least 0.61 above the panel, which leaves 33.50 ± 0.4 or less. Both routes agree with 33.4 max within their error, but neither proves it.
- **The slot floor row uses the same 2.4.**
- **The wider slot breaks no printed tolerance.** It could mean a thicker bar or more room for misalignment. The scan cannot say which.
- **The taller nose plates do not stop it from mating with the bars.** The bars run past them vertically.

### The panel opening

This belongs to the chassis, not to the connector.

| Feature | This chassis | v2, figure 14 |
|---|---|---|
| Opening width | 37.83 ± 0.26 | 40 ± 0.2 |
| Notch height | 8.07 ± 0.25 | 8.2 ± 0.25 |
| Notch width | 7.6 ± 0.6, one side hidden | 9.7 ± 0.2 |

The narrower opening leaves about 3.2 of play on each side of the 31.40 wide body.

## Would it work in an Open Rack v2 rack?

**Probably, mechanically. Not tested.** A v2 bar pair is two 3 mm bars with 14 ± 0.25 between them. The part between the slots is 12.53 ± 0.16 wide, so it goes between the bars. The fingers rest 2.1 apart, so a 3 mm bar would press them open by about 0.45 on each side. Contact force, current rating and polarity are unknown.

## Who might have made it

**Unknown.** From pictures alone, the Amphenol BarKlip BK200 I/O looks closest.

| Maker's part | Similar | Different or unknown |
|---|---|---|
| [Amphenol BarKlip BK200 I/O](https://my.avnet.com/wcm/connect/eda219f2-6f81-4ffb-b615-0909309da816/Amphenol-ICC-BarKlip-BK200-EN-Datasheet.pdf?CACHE=NONE&CVID=oMwen2m&ContentCache=NONE&MOD=AJPERES) | Tapered nose, plain side walls. "14 fully independent cantilevered beams"; this part has 14 fingers per slot. 17 ± 0.25 bar pitch | No drawing with sizes found. The picture is too small to count fingers: 7 or 8 in a row |
| Methode 5301-07830-00104 | Slot spacing, screw spacing and depths agree within 0.3 | Blunter 45° nose, stepped side walls, 24.0 tall |
| [TE 2820303-2](https://www.farnell.com/datasheets/2000273.pdf) | Two slots, centre nose | Solid nose; no drawing could be read |

A maker's mark on the back or on the cable would settle this. It is on the [checklist](caliper-checklist.md).
