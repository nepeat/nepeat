# AWS "WMW" 12 V bus bar connector

The connector on the back of a 1U-high AWS chassis that grips the rack's 12 V bus bars. Measured from a 3D scan, modelled in CAD, and compared with Open Rack.

![Model in its panel, with two example bars, and seen from the rack](pictures/model.png)

## Status

- **It is built like the 12 V Open Rack v2 connector, but it is not a copy of the standard drawing.** Every mating size that the v2 drawing prints agrees within tolerance. The slots are roughly 1 mm wider than drawn, and the nose plates are 2.6 mm taller than on Methode's v2 part. See [open-rack.md](open-rack.md).
- **Open Rack v3 is ruled out.** v3 has one 6.5 mm slot for one blade. This part has two slots, 17.03 mm apart.
- **All sizes come from one scan whose scale is unproven.** Three caliper readings settle that: [caliper-checklist.md](caliper-checklist.md). None have been taken yet.
- **The CAD model follows the scan:** 95 % of the visible housing is within 0.13 mm. Good for a cover, a guide or a dummy bar, not for a part that carries current. See [cad/README.md](cad/README.md).
- **Nothing has been powered or plugged into a bar.** Polarity, current rating and maker are unknown.

| File | Contents |
|---|---|
| [open-rack.md](open-rack.md) | Comparison with Open Rack v1, v2 and v3, and with makers' parts |
| [measurements.md](measurements.md) | Main sizes, the two independent measurements compared, what the scan cannot show |
| [measurements.csv](measurements.csv) | All 79 rows with uncertainty; the CAD model reads this file |
| [caliper-checklist.md](caliper-checklist.md) | What to measure by hand, with pictures |
| [cad/](cad/README.md) | Parametric source, STEP, STL, and the check against the scan |
| [scan/](scan/README.md) | Cropped mesh, and how to get raw data out of Creality Scan |
| [aws-rack-power.md](aws-rack-power.md) | What is public about AWS's 12 V and 52 V racks |

## The three questions

1. **Is it similar to Open Rack v1, v2 or v3?** Yes, to v2 at 12 V. v1 uses the same bars, but its connector is two separate clips on a plate, not one body. v3 is a different system.
2. **Is the scan's resolution enough to tell?** Yes. Telling the standards apart needs ± 0.5 mm, and the slot spacing is known to ± 0.14 mm. It is not enough to copy the contacts: they are missing from the mesh.
3. **Can the original scan be pulled from Creality Scan?** Yes. The whole project was copied, with 5,890 depth images and their camera positions. It stays out of this repository because the photos show a home.

## Identity

- "WMW" very likely stands for "Who Made Who". That comes from public staff profiles and is not confirmed by AWS. See [aws-rack-power.md](aws-rack-power.md#the-name).
- Black plastic body with two slots, 7 pairs of contact fingers in each, two screws with large washers, and a rib on one side.
- It floats in its panel. In the scan it sat turned by 3.9°.
- No maker's mark or part number has been seen.

## Open questions

1. Is the scan's scale right? Caliper readings 1 to 3.
2. How thick are the bars? The scan only says more than 2.1 and less than 4.5 mm.
3. Who made it? The Amphenol BarKlip BK200 looks closest, from pictures only.
4. Which slot is positive?
5. Which device is it mounted in? The scan notes do not say.

## Log

- 2026-12-25: scanned part measured twice, compared with Open Rack, modelled in CAD.
