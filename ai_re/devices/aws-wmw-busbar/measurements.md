# Measurements

All sizes in mm. **The scan's scale is unproven until [caliper readings](caliper-checklist.md) arrive.** "±" is a 95 % range. It includes ± 0.5 % for scale, which is an estimate, not a test result.

[measurements.csv](measurements.csv) has all 79 rows, with fit error and scale error in separate columns.

## Main sizes

| ID | Size | Value |
|---|---|---|
| S3 | Slot spacing, centre to centre | 17.03 ± 0.14 |
| S1, S2 | Slot width in the plastic | 4.47 ± 0.12, 4.53 ± 0.17 |
| S5, S6 | Slot depth, wall tip to floor | 22.73 and 22.74 ± 0.17 |
| S4 | Centre part between the slots | 12.53 ± 0.16 |
| M1 | Screw spacing | 60.06 ± 0.33 |
| W1 | Width at the base | 31.40 ± 0.17 |
| G1 | Height over the nose plates | 26.60 ± 0.24 |
| N1 | Nose tip in front of the flange | 35.54 ± 0.27 |
| W10 | Nose tip above the panel | 34.1 ± 0.35 |
| M5 | Width of the panel opening | 37.83 ± 0.26 |
| M6 | Chassis height | 43.65 ± 0.25 |
| C1, C2 | Contact fingers | 4 rows of 7, pitch 3.07 ± 0.06 |
| C5, C6 | Gap between facing fingers at rest | 2.1 ± 0.2 |

## Caliper readings

Five readings by nepeat on the scanned device, read from the owner's photos. The display shows 0.1 steps. "± 0.2" is an estimate for rounding, the tool and a slight tilt.

| Reading | Where | Compare with | Result |
|---|---|---|---|
| 31.5 ± 0.2 | Over both side walls. Height on the walls not recorded | W1, 31.40 ± 0.17 | Agrees |
| 26.4 ± 0.2 | Probably over the nose plates | G1, 26.60 ± 0.24 | Agrees, if that is the place |
| 12.1 ± 0.2 | On the centre part, spot unclear | S4, 12.53 ± 0.16, or N4, 11.74 ± 0.16 | Between the two, matches neither |
| 3.2 ± 0.2 | Inside jaws in one slot, probably resting on the metal fingers | S1, 4.47 ± 0.12, or C5, 2.13 ± 0.16 | Neither the slot width nor the gap at rest. **Not a bar thickness** |
| 21.7 ± 0.2 | Called "bar height" by nepeat, spot unknown | No row is within 0.9 | Cannot be used |

**No row in measurements.csv and no `SCALE` was changed.** A caliper row replaces the scan's value in the CAD model, so its spot has to be certain.

- **31.5 is the best of the five, but not good enough.** The side walls taper by 5° each, so the width falls by about 0.18 for every 1 of height. W1 belongs to one height, 1.7 above the panel.
- **They cannot set the scale either.** 31.5 gives a factor of 1.003 ± 0.007. 26.4 gives 0.992 ± 0.011. Both allow 1, and neither is tighter than the ± 0.5 % already assumed.
- **What they do show:** the scan is not wrong by several percent.

Scale checks 1 to 3 on the [checklist](caliper-checklist.md) are still needed.

## Two measurements, compared

The scan was measured twice. **A** fitted planes to the finest mesh and took the contacts from the raw depth images. **B** worked from the exported mesh, without seeing A or any standard, and repeated its work on the finer mesh. No row moved by more than its uncertainty.

**They agree everywhere they measured the same place.** The table evaluates A's planes at B's heights. Z is the height above the panel.

| Feature | A | B, two methods | B's ± |
|---|---|---|---|
| Body width at Z = 3 / 10 / 20 | 31.39 / 30.31 / 28.52 | 31.39 / 30.30 / 28.52 | 0.25 |
| Height including the rib | 33.71 | 33.70, 33.63 | 0.35 |
| Height over the nose plates, Z = 30 | 26.73 | 26.70, 26.71 | 0.25 |
| Gap between the nose plates, Z = 30 | 20.25 | 20.27, 20.29 | 0.25 |
| Nose plate thickness, rib side / other | 3.26 / 3.23 | 3.23 / 3.20 | 0.25 |
| Nose width at Z = 30, rib side / other | 6.99 / 6.96 | 6.78 / 7.01 | 0.30 |
| Nose tips above the panel, mean | 34.11 | 34.10, 34.00 | 0.30 |
| Side wall tips above the panel, mean | 25.45 | 25.41, 25.37 | 0.25 |
| Rib top from the centre | 20.53 | 20.52, 20.50 | 0.35 |
| Rib thickness | 2.83 | 2.81, 2.74 | 0.35 |
| Screw spacing | 60.06 | 60.03, 59.90 | 0.45 |
| Spacing of the slot mouths, Z = 25 | 16.86 | 16.83, 16.84 | 0.25 |
| Mouth widths, Z = 25 | 7.80 / 7.82 | 7.93 / 7.98 | 0.30 / 0.45 |
| Mouth widths, Z = 25.2 | 8.19 / 8.20 | 8.40 / 8.51 | 0.30 / 0.45 |

B's mouths read 0.1 to 0.3 wider, and more so towards the tips. The real edges are rounded, and A's flat planes ignore that. The mouth also widens by about 1.9 for every 1 of height, so a small height error matters.

### Numbers that differ because the places differ

Do not average these.

| | A | B | Why |
|---|---|---|---|
| **Slot spacing** | **17.03**, between the slot faces | 16.83, between the sloping mouths at Z = 25 | The four slopes are not mirror images (42 to 45°), so the middle of the mouth is not the middle of the slot. A's planes also give 16.86 at Z = 25 |
| Slot width | 4.5, inside the slot | 7.9 to 8.0, at the mouth | B saw no usable slot walls and left the inner width open |
| Height over the nose plates | 26.60, at Z = 22 | 26.70, at Z = 30 | The outer faces are not quite parallel |

**Use 17.03.** The bars end up between the slot faces, not at the mouths. The gaps between the contact fingers are 17.12 ± 0.16 apart, which is an independent check from the raw images.

## What the scan can and cannot show

| Task | Good enough? |
|---|---|
| Tell Open Rack versions apart (needs ± 0.5) | Yes |
| Fit a cover, a guide or a dummy bar | Yes, with 0.3 clearance until the scale is checked |
| Make a part that carries current | No. Bar thickness, contact force and plating are unknown |
| Copy the contact fingers | No. They are missing from every mesh. One depth pixel covers 0.21, so a finger is about 11 pixels wide |

- **A smooth mesh is not an accurate one.** Neighbouring points agree within 0.01, but whole faces move by 0.03 between parts of the scan.
- **Only 1 to 11 % of each slot face was captured**, in narrow strips at the slot ends.
- **Hints that the scale is good, not proof:** the panel's hole grid measures 6.499 by 6.503. A real pitch of 6.5 would fit, but nobody has checked it.
