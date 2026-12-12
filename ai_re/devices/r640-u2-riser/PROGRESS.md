# r640 front-bay u.2 to external PCIe riser

## Status

rev B is the current review design for a Dell R640 direct NVMe bay. the U.2-shaped insert and separately powered x4 dock use shielded OCuLink. the parked cable fits the 15 mm drive height in CAD. both projects are routed and pass ERC, DRC and parity. a physical carrier, a verified cable, the installed Gen3 channel and the PD interlock still need qualification. rev A remains the mini-SAS HD comparison. [rev B design review, renders and prices](rev-b/README.md) · [portable rev B package](r640-oculink-rev-b.zip)

### rev A comparison

| review material | coverage |
|---|---|
| [rendered boards, carriers and cable](render-review.md) | installed plug height, quarter-turn comparison and corrected printable gauge |
| [design review and bring-up order](design-review.md) | ranked findings, acceptance evidence and first low-power card |
| [host project](host.kicad_pro) · [dock project](dock.kicad_pro) · [host manufacturing section](host-section.md) | routed electrical designs and stepped 1.60/0.82 mm fabrication |
| [enclosure](enclosure.scad) · [fit notes](fit.md) · [front drawing](front-fit.svg) · [rack gauge](front-clearance-gauge.stl) | front-access carrier, provisional 113 mm flat-face-to-door clearance and two-slot dock |
| [contact schedule](link.csv) · [channel review](link.md) | sidebands, impedance, route metrics and R640 slot policy |
| [parts](parts.csv) · [power and harness](power.md) | source selection, protection and qualification of 25/75/150 W card profiles |

## 2026-12-02 · OCuLink host and slot dock

- replaced both signal jacks and routed the new contact assignments. nineteen paths verify against the schematics. exported the new PCB, carrier, plug, card, power-panel and cable views from the PCB development shell. [rev B](rev-b/README.md)
- the modeled latched cable spans Z 1.81–10.51 mm. the clearance gauge assumes 108.37 mm between the drive face and rack door. the dock clock legs still use 0/2 vias and the weakest dock lane needs signal-integrity review. [verification](rev-b/verification.txt)

## 2026-12-02 · cable-height and render review

- checked the upright cable against the drive-height planes and corrected the gauge. the nominal shoulder exceeds the disk top by 3.745 mm. the centered quarter-turn plug fits the static model. the host PCB and carrier still require a revised cage mount.
- [rendered assemblies and measurements](render-review.md) · [repeat the mesh check](check_cable_height.py)

## 2026-12-02 · design review

- shifted the rear U.2 footprint to the drive's nominal lateral datum, enlarged the rear PCB wing, laid out the stepped stack and rerouted the host and dock. corrected the cable cage and peripheral header drills.
- corrected case handedness, cage aperture elevation and physical clearance references. exported all six individual enclosure solids, checked the 113 mm gauge depth and verified both clear aperture interiors. the host PCB contacts its supports at Z=0.62 without penetrating the carrier.
- verified both boards with ERC, DRC and schematic parity. independent export checks cover the pin schedule, drill spans, copper setback and pair geometry. held Gen3 and PD power claims pending the [hardware measurements](design-review.md).
- reproduce from the monorepo root with `nix develop ./ai_re#pcb -c python -B ai_re/devices/r640-u2-riser/review.py`.

## 2026-12-02

- routed both eight-layer boards, corrected the U.2 sideband pad order against the connector drawing, and added ground stitching beside differential-pair transitions.
- checked both schematics and boards with KiCad 10 ERC, DRC and schematic parity. both reported zero violations and zero unconnected items under the project rules. the independent cable-schedule check passed for all 19 signals. this checks the CAD model; the next electrical evidence comes from the mated hardware.
- exported all six individual mechanical bodies as solid meshes. the printable gauge uses millimetres. the assembly setting overlays approximate components and keep-outs for viewing.
- reproduce from the monorepo root with `nix develop ./ai_re#pcb -c python ai_re/devices/r640-u2-riser/review.py`. from the device directory in that shell use `openscad -D 'part="host_fit"' enclosure.scad` for the host and rack fit preview.

