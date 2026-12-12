# r640 carrier and dock fit

the host is a 69.85 × 100 × 15 mm insert for an original dell carrier. keep the cam and guide rails. the 3 mm-high side screw axes lie 14.00 and 90.60 mm forward of the rear end. the alternative bottom pattern is 61.72 × 76.60 mm. use one mounting pattern. check actual screw length where the axes intersect. [SFF-8201 drive envelope](https://members.snia.org/document/dl/25851) · [Dell drive carrier](https://www.dell.com/support/resources/en-uk/3dviewer/ic14000r640001502a/how-to-replace-the-drive-25-on-a-poweredge-r640)

## rear blind mate

in the enclosure view, stand at the front looking into the machine. X increases to your right, Y toward the backplane and Z upward. the model installs the PCB component-side-up. its X is drive width minus KiCad X. the rear connector peg centers are at KiCad X=10.625 and 49.625, Y=90.40. their midpoint is 30.125 from the left in the rear-facing drawing and 39.725 from the left at the service front. the 4.80 offset from drive center follows the SFF drawing. the two figures use different datum letters for some surfaces. the drawing overlay uses the connector median plane as the peg-pair midpoint. confirm the key and median plane against a real 78758 and a known-good drive. [SFF-8223 §3, figures 3-1/3-2](https://members.snia.org/document/dl/25855#page=10) · [Molex connector drawing, sheets 2–4](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/salesdrawingpdf/787/78758/787580002_sd.pdf#page=2)

on the bench, register a reference drive and then the insert against the **same** carrier side-screw axes. measure the blade key side, its lateral center and Z, and its mating shoulder setback. use the A8=9.40 fore/aft dimension to its specified datum, plus the applicable side-mount A20=0.50 ±0.38 vertical datum. the bottom-mount variant uses A7=3.50 ±0.38. the OpenSCAD rear connector is a clearance block. its bounding box cannot establish blade height, orientation or engagement. compare both against an unpowered spare backplane connector on the bench before using a server cam. hold production rail height and PCB mounting until those checks agree.

## aisle-facing cable

**the upright mated cable fails the 15 mm drive-height requirement.** the nominal shoulder sits 3.745 mm above the lid plane. the updated gauge includes both the high shoulder and the possible protrusion below the base. register its 15 mm witness faces to the disk’s base and lid on a bench edge. for printing, orient it on its side or support the main arm so the below-base shoulder prints intact. the quarter-turn concept, tolerance stack and sample check are in the [illustrated height review](render-review.md).

the 1.2 mm metal face locates the jack at service X=34.85. the front PCB edge is 1.89 mm behind the face and the cage datum sits 20.08 mm behind it. the 11.90 × 12.07 aperture starts **0.38 above** the PCB surface. at the provisional host PCB Z=2.22, its upper edge is 14.67. this leaves a **0.33 mm metal lip**. test deflection with the latched plug. use formed or machined metal for the load path. the side supports leave the bottom of the cage accessible. the Amphenol application calls for an M2 × 0.4 screw from below, 0.9–1.4 mm projection beyond the board and at most 1.5 in-lb. a 2.75 mm under-head length projects about 1.15 through a 1.60 board. allow at most 0.50 mm under-head height in the 0.62 standoff space. qualify thread engagement, head clearance, press-fit tail tips and caddy floor with samples. the dock can use conventional screw heads. [SFF-8614 figures 5-10, 5-17 and table 5-7](https://members.snia.org/document/dl/25939#page=33) · [Amphenol cage assembly](https://www.amphenol-cs.com/media/wysiwyg/files/documentation/gs-20-0327.pdf)

| assumed clearance, straight plug with a horizontal exit | mm |
|---|---:|
| cage nose ahead of flat host panel, estimated from the related 1×2 drawing | 4 |
| seated cable plug and overmold from mating face | 45 |
| additional straight boot | 15 |
| centerline bend radius | 35 |
| cable outer radius | 4 |
| closed-door margin | 10 |
| **jack face to closed door** | **109** |
| **flat drive face to closed door** | **113** |

a carrier fascia extending 12 mm ahead of the drive face would need 101 mm from that fascia to the door. check the entire plug through the recess. remove the optional server bezel. with both neighboring carriers populated, verify the provisional 25 mm pull-tab corridor, the ejection lever sweep and the cable exit with the rack door shut. the modeled left bend reaches 4.14 mm beyond the drive’s side plane out in the aisle. check adjacent plugs at that same depth. retain door-to-cable clearance after strain relief. an open-front donor fascia may be necessary. measure the actual 1×1 cage, IOI overmold and cable manufacturer's minimum bend radius before freezing these values. [top view](front-fit.svg) · [printable 113 mm gauge, print 1:1 in millimetres](front-clearance-gauge.stl) · [related Amphenol 10112627 drawing](https://www.ic-components.se/files/b0/10112627-101LF.pdf)

## external dock

the 315 × 232 × 145 mm metal box fits a modeled 245 mm full-height, two-slot card, a donor bracket frame, adjustable tail saddle, 80 mm fan and separate power bay. the service-side mini-SAS center is X=279 and the four-pin header center is X=213.38. the 2 mm dock wall has an internal relief to leave 1.2 mm at the cage springs, inside Amphenol’s 1.00–1.70 mm normal panel range. the PCIe bracket is on the right end when looking at the mini-SAS port. the exhaust is on the left. all use the same component-side-up transform. check the donor frame's insertion depth, bracket fingers, fasteners, fan guard and the card's auxiliary cable before drilling metal.

the opposite wall carries a removable USB plate with two M2 tapped holes on 15 mm centers. align the actual EVM's J4 directly to the cable plug, including overmold and screw reach. power module keepouts are 126 × 102 × 40 mm for the EVM and 122 × 100 × 70 mm for the converter. transfer module mounting holes to a drilled subplate. airflow qualification is in the power notes. [USB-IF dual-screw mounting](https://www.usb.org/sites/default/files/documents/usb_type-c_locking_connector_specification_rev_1_0_20160309_0.pdf#page=11) · [power and thermal budget](power.md)

open `enclosure.scad` and select `host_fit` or `assembly` for inspection. the cable views are `cable` and `rolled_cable`. the individual solids are `host`, `gauge`, `dock`, `lid`, `usb_plate` and `card_support`. the [host fit frame](host-fit-frame.stl) and rack gauge are ready to print at 1:1 in millimetres. the frame checks rails, screw positions and lever clearance. it has no blind-mating contacts. the production drive frame needs metal threads, a supported cage and an electrically bonded front face.
