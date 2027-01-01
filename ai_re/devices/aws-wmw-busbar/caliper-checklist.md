# Caliper checklist

**Unplug the device first.** Readings 1 to 3 check the scan's scale, so they matter most. **Readings 1 to 3 have not been taken yet.** Five others have, and none has a certain enough spot to enter: see [measurements.md](measurements.md#caliper-readings). Sizes in mm.

For each new reading, take one photo that shows where the jaws touch.

## Scale

![Checks 1 to 3](pictures/caliper-1-to-3.png)

| # | Measure | Scan says | Your reading |
|---|---|---|---|
| 1 | Across both screw heads, not the washers. Then one head alone | 65.41 and 5.34, so 60.06 between centres | |
| 2 | Chassis height over both covers, 2 to 4 behind the rear panel | 43.65 | |
| 3 | Nose tips down to the bare panel. Push the connector flat first | 34.1 | |

For each one, divide the reading by the scan's number. For check 1, use the reading across both heads minus one head.

| Result | What to do |
|---|---|
| Checks 1 and 2 agree within 0.4 % | Set `SCALE` in [cad/connector.py](cad/connector.py) to their average |
| They differ by more | The scan is distorted. One factor will not fix it, so use the caliper sizes directly |

Check 3 is weaker, because the connector floats and tilts. Its scan value is only good to about 1 %. It shows whether the depth direction is badly wrong, not more.

## Slots and contacts

![Checks 4 to 8](pictures/caliper-4-to-8.png)

| # | Measure | Scan says | Your reading |
|---|---|---|---|
| 4 | Slot width at the slot ends, both slots. Touch only plastic | 4.47 and 4.53 | Repeat. 3.2 was probably on the metal fingers |
| 5 | Width of the centre part between the slots, not the nose plates at its ends (11.74) | 12.53 | Repeat. 12.1, spot unclear |
| 6 | Gap between the metal fingers at rest, with feeler gauges or drill shanks | 2.1 | |
| 7 | Slot depth, wall tip to floor | 22.7 | |
| 8 | Depth at which a 3 mm strip first drags | about 4.4 | |

## Against Open Rack v2

No pictures for these.

| # | Measure or look for | Scan says | Your reading |
|---|---|---|---|
| 9 | Height over both nose plates, along the bars | 26.60; the Methode v2 part is 24.0 | 26.4, probably here. Confirm the spot |
| 10 | Washer diameter | 19.30; v2 uses 20 | |
| 11 | Maker's mark, part number or date code on the back, the flange or the cables | nothing seen | Not yet on this unit. A connector in a second device reads Amphenol FCI 10130664-3A0250LF |
| 12 | Which slot goes to the red cable, and is the rib up? Then check with a meter | not visible | Not yet on this unit. See [Polarity](open-rack.md#polarity) |
| 13 | Thickness of the rack's bar, if you have one | between 2.1 and 4.5; the BK200 takes 3.00 ± 0.10 | |
| 14 | Height over both nose plates of the labelled connector in the second device | 26.60 on this one | |

## Entering a reading

In [measurements.csv](measurements.csv), replace the value and change `source` from `scan` to `caliper`. The model then uses that row as it is and does not scale it.

| Check | Row | Effect on the model |
|---|---|---|
| 1 | M1, M4 | Screw spacing and head size |
| 2, 3 | M6, W10 | None. They only set the scale |
| 4 | S1, S2 | Slot width |
| 5 | S4, and S3 = reading 5 plus the average of the two readings 4 | Slot spacing |
| 6 | C5, C6 | Contact gap |
| 7 | S5, S6 | Slot depth |
| 9 | G1 | Height over the nose plates |
| 10 | M3 | Washer diameter |
