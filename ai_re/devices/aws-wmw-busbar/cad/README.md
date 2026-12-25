# CAD model

A parametric model of the connector and the panel around it. Sizes come from [../measurements.csv](../measurements.csv). **The scale is unproven until [caliper readings](../caliper-checklist.md) arrive.**

| File | What it is |
|---|---|
| [connector.py](connector.py) | The source, written with CadQuery |
| [connector.step](connector.step) | Six named parts, in mm |
| [housing.stl](housing.stl) | Housing and flange as one body, for a test print |
| [check_scan.py](check_scan.py) | Compares the model with the scan |
| [render.py](render.py) | Draws the pictures |

## Run it

    uv run connector.py                # writes connector.step and housing.stl
    uv run connector.py --scale 1.004  # corrects every scanned size by one factor
    uv run check_scan.py               # prints the table below, needs the mesh from Git LFS
    uv run render.py

On 10gbps, add `--python /usr/bin/python3` after `uv run`. Otherwise uv picks the Nix Python, which cannot find `libstdc++.so.6`.

To make a new scale permanent, change `SCALE` in connector.py.

## What is measured and what is not

![Green: measured. Yellow: mostly hidden. Red: position only](../pictures/evidence.png)

| Part | Measured | Assumed or missing |
|---|---|---|
| Housing | Outside shape, nose, rib, lead-ins, slot width, depth and spacing | Slot faces were seen only at the slot ends. Nothing was seen inside the centre window; it is drawn open down to the panel face |
| Flange | Front face, height | Length (70), thickness (3), screw pads |
| Contacts | Count, pitch, rest gap, depth of both contact points | Shape and thickness (0.5). **Placeholders, not good enough to copy** |
| Washers | Diameter, top face | Thickness; drawn down to the raised pads |
| Screws | Head size and position | Drive recess, thread, length |
| Panel | Opening, notch, raised pads | Thickness (1.2), holes under the washers (12), corner radii |
| Behind the flange | nothing | Not drawn: rear body, cables |

Assumed values are listed under `ASSUMED` at the top of connector.py. The connector is drawn straight and in the middle of its opening. In the scan it sat turned by 3.9° and 1.0 low.

## Model against scan

Distance in mm from 400,000 points, spread evenly over the scanned surface, to the model.

| Part | Median | RMS | 95 % are within | Within 0.1 | Within 0.25 |
|---|---|---|---|---|---|
| Housing, outside | -0.01 | 0.07 | 0.13 | 89 % | 99 % |
| Washer tops | +0.01 | 0.08 | 0.15 | 72 % | 100 % |
| Flange, inside the opening | +0.02 | 0.10 | 0.24 | 86 % | 95 % |
| Panel front | +0.01 | 0.19 | 0.18 | 85 % | 97 % |
| Inside the slots and window | -0.02 | 0.18 | 0.40 | 57 % | 89 % |
| Screw heads | +0.06 | 0.24 | 0.57 | 42 % | 85 % |

![Scan minus model, from -0.3 to +0.3 mm](../pictures/deviation.png)

- **This shows that the model copies the scan. It does not show that the scan has the right size.**
- The scan saw 47 % of the housing surface above the panel. The grey dots mark the rest.
- Screw heads are off because the drive recess is not modelled.
- The red patches inside the slots are scan fragments near the contacts, which the model leaves out of this check.
