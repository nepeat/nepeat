# AWS "WMW" 12 V bus bar connector

The connector on the back of a 1U-high AWS chassis that grips the rack's 12 V bus bars. Measured from a 3D scan, modelled in CAD, and compared with Open Rack.

![Model in its panel, with two example bars, and seen from the rack](pictures/model.png)

## Status

- **It is very likely a catalogue part: Amphenol's BarKlip BK200 I/O, a 12 V connector for Open Rack v2.** If so, it is not an AWS design. A label on what nepeat calls the same connector, in another device, reads Amphenol FCI 10130664-3A0250LF. Amphenol's own side view also agrees with the scan within about 0.35 mm. The scanned unit has shown no label. See [open-rack.md](open-rack.md#who-made-it).
- **One size is still unexplained.** The nose plates are 26.6 tall, against 24.0 on Methode's v2 part. No drawing of 10130664 was found, so Amphenol's own height is unknown.
- **Open Rack v3 is ruled out.** v3 has one 6.5 mm slot for one blade. This part has two slots, 17.03 mm apart.
- **All sizes come from one scan whose scale is unproven.** Three caliper readings settle that: [caliper-checklist.md](caliper-checklist.md). They have not been taken. Five other readings exist. They show no large scale error, but they [cannot set the scale](measurements.md#caliper-readings).
- **The CAD model follows the scan:** 95 % of the visible housing is within 0.13 mm. Good for a cover, a guide or a dummy bar, not for a part that carries current. See [cad/README.md](cad/README.md).
- **Nothing has been powered or plugged into a bar.** Polarity is not metered, and [the evidence conflicts](open-rack.md#polarity). Amphenol rates the BK200 family at up to 200 A per contact; this unit's wires may allow less.

| File | Contents |
|---|---|
| [open-rack.md](open-rack.md) | Comparison with Open Rack v1, v2 and v3, and with makers' parts |
| [measurements.md](measurements.md) | Main sizes, caliper readings, the two independent measurements compared, what the scan cannot show |
| [measurements.csv](measurements.csv) | All 79 rows with uncertainty; the CAD model reads this file |
| [caliper-checklist.md](caliper-checklist.md) | What to measure by hand, with pictures |
| [cad/](cad/README.md) | Parametric source, STEP, STL, and the check against the scan |
| [test-bar/](test-bar/README.md) | Design for a printed bench bus bar that powers one device. Not built yet |
| [scan/](scan/README.md) | Cropped mesh, and how to get raw data out of Creality Scan |
| [aws-rack-power.md](aws-rack-power.md) | What is public about AWS's 12 V and 52 V racks |

## The three questions

1. **Is it similar to Open Rack v1, v2 or v3?** Yes, to v2 at 12 V, and it is very likely a part sold for v2. v1 uses the same bars, but its connector is two separate clips on a plate, not one body. v3 is a different system.
2. **Is the scan's resolution enough to tell?** Yes. Telling the standards apart needs ± 0.5 mm, and the slot spacing is known to ± 0.14 mm. It is not enough to copy the contacts: they are missing from the mesh.
3. **Can the original scan be pulled from Creality Scan?** Yes. The whole project was copied, with 5,890 depth images and their camera positions. It stays out of this repository because the photos show a home.

## Identity

- "WMW" very likely stands for "Who Made Who". That comes from public staff profiles and is not confirmed by AWS. See [aws-rack-power.md](aws-rack-power.md#the-name).
- Black plastic body with two slots, 7 pairs of contact fingers in each, two screws with large washers, and a rib on one side.
- It floats in its panel. In the scan it sat turned by 3.9°.
- No maker's mark or part number has been seen on the scanned unit. The Amphenol label is on a connector in a second device, a green-fronted switch whose maker is not identified.

## Open questions

1. Is the scan's scale right? Caliper readings 1 to 3.
2. How thick are the bars? Very likely 3 mm, because the BK200 is made for 3.00 ± 0.10. The scan only says more than 2.1 and less than 4.5 mm.
3. Who made it? Very likely Amphenol. A label on the scanned unit itself would confirm it.
4. Is 26.6 over the nose plates normal for 10130664? This needs Amphenol's drawing, or a caliper on the labelled connector.
5. Which slot is positive? Check with a meter.
6. Which device is it mounted in? The scan notes do not say.

## Log

- 2026-12-25: scanned part measured twice, compared with Open Rack, modelled in CAD.
- 2027-01-01: maker very likely found, from a label in a second device and Amphenol's documents. The earlier "not the standard v2 part" is withdrawn. Five caliper readings recorded; no size or scale changed. The 10130664 drawing was not found.
