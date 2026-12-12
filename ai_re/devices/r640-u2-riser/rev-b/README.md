# R640 U.2 to OCuLink x4 · revision B

**the mated plug fits the 15 mm drive height in CAD.** the design takes one direct NVMe bay out to a separately powered PCIe slot through 0.5 m of shielded twinax. the insert is 69.85 × 100 × 15 mm. the external slot accepts a mechanical x16 card and wires lanes 0–3. the target is PCIe Gen3 x4. the first hardware milestone is a cold boot with a known 10–25 W NIC. **ready for an unpowered fit prototype.** R640 enumeration, channel margin and high-power operation still need hardware evidence.

![OCuLink plugged into the U.2-shaped host board and insert](renders/host-carrier.png)

## host board and carrier

the rear Molex 78758-0001 plugs into the existing U.2 NVMe backplane. the front Amphenol G14A421211112HR faces the aisle. the shield and designated return contacts connect to ground. no positive bay supply crosses the link. the shielded copper cable provides a shared electrical ground. the thin rear section, keys and solder lands are part of the host PCB. [host KiCad project](host.kicad_pro) · [stepped PCB and tooling-hole tolerances](host-section.md) · [Amphenol drawing](https://cdn.amphenol-cs.com/media/wysiwyg/files/drawing/g14a421x11x1xhr.pdf)

![populated host board with U.2 device plug and SMT OCuLink receptacle](renders/host-board.png)

the donor study keeps the original carrier rails and cam. the center of the fascia must admit the cable while the drive is latched. the outer cheeks, orange release and open handle below are illustrations. compare the actual latch sweep, service access, rear mating depth and neighboring trays on the R640 before cutting a donor. support the front cable load at the chassis and verify the port shield-to-metal bond. [printable insert](host-fit-frame.stl) · [parametric enclosure](enclosure.scad)

![host, cable and open-front donor carrier study](renders/donor-study.png)

## plug height and door clearance

| dimension | result at the modeled mounting height |
|---|---:|
| drive bottom / top | 0.00 / 15.00 mm |
| front PCB top / nominal mating axis | 2.22 / 4.41 mm |
| modeled straight housing / parked latch top | 1.81–9.31 / 10.51 mm |
| margin to drive top with the modeled latch parked | **4.49 mm** |
| conservative housing-only interval with jack-axis tolerance | 1.73–11.99 mm |
| clear opening through the front face | 19.00 × 12.50 mm, bottom at 1.00 mm |
| target distance from flat drive face to rack door | **108.37 mm** |

the opening is centered on the jack. the mouth sits 0.38 mm behind the flat drive face. SFF-8611 gives the straight external housing a 17.00 mm maximum width, 7.50 mm maximum thickness and 2.60 mm maximum axis-to-bottom offset. at a fixed board height the defensible lower bound is 2.22 + 2.19 − 0.08 − 2.60 = 1.73 mm. the conservative upper bound is 2.22 + 2.19 + 0.08 + 7.50 = 11.99 mm. the two independent maxima can occur on different plugs. the stainless latch and its release motion need a separate measurement. the modeled parked latch adds 1.20 mm. the Molex cable drawing also gives a 7.17 mm reference side-profile dimension. [SFF-8611 figure 5-5 and table 5-5](https://members.snia.org/document/dl/27937#page=16) · [Molex cable drawing](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/salesdrawingpdf/202/202143/2021431001_sd.pdf)

![front elevation, drive planes, bezel, plug and latch](renders/plug-height.svg)

the rack allowance is −0.38 + 25 housing + 7.75 relief + 15 straight + 45 bend radius + 6 half jacket width + 10 margin. the lateral bend shown is an assumption for a 12 × 2 mm jacket. confirm that the purchased cable permits bending in that plane, then measure from the flat insert face to the closed door. a cable that needs a different bend axis or a longer straight exit changes the rack requirement. check the latch with neighboring carriers installed. the printable gauge has 15 mm height witnesses at both ends. [front clearance gauge](front-clearance-gauge.stl) · [repeat the mesh check](check_cable_height.py)

![plug with contact snout, steel release and strain relief](renders/plug-detail.png)

![two-ended 0.5 m cable with flat twinax and straight plugs](renders/cable-coil.png)

## external slot board and enclosure

the 140 × 110 mm dock board carries a right-angle OCuLink input, a Samtec x16 slot, the four-pin peripheral power connector, a local 3.3 V regulator and reset supervisors. the slot power enters through a keyed source-selection harness. the TE 174804-1 peripheral header uses the +12 V contact and both returns. its +5 V contact is isolated. [dock KiCad project](dock.kicad_pro) · [BOM](parts.csv) · [selection and pin-by-pin harness](power.md)

![populated dock with PCIe slot, power input and OCuLink jack](renders/dock-board.png)

the 315 × 232 × 145 mm enclosure reserves space for a two-slot card up to 245 × 112 × 41 mm, a bracket, a tail support and an 80 mm fan. the cutaway shows an illustrative card and the volume reserved for the converter and PD subassembly. the screw-lock plate takes strain from the USB cable. the plate and fan pattern are modeled. converter and control wiring, final mounting hardware and closed-case thermal performance are outstanding. [enclosure and removable parts](enclosure.scad)

![external PCIe card in the dock with support and power-module reserves](renders/dock-assembly.png)

![locking USB-C cable and screws on the removable rear service plate](renders/dock-power.png)

![actual KiCad top-side solder-mask and pad renders on both boards](renders/bare-boards.png)

## link and prices

the signal path is U.2 device plug → host OCuLink jack → SFF-8611 4i cable → dock OCuLink jack → card. the reference assembly is Molex 202143-1001, a 500 mm, 85 Ω assembly with a published pin table. each signal crosses from A to B or B to A at the same contact number. host TX uses B3/4, B6/7, B15/16 and B18/19. card TX uses the matching A contacts at the host jack. host A12/A13 carry the common reference clock to dock B12/B13. host B12 carries PERST# to dock A12 and the local power-good gate. both jacks connect fourteen specified returns and four shell feet. the cable drawing shows twelve individual ground conductors. the two number-11 ground contacts lack individual conductors in its table. [full 19-path schedule](link.csv) · [Arm root and endpoint tables](https://documentation-service.arm.com/static/6347d0ba4c59b30b5177396d#page=55) · [Molex cable pinout A](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/salesdrawingpdf/202/202143/2021431001_sd.pdf#page=2) · [SFF-8612 footprint](https://members.snia.org/document/dl/51522#page=20)

US single-unit listings checked 2026-12-02. cable options below are alternatives. prices exclude shipping and tax.

| purchase | USD | design use |
|---|---:|---|
| two Amphenol G14A421211112HR jacks | $7.74 | $3.87 each, one per board. [Amphenol](https://www.amphenol-cs.com/product/g14a421211112hr.html) |
| RIITOP straight 0.5 m OCuLink cable | $21.99 | **$29.73 with two jacks**. continuity, sideband pinout, latch fit and channel require a sample. [RIITOP](https://www.riitop.com/collections/oculink-adapter-cable/products/riitop-oculink-cable-short-1-6ft-pcie-4-0-sff-8611-4i-male-to-male-cord-for-oculink-egpu-onexgpu) |
| Molex 202143-1001 0.5 m cable | $76.20 | **$83.94 with two jacks**. documented pinout, listed obsolete. confirm remaining stock and cross-vendor mating. [DigiKey part](https://www.digikey.com/en/products/detail/molex/2021431001/7556871) · [DigiKey price](https://www.digikey.com/en/videos/m/molex/molex-nano-pitch-i-o-interconnect-system-digi-key-daily) |
| RIITOP OCuLink-to-x16 adapter **including cable** | $49.99 | commercial comparison endpoint. requires 24-pin ATX and any card auxiliary leads. vendor distinguishes its eGPU cable from internal server cables. verify pinout before mixing with these boards. [RIITOP dock](https://www.riitop.com/products/oculink-egpu-adapter-oculink-sff-8612-to-pcie-x16-card-with-cable-for-egpu) |
| StarTech screw-lock 2 m 48 V / 5 A USB-C cable | $28.97 | separate PD power cable. [DigiKey](https://www.digikey.com/en/products/detail/startech-com/S2CEPR2M-USBSL-CABLE/26081005) |
| TI TPS26750EVM + TRACO TEQ 200-4812WIR | $751.83 | $313.15 + $438.68. these two prototype power modules dominate the cost. [TI EVM price](https://www.digikey.com/en/products/detail/texas-instruments/TPS26750EVM/27785469) · [TRACO price](https://www.digikey.com/en/products/detail/traco-power/TEQ-200-4812WIR/9343685) |

for a one-off disk-powered build, allow **roughly $425–$1,150** with the documented cable. that combines the $83.94 link with planning allowances of $30–60 for other board components, $60–200 for enclosure, carrier, fan and looms, and $250–800 for specialist boards and assembly. those allowances have no shop quote. the host's milled section and blind vias can move the total substantially. for the EPR prototype add **$780.80** for the two power modules and locking cable, plus the interlock hardware, charger and qualification. the engineering card, labor beyond assembly, test equipment and respins are outside these estimates.

## design review and first article

| item | current result | evidence needed |
|---|---|---|
| PCB continuity | both boards pass ERC, DRC and schematic parity with zero unconnected items. independent checks cover 19 signal paths, returns, supply isolation and dock reset. | check pin 1 on loose physical mates, then continuity on the actual cable, shell bond and all positive-rail opens. measure board-side differential impedance on the fab stack. |
| link margin | all 18 per-board P/N pairs meet the 0.01 mm planar-length target. the weakest dock pair is host TX2, near and parallel for **39.2%** on the worse leg. dock clock uses **0/2 vias**. the longest host/dock conductors measure 107.52/70.39 mm. | extract both legs including vertical delay, stubs, reference-plane changes and connector launches. include the Dell backplane and cable in the Gen3 loss/skew budget. measure common clock and reset at the endpoint. [full results](verification.txt) |
| mechanical and fab | the host uses 1.60 mm stock at the front and a 0.82 mm machined rear section. the mated plug passes the static height check. | approve drill registration at the 0.136 mm nominal peg-to-end-pad clearance. compare rear plug alignment to a known-good drive. check shell anchoring, cable load, door, latch and adjacent trays. [machining section](host-section.md) |
| R640 boot | P4/IFDET is grounded on U.2. the optional E4 clock-request strap defaults open. link power, two-wire management and wake are unused. the host drives common clock and reset. | identify the real direct NVMe root port. verify clock availability, PERST# release level and source pull-up with the dock's pull-down. record slot-power capability and baseline a low-power NIC in a native slot. [U.2 device pin assignments](https://members.snia.org/document/dl/26887) |
| power | disk input design target is 25 W at the card. the 120 W PD input targets up to 75 W at the slot. 240 W input targets up to 150 W card total with a separate 6-pin lead. | EPR interlock, sink configuration and fault tests remain open. exercise startup, brownout, detach, downgrade, inrush and auxiliary inhibit on a dummy load. verify delivered airflow and connector temperatures with the lid closed. [power budget and test conditions](power.md) |

![four signal-layer views of the weakest dock pair from the IPC-2581 export](renders/dock-lane.svg)

my first bench build would use the commercial ATX dock and its supplied cable as a comparison endpoint, after metering the pin map. that tests the custom R640 insert and the server's willingness to enumerate a NIC with one fewer new board in the loop. follow with the custom disk-powered dock on the same card. prepower the dock, cold-boot the server, check for x4 at 8 GT/s on both ends with `lspci -vv`, then repeat ten cold boots and an hour of traffic while watching for AER errors or retrains. reserve a high-power card for the qualified PD assembly and a root port with the required slot-power grant.

from the monorepo root, reproduce the checks and PNG renders in the pinned workspace. the render pipeline reads KiCad copper, mask and drills. mechanical solids come from OpenSCAD. the native projects include local simplified 3D models for the connectors, regulators and discrete packages. the illustrated card, plugs and donor carrier use dimensioned study bodies. the ZIP also includes a standalone copy of the pinned PCB tool environment in `tooling/`.

```sh
nix develop ./ai_re#pcb -c python -B ai_re/devices/r640-u2-riser/rev-b/review.py
nix develop ./ai_re#pcb -c python -B ai_re/devices/r640-u2-riser/rev-b/check_cable_height.py
nix develop ./ai_re#pcb -c python -B ai_re/devices/r640-u2-riser/rev-b/rendering/render.py
```
