# host PCB section and machining requirements

all dimensions are mm. use the KiCad F.Cu view, with +Y toward the backplane. the rear plug and front press-fit cage require two finished board thicknesses. this is a proposed controlled-depth build. a Gerber outline alone omits the pocket and the blind-drill sequence. [Molex 78758 application specification](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/applicationspecificationspdf/787/78758/AS-78758-001-001.pdf#page=2) · [Amphenol application specification](https://www.amphenol-cs.com/media/wysiwyg/files/documentation/gs-20-0327.pdf#page=6)

| section, measured from the component-side connector land | proposed construction |
|---|---|
| front cage | 1.60 ±0.02 at the press-fit field. measure actual finished board using the connector maker’s convention. guarantee ≥1.57 even at the low corner |
| backside milling | full board width from Y=80.00 ±0.10 to the shaped rear edge, including both wings. leave 0.82 ±0.04 from the component landing surface to the machined underside |
| four-layer rear signal section | F.Cu / In1 GND / In2 signal / In3 GND. outer and plane copper 0.035, In2 copper 0.018. dielectric gaps 0.103 / 0.160 / 0.150. bottom of In3 lies at 0.536 nominal |
| insulation over the mill floor | nominal 0.284. at the minimum residual thickness, nominal stack leaves 0.244. require ≥0.20 after copper, lamination, bow and machining tolerances |
| lower-layer exclusion | In4, In5, In6 and B.Cu end at or before Y=79.50. locked keepout prohibits tracks, vias and plane copper. the two nonplated locating holes pass through the thin portion |
| rear interconnects | blind F.Cu–In3 vias. fabricate in the upper sublaminate before final lamination or propose an equivalent supported process. fill, cap and planarize solder lands with vias. keep the exposed underside free of metal |
| full board section | centre dielectric 0.528. the lower half mirrors the upper half. KiCad includes two nominal 0.010 mask layers in its displayed 1.620 stack. the connector-land dimensions above govern acceptance |

the top land is the machining datum. a fixed cut from the back of an uncontrolled panel can leave the wrong residual thickness. review the mill transition, exposed glass, mask removal, sublaminate drill aspect ratio, backplane contact load and reflow support with the fabricator. ask for a stepped witness coupon, microsection through In3 and a blind barrel, mapped thickness at the ports, and impedance coupons for the approved stack. record the lot measurements before pressing connectors. use a support nest under the full-thickness cage. assemble the SMT plug with the thin wings supported. keep press loads off the milled portion.

if the shop cannot hold both connector interfaces, the alternative is a separate thin rear paddle and a new controlled-impedance interface. that would require a new channel and fit review.
