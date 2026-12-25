# The scan

[connector-scan.ply](connector-scan.ply) is the connector and the panel around it, cut out of the full scan. Binary PLY, 471,513 triangles, in mm, no colours. It uses the same axes as the CAD model: x across the slots, y along the bars, z out of the device, zero on the panel face. It was reduced from 1,086,544 triangles. The scale is unproven.

The rest is not published, because the photos show a home. nepeat has the full project (4.1 GB): the five exports, the raw depth images, the photos, the camera positions and the meshes. It is on 10gbps in `~/.capy/work/wmw-busbar/scan/`.

## How it was made

| Setting | Value |
|---|---|
| Scanner and app | Creality CR-Scan Otter, infrared mode; Creality Scan 4.3.5 on macOS |
| Distance | 168 mm (median) |
| One depth pixel on the part | 0.21 mm |
| Point spacing after fusion | 0.056 mm |
| Smoothing | Off |
| Alignment | By shape and colour, no markers |

Creality claims [up to 0.02 mm at 60 mm](https://wiki.nadinmacht.de/en/3d-printing/3d-scanners/creality-cr-scan-otter/) for this scanner and gives no figure for how the error grows with size. One user measured [about 0.5 mm of error on engine bores](https://www.hpacademy.com/previous-webinars/379-affordable-3d-scanning-creality-otter/).

## Getting raw data out of Creality Scan

1. On the home page, open the "···" menu on the project card and choose "Open File Location".
2. Close the app, so that it finishes writing.
3. Copy the whole project folder. On macOS the default place is `~/Library/CrealityScan/Projects/`.

This follows [Creality's guide](https://wiki.creality.com/en/3d-scanner/crealityscan/move_project). The folder was copied this way, but the menu itself was not tried.

| File in the project | Contents |
|---|---|
| `s…/result/Fused.ply` | Finest complete mesh: 18.9 million triangles, no holes filled. **Measure this one, not the exports** |
| `p…/result/Mesh.ply` | What the app exports: 5.0 million triangles, 27 holes filled |
| `s…/resources.obscan` | SQLite database with the raw scan: 5,890 depth images, 188 photos, one camera position per depth image |
| `scanParamConfig.dat`, `scanDataConfig.dat` | Settings, as JSON. **They contain the scanner's serial number** |

- The exports are turned by 180° about x against the project meshes. Change the sign of y and z to convert.
- Depth images are 640 x 400 with 16 bits. One step is 0.1 mm (inferred). Focal length 790.4 pixels, centre 162.6 x 197.7.
- Position n belongs to depth image n. With that, the raw frames can be placed in 3D outside the app. In five of six test frames the points land within 0.08 to 0.17 mm (median) of the mesh. The sixth gave 0.46 mm.
