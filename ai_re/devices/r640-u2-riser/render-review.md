# r640 front-bay PCIe riser · render and fit review

**the upright cable plug fails the 15 mm U.2 height requirement.** its nominal shoulder reaches **18.745 mm above the drive base**, 3.745 mm into the space above the disk. the round cable jacket clears. a quarter-turn of the cage and plug gives the parked cable a plausible path inside 15 mm. the current host PCB places the cage upright. [SFF-8201 drive height, table 3-1](https://members.snia.org/document/dl/25851#page=8) · [SFF-8614 plug drawing](https://members.snia.org/document/dl/25939#page=44)

![front projection showing the upright plug crossing both disk planes and the centered quarter-turn concept inside them](renders/plug-height.svg)

## host PCB and drive carrier

![U.2 host PCB with rear device blade, front shielded jack, and carrier mounting holes](renders/host-board.png)

the rear black connector mates with the R640’s direct NVMe backplane. the silver cage at the aisle end carries PCIe x4, reference clock and reset out of the bay. the PCB is 1.60 mm through the front section and steps down on its underside to 0.82 mm at the rear U.2 blade. the four mounting holes locate the board in the insert. [host PCB](host.kicad_pcb) · [fabrication section and rear datum](host-section.md)

![host board mounted between the metal insert rails, with the cable latched and bent sideways](renders/host-carrier.png)

the custom insert occupies **69.85 × 100 × 15 mm**. the front metal face supports the jack while the two rails carry the side screws. the render shows a 45 mm seated plug/boot followed by 15 mm of straight jacket and a horizontal 35 mm centerline bend. those assumed dimensions reserve **113 mm from the flat drive face to the rack door**, including 10 mm of margin. the modeled bend also extends 4.14 mm past the insert’s side plane in the aisle. the door and adjacent plug clearances need the installed cable. [dimensioned top view](front-fit.svg) · [carrier and rack datums](fit.md)

![illustrative open-front outer tray around the host insert, with a side handle and release button beside the occupied port](renders/donor-study.png)

in this **open-front donor carrier study**, the dark cheeks show where a fascia could leave the plug and pull tab accessible. the outer rails, release button and parked handle are illustrative. the actual Dell caddy’s recess, latch sweep, and access past a neighboring tray need measurement. the straight-ahead view is especially important here because an open lid on a bench hides the fingertip clearance the installed connector needs. [Dell R640 carrier and release handle](https://www.dell.com/support/resources/en-us/3dviewer/ic14000r640001502a/how-to-replace-the-drive-25-on-a-poweredge-r640)

## external PCIe board and card carrier

![dock board with a black x16 socket, front silver cable cage and white four-pin peripheral power inlet](renders/dock-board.png)

the 140 × 110 mm dock places the external mini-SAS HD cage and the four-pin peripheral power inlet on the service edge. the white inlet is the familiar “Molex” disk-power pattern, implemented here with a TE 174804-1 header. the black socket accepts an x16 card mechanically and connects four lanes electrically. [dock PCB](dock.kicad_pcb) · [parts list](parts.csv)

![cutaway of the dock with an illustrative heatsink card seated over the adapter and two power-module volumes behind it](renders/dock-assembly.png)

the **315 × 232 × 145 mm** dock is shown with the lid lifted off and the near wall cut down for visibility. the example card sits in the socket with its bracket at the right, viewed from the cable ports. the design allows a 245 × 112 × 41 mm card and an adjustable tail saddle. the blue volume at the rear reserves space for the PD sink and locking USB-C plate. the grey volume reserves the converter and its terminals. **120 W and 240 W are PD input targets**. the current power plan budgets 75 W to the slot at the lower contract and up to 150 W combined with auxiliary power at the higher contract. power delivery and cooling await hardware qualification. [enclosure model](enclosure.scad) · [power budgets and connector locations](power.md)

![top-down native KiCad views of host and dock bare boards at equal scale, with a 20 mm scale bar](renders/bare-boards.png)

the component-side views above come directly from KiCad and share one scale. the perspective renders use these board surfaces, drilled outlines and OpenSCAD carrier solids. connector housings and contacts are simplified visual models. the illustrated card and power volumes show allocation. use the footprints, connector drawings and actual samples for mating decisions.

## cable and installed height

![complete double-ended mini-SAS HD cable alongside an enlarged plug with its flared backshell, pull tab and boot](renders/cable.png)

the selected **IOI CB-S0052-050** is a 0.5 m, 30 AWG assembly with SFF-8644 plugs and PCIe sidebands at both ends. the drawing and product photo identify the flared backshell and pull loop. the render uses the SFF mechanical envelope with an illustrative boot, parked tab and 8 mm jacket. IOI’s published product sheet gives the cable length and electrical construction. the exact overmold dimensions, tab excursion, jacket diameter and allowable installed bend radius still need a controlled drawing or a sample. [IOI cable specifications](https://www.ioi.com.cn/products/product_detail.php?no=20201105001&pid=P0008&tid=) · [IOI plug profile](https://www.ioi.com.cn/UserFiles/images/1020211_ex01.jpg) · [manufacturer photo](https://www.ioi.com.tw/images/products/cat_102/l_1020211_01.jpg)

the disk base defines Z = 0 and its lid defines Z = 15.00 mm. the host PCB component surface is at Z = 2.22. the cage opening center is 6.60 ± 0.10 mm above that surface. a centered 10.45 mm snout and a 4.70 mm rise to the backshell put the nominal shoulder at **2.22 + 6.60 + 10.45/2 + 4.70 = 18.745 mm**. a maximum-height 20.30 mm body in that position reaches **−1.555 mm** below the base. 20.30 mm is the standard’s upper envelope for the body. the shoulder calculation alone is enough to reject the upright layout. [cage opening, tables 5-2 and 5-3](https://members.snia.org/document/dl/25939#page=19) · [plug dimensions, table 7-2](https://members.snia.org/document/dl/25939#page=46)

| seated assembly at the host | lowest Z | highest Z | result against the 0–15 mm drive |
|---|---:|---:|---|
| current upright body, modeled at maximum height | −1.555 mm | 18.745 mm | fails both planes |
| current horizontal jacket, assumed Ø8 mm | 4.82 mm | 12.82 mm | clears while held at this elevation |
| quarter-turn body, 10.85 mm wide, centered at Z = 7.50 | 2.075 mm | 12.925 mm | static body clears |
| quarter-turn pull tab, 10.90 mm wide, centered and parked | 2.05 mm | 12.95 mm | 2.05 mm each side before tolerances and motion |

even placing the shortest snout against the bottom of the largest cage opening and using the smallest shoulder rise gives **18.15 mm** at the same PCB elevation. the deliberately favorable stack is `2.22 + (6.60 − 0.10) − (10.76 + 0.08)/2 + (10.45 − 0.15) + (4.70 − 0.15)`. the plug still crosses the lid plane by 3.15 mm. [SFF-8614 cage and plug dimensions](https://members.snia.org/document/dl/25939#page=19)

## what would make the cable fit

rotate **both** the keyed jack and mating plug 90° around the cable axis. center that axis at Z = 7.50 mm and keep the cable bend horizontal. the existing right-angle press-fit cage would need a vertical connector board or a different cage with the required orientation. the rotated cage body allows up to 11.35 mm in height and the rotated nominal panel cutout is 11.90 mm tall. the new PCB, support, press-fit tails, shielding and high-speed transition still need layout and review. the 2.05 mm figure applies only to the centered, parked plug/tab. [cage width, table 5-2](https://members.snia.org/document/dl/25939#page=19) · [panel cutout, table 5-7](https://members.snia.org/document/dl/25939#page=36) · [pull tab, table 7-5](https://members.snia.org/document/dl/25939#page=51)

for a bench check, register a reference 15 mm drive and the candidate insert on the same donor carrier side-screw axes. fully seat and latch the IOI cable. use two parallel witness planes extended forward of the drive to check the shell, boot, parked tab and first bend, including any protrusion below the base. record the highest and lowest points and the additional sweep needed to unlatch with adjacent bays occupied. check the door independently. the printable gauge reproduces the **failing upright** body and provisional 113 mm depth. [revised clearance gauge](front-clearance-gauge.stl)

the mesh check exports the drive, upright cable and quarter-turn concept and compares them with the saved gauge. run it from the monorepo root. exit status 1 records the current upright fit failure. [measurement script](check_cable_height.py)

```sh
nix develop ./ai_re#pcb -c python -B ai_re/devices/r640-u2-riser/check_cable_height.py
```
