# Comparison with Open Rack

**It is very likely a catalogue connector for Open Rack v2 at 12 V: Amphenol's BarKlip BK200 I/O.** An earlier version of this page said it was not the standard part. That rested on two sizes, and only the height over the nose plates is still unexplained. Sizes are in mm, "±" is a 95 % range that includes ± 0.5 % for scale. The scan's scale is unproven until [caliper readings](caliper-checklist.md) arrive. No size was adjusted towards a standard.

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
- **The wider slot breaks no printed tolerance, and Amphenol draws it almost as wide.** Its side view scales to about 4.2, for a 3 mm bar. See [below](#amphenols-side-view-against-the-scan).
- **The taller nose plates are not evidence against a catalogue part.** 24.0 is Methode's size, and Amphenol's is unknown. They do not stop it from mating with the bars, which run past them vertically.

### The panel opening

This belongs to the chassis, not to the connector.

| Feature | This chassis | v2, figure 14 |
|---|---|---|
| Opening width | 37.83 ± 0.26 | 40 ± 0.2 |
| Notch height | 8.07 ± 0.25 | 8.2 ± 0.25 |
| Notch width | 7.6 ± 0.6, one side hidden | 9.7 ± 0.2 |

Amphenol's guide recommends the same opening as v2. The narrower one here is the chassis maker's choice. It leaves about 3.2 of play on each side of the 31.40 wide body.

## Would it work in an Open Rack v2 rack?

**Probably, mechanically. Not tested.** A v2 bar pair is two 3 mm bars with 14 ± 0.25 between them. The part between the slots is 12.53 ± 0.16 wide, so it goes between the bars. The fingers rest 2.1 apart, so a 3 mm bar would press them open by about 0.45 on each side. Amphenol sells the BK200 for exactly this bar pair.

**Check polarity with a meter first.** It may be the reverse of Open Rack v2. See [Polarity](#polarity).

## Who made it

**Very likely Amphenol, as the BarKlip BK200 I/O, part family 10130664.** Not proved: the scanned unit has shown no label.

| Evidence | How good is it? |
|---|---|
| A label on the back of a connector reads "Amphenol FCI", "10130664-3A0250LF", "SN: C24022502196" | Read from the owner's photo. It is in **another device**, a green-fronted switch whose maker is not identified |
| That connector is the "same wmw" one | nepeat's statement. The two were not measured against each other |
| Amphenol's side view agrees with the scan | Strong. Eleven sizes, compared below |
| 10130664-* is the BK200 I/O | Printed in the [datasheet](https://my.avnet.com/wcm/connect/eda219f2-6f81-4ffb-b615-0909309da816/Amphenol-ICC-BarKlip-BK200-EN-Datasheet.pdf?CACHE=NONE&CVID=oMwen2m&ContentCache=NONE&MOD=AJPERES) |
| 10130664-3A0250LF is a regular Amphenol number | Listed in change notice [PCN 21-142](https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/5335/PCN-21142.pdf), December 2021, which moved the silver plating to another plant |

### What Amphenol says about it

| Property | Value | Source |
|---|---|---|
| Standard | "Fully Compliant with 12V OCP V2 Open Rack Specification" | [Presentation](https://quadrep.com.sg/wp-content/uploads/2026/08/barklip-product-presentation.pdf), page 10 |
| Voltage, current | 12 V, up to 200 A per contact with a 30 °C rise in still air | Datasheet |
| Bars | 3.00 ± 0.10 thick, 17 ± 0.25 apart | Datasheet |
| Contacts | "14 independent conducting beams"; this part has 14 fingers per slot | Datasheet |
| Life | 50 mating cycles | Datasheet |
| Mating depth | **14.85 minimum, 20.10 maximum** | Guide GS-20-0451, [revision A, 2020](https://cdn.amphenol-cs.com/media/wysiwyg/files/documentation/gs-20-0451.pdf) |
| Bar misalignment | ± 2.97 | Guide, revision A |
| Sparks | Spark marks at the contact entrance do no harm: that area is made to be "first make / last break" | Guide, both revisions |

- **An older copy of the guide says otherwise.** [Revision 2, 2017](https://my.avnet.com/wcm/connect/6ceb1d41-fc29-4821-97b6-a7cf356e0299/Amphenol-ICC-BarKlip-BK200-EN-EV-Application-Specification.pdf?MOD=AJPERES&ContentCache=NONE&CACHE=NONE&CVID=nCOa6VO), is marked preliminary. It gives 20.10 as the *minimum* depth and ± 0.55 as the largest misalignment. Use revision A. Its text was read through a web reader, without its figures.
- **The spark note is not permission to plug in under load.**
- **The guide shows 10129052 and 10134195, not 10130664.** The presentation lists the BK200 I/O as 10129052-*, the datasheet as 10130664-*. How these numbers differ was not found.

### Amphenol's side view against the scan

The figures on page 5 of guide revision 2 print only one size, so the rest were scaled from the pixels. The ruler is the 17 bar pitch. It gives 3.0 for the bar, as specified, and 20.2 for the one printed size, 20.10. Scaled sizes are good to about ± 0.2.

| Feature | Amphenol's figure, scaled | Scan |
|---|---|---|
| Slot width | 4.2 | 4.47 and 4.53 |
| Centre part between the slots | 12.8 | 12.53 |
| Slot depth | 22.7 | 22.73 and 22.74 |
| Width at the base | 31.5 | 31.40 |
| Nose tip past the side walls | 8.7 | 8.66 |
| Nose tip in front of the flange | 35.7 | 35.54 |
| Side walls in front of the flange | 27.0 | 26.88 |
| Rib thickness | 2.8 | 2.83 |
| Front contact point, below the wall tips | 5.4 | 5.43 |
| Rear contact point, below the wall tips | 11.8 | 11.70 |
| Gap between fingers at the rear point | 1.8 | 2.13 and 2.11 |

**The fingers touch the bar at the same two depths in both.** That is a detail of the design, not of the Open Rack standard.

### Still open: the height over the nose plates

**No drawing of 10130664 was found.** Amphenol's site, distributors and CAD libraries were searched on 2027-01-01. The side view does not show this height, and the pictures are too small or hide the lower plate. The scan says 26.60 ± 0.24, and a caliper reading of 26.4, probably at the same place, supports it.

### Other makers

| Maker's part | Similar | Different or unknown |
|---|---|---|
| Methode 5301-07830-00104 | Slot spacing, screw spacing and depths agree within 0.3 | Blunter 45° nose, stepped side walls, 24.0 tall |
| [TE 2820303-2](https://www.farnell.com/datasheets/2000273.pdf) | Two slots, centre nose | Solid nose; no drawing could be read |

## Polarity

**Unknown for the scanned unit, and the sources conflict. Use a meter before connecting anything.** All rows are seen from behind the device, looking at the nose.

| Source | Left slot | Right slot | Rib |
|---|---|---|---|
| Open Rack v2, figure 13 | positive, red | return, black | up |
| Second device, owner's photo of the open chassis | black | red | not recorded |
| Amphenol presentation, page 10, left picture | black | red | up |
| Amphenol presentation, page 10, right picture | red | black | up |

- **The second device looks reversed against Open Rack v2, if its rib points up.** That is a reading of one photo, by wire colour only. Nothing was metered.
- **The part family does not settle it.** Amphenol's two BK200 pictures show opposite orders, so the wiring seems to depend on the exact part number.
- **Neither bar may touch the rack frame in Open Rack v2** (section 3.1), and the bars carry 12.2 ± 0.4 V. But section 8.3.3 of the same document ties the shelf's 12 V return to the shelf frame. So do not use the frame to work out which bar is negative.
