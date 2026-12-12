# host PCB section and machining requirements

all dimensions are mm. use the KiCad F.Cu view, with +Y toward the backplane. the 78758 rear device plug needs a thin end section. the host is a proposed controlled-depth build. the OCuLink jack mounts on the full-thickness front. [Molex U.2 application specification](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/applicationspecificationspdf/787/78758/AS-78758-001-001.pdf#page=2) · [Amphenol OCuLink drawing](https://cdn.amphenol-cs.com/media/wysiwyg/files/drawing/g14a421x11x1xhr.pdf)

| section, measured from the component-side connector land | proposed construction |
|---|---|
| front OCuLink jack | model uses a 1.60 mm full board thickness. two 1.00 mm nonplated locating holes register the SMT jack. four shell feet solder to ground. verify assembled front land height at 2.22 mm above the insert bottom |
| backside milling | full board width from Y=80.00 ±0.10 to the shaped rear edge, including both wings. leave 0.82 ±0.04 from the component landing surface to the machined underside |
| four-layer rear signal section | F.Cu / In1 GND / In2 signal / In3 GND. outer and plane copper 0.035, In2 copper 0.018. dielectric gaps 0.103 / 0.160 / 0.150. bottom of In3 lies at 0.536 nominal |
| insulation over the mill floor | nominal 0.284. at the minimum residual thickness, nominal stack leaves 0.244. require ≥0.20 after copper, lamination, bow and machining tolerances |
| lower-layer exclusion | In4, In5, In6 and B.Cu end at or before Y=79.50. locked keepout prohibits tracks, vias and plane copper. the two nonplated locating holes pass through the thin portion |
| rear interconnects | blind F.Cu–In3 vias. fabricate in the upper sublaminate before final lamination or propose an equivalent supported process. fill, cap and planarize solder lands with vias. keep the exposed underside free of metal |
| full board section | centre dielectric 0.528. the lower half mirrors the upper half. KiCad includes two nominal 0.010 mask layers in its displayed 1.620 stack. the connector-land dimensions above govern acceptance |

the top land is the machining datum. a fixed cut from the back of an uncontrolled panel can leave the wrong residual thickness. review the mill transition, exposed glass, mask removal, sublaminate drill aspect ratio, backplane contact load and reflow support with the fabricator. ask for a stepped witness coupon, microsection through In3 and a blind barrel, mapped thickness at the ports, and impedance coupons for the approved stack. record the lot measurements before assembly. support the milled wings during reflow. request the manufacturer's footprint overlay and drill-registration approval at the A1/A21 end lands. two footprint-specific tooling-hole clearances on each PCB use a 0.13 mm design minimum. the tightest nominal copper-to-hole gap is 0.136 mm.

if the shop cannot hold both connector interfaces, the alternative is a separate thin rear paddle and a new controlled-impedance interface. that would require a new channel and fit review.
