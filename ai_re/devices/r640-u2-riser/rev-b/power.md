# dock power and loom

the dock takes regulated 12 v at j5. the pd controller and its high-voltage converter mount beside the dock pcb. the screw-lock plate bears the cable load. j3 is the four-pin peripheral input. all host-bay supply pins are open on the host board.

## source selection

use **one common load plug** and two keyed, shrouded source plugs inside the enclosure. build the four-pole blocks from interlocked and roll-pinned anderson pp45 housings. arrange the block as a single assembly and label both ends. change source with the server and external supplies off. wire the four load-side positions as follows.

| position | common load plug | pd loom | disk loom |
|---|---|---|---|
| 1 | dock j5.1 | fused converter +12 v | fused j4.1 |
| 2 | dock j5.2 | converter output return | j4.2 |
| 3 | optional pcie 6-pin card auxiliary +12 v | separately fused +12 v, high profile only | no contact |
| 4 | card auxiliary return | converter output return | no contact |

the aux connector is a **card-side pcie 6-pin harness**, with all supply and return contacts terminated for that connector. use a keyed pcie harness and verify its pinout at the card end. populate positions 3 and 4 only on the high-power assembly. no modular-psu pinout is assumed. connecting both external sources still leaves only one positive feed to the card. tie the cable shield to chassis at each port and connect all fourteen designated returns on each jack. cable 202143-1001 shows twelve explicit return conductors plus the assembly shielding. qualify the actual shell bond at both panels.

## pd path

1. mount the ti tps26750evm behind the locking plate with its **j4 dut port** at the panel. use its external epr power path and tpd4s480 protection. j7 (pphv xt30f) is the sink output. for single-cable startup, populate J15 and configure dead-battery safe mode. flash the sink image into the EVM EEPROM. verify cold boot from J4 alone with J1/J3/J6/J8 disconnected. the power-path controller must start from the EVM or a separately qualified pre-regulator while the card supply remains disabled. use a sink-only configuration and fit the locking end of the startech S2CEPR2M-USBSL-CABLE to the dock. its published rating is 48 v at 5 a. [locking cable datasheet](https://media.startech.com/cms/pdfs/s2cepr2m-usbsl-cable_datasheet.pdf) · [evm power paths, jumpers and dead-battery operation](https://www.ti.com/lit/ug/slvucp8a/slvucp8a.pdf#page=10) · [usb-if locking drawing](https://www.usb.org/sites/default/files/documents/usb_type-c_locking_connector_specification_rev_1_0_20160309_0.pdf)
2. j7 goes to a **dc-rated, inrush-limited switch** ahead of the traco teq 200-4812wir. use a 60 v or higher working-voltage input path and a fuse with adequate dc interruption rating. controller candidate lm5069-1 with an external 100 v linear-soa-rated fet. use the profile trip circuit below to enforce the negotiated current. hold the converter inhibited until the bulk capacitance has charged and the hot-swap stage reports power good. the evm sink switch and converter input capacitance need an inrush check together. [hot-swap controller](https://www.ti.com/product/LM5069)
3. converter terminals 5/6 are +vin, 1/2 are −vin, 11/12 are +vout, and 7/8 are −vout. strap +sense (10) and −sense (9) to the corresponding local output terminals. bolt the converter to metal and leave access to the clamps. terminal 4 shorted to −vin inhibits conversion. keep a normally closed contact across 4 and −vin until the contract is approved. [converter wiring, limits and derating](https://www.tracopower.com/sites/default/files/products/datasheets/teq200wir_datasheet.pdf)
4. split the 12 v output near the converter into a slot/fan branch and a separate optional 6-pin branch. prototype loom targets are 16 awg per branch, 12 awg for common output wiring, a 10 a slot-branch fuse and a 7.5 a aux fuse. fuses protect the loom. the 75 w slot and 75 w aux allocation also require card selection and load-step tests. mount the fuses in insulated serviceable holders.

| source and card profile | admission condition | available after 85% end-to-end conversion and 8 w overhead | planned card limit |
|---|---|---:|---:|
| pd, slot only | fixed 28, 36 or 48 v with ≥4.29 a granted, plus the slot-only hardware profile | 94 w at 120 w in | 75 w slot |
| pd, slot and 6-pin | fixed 48 v / 5 a granted | 196 w at 240 w in | 150 w combined |
| four-pin peripheral | dedicated nominal 12 v lead with 5 a branch fuse | 60 w input at 5 a before margins | 25 w card, aux disconnected |

the 85% figure is a pre-test design allowance. it covers the 12 v conversion and downstream losses. a 120 w **card** belongs on the high profile with the appropriate card auxiliary lead. 240 w denotes power at the usb-c input. a charger advertising 120 w across multiple ports may offer a smaller single-port contract.

the review build reserves the contract interlock and inrush circuit on the power-module plate. implementation must read the active fixed pdo and active rdo (registers 0x34 and 0x35), require sink role, explicit contract, adequate granted operating current and no mismatch, and default to disabled on detach, reset, communication loss or a lower contract. select the card profile **before enabling either rail**. latch off and require a cold restart after loss of an active contract. a pd config image, interlock circuit/firmware and load-step qualification are open. for a bench review use a current-limited source and dummy load before attaching an add-in card. [ti host interface manual](https://www.ti.com/lit/ug/slvucr7/slvucr7.pdf)

## input protection and power budget review

the LM5069 current-limit comparator has a 48.5–61.5 mV threshold. sized to stay below a 4.29 A contract with 0.10 A reserved upstream, its guaranteed low-corner threshold is at most 4.19 × 48.5/61.5 = 3.30 A, even with an ideal shunt. at 26 V and the assumed efficiency that supports about 65 W of card power after overhead. the 48 V / 5 A profile similarly gives at most 3.86 A guaranteed, or about 136 W at 44 V. both miss the card targets. [TI LM5069 electrical characteristics](https://www.ti.com/lit/ds/symlink/lm5069.pdf#page=6)

retain the LM5069-1 for controlled inrush, power limiting and latched fault response. the revised **proposed interlock circuit** adds an independent analog trip. put a Kelvin 10 mΩ shunt in the PPHV branch, rated at least 1 W with its hot tolerance included. use an INA293A1 (20 V/V) and TLV3201 comparator on an independently supervised control supply. aim for 0.800 V and 0.920 V thresholds, giving 4.00 A and 4.60 A nominal. select high only with a fixed 48 V / 5 A contract and an armed aux profile. physically gate the aux branch at low power even if its harness is left plugged in. comparator fault, loss of control supply, watchdog expiry and detach must drop hardware enable, inhibit the converter and latch both branches off. the LM5069 current/power limit, MOSFET SOA and timer must also survive charging the converter input capacitance at 48 V. [TI INA293](https://www.ti.com/lit/ds/symlink/ina293.pdf) · [TI TLV3201](https://www.ti.com/lit/ds/symlink/tlv3201.pdf)

| design target, pending component tolerances and load tests | slot only | slot + auxiliary |
|---|---:|---:|
| negotiated operating current, minimum | 4.29 A | 5.00 A |
| allowed total static trip error | ±3% | ±3% |
| highest trip plus 0.10 A upstream budget | 4.22 A | 4.84 A |
| lowest trip | 3.88 A | 4.462 A |
| minimum measured voltage at converter input under load for this test | 26 V | 44 V |
| card power at lowest trip, 85% conversion and 8 W overhead | 77.7 W | 158.9 W |
| engineering target for the selected card | 75 W slot | 75 W slot + 75 W aux |

the voltage floors and ±3% are design allocations. verify source droop through the actual cable, shunt and analog reference tolerances over temperature, EVM/control current, converter derating, fault propagation and transient overshoot at the PD receptacle. measure power and startup/loading on 12 V, 3.3 V and aux separately with the covers fitted. for a qualified 75 W slot card budget up to 5.5 A on slot 12 V and 3 A on 3.3 V, subject to the combined 75 W cap and any lower host grant. the auxiliary 6-pin adds up to 6.25 A at nominal 12 V on a separate branch. a 6-pin cable, a fuse and a PD input rating alone do not establish a card power limit.

the offline capture checker reads the status word and the **low 32 bits** of active PDO and RDO after stripping the TI I²C byte-count prefix. the host firmware must obtain a stable snapshot around contract-change events and compare it with the latest advertised source PDO at the selected position. EPR RDO bit 22 is called reserved in TI table 4-20 and mandatory in USB-IF’s EPR request test. compare a real analyzer trace with register readback before relying on this field. run the upper-power profile only after capturing a cold start, same-voltage lower-current renegotiation, hard reset, detach and unplug/replug with the old profile latched off. [capture checker](pd_contract.py) · [TI registers 0x1A, 0x34 and 0x35](https://www.ti.com/lit/ug/slvucr7/slvucr7.pdf#page=41) · [USB-IF EPR request field test](https://www.usb.org/sites/default/files/USB%20PD3%20CTS%20r1.4%20V5_OR.pdf#page=32)

with 150 W consumed by the card, 8 W overhead and 85% efficiency, the box can dissipate roughly 186 W. at 1.2 kg/m³ air density and a 15 °C rise, the ideal delivered airflow is about 22 CFM. select an 80 mm fan from its pressure–flow curve and measure **delivered** airflow, converter case and card hotspot under sustained load. the power bay and passive heatsink each need an actual flow path. a fan's free-air rating cannot establish those temperatures.

## disk input and sequencing

j3 is a drive-side commercial mate-n-lok header. pin 1 carries +12 v, pins 2 and 3 carry return, and pin 4 (+5 v from a pc supply) terminates on an isolated land. j4 feeds the disk loom. place its 5 a fuse immediately after the input. use a dedicated cable with suitably rated contacts. check polarity at j3 before loading it. [te header drawing](https://www.te.com/en/product-174804-1.html)

the dock derives 3.3 v locally, with 3 a allocated to the main slot rail. u2 supervises 3.3 v. u3 monitors 12 v with 267 kΩ over 10 kΩ, giving a nominal 11.22 v trip. both open-drain reset outputs hold rails_ok low. u4 combines rails_ok and the host's active-low reset release and has partial-power-down protection. r2 pulls the host input low on a disconnect. c1/c2 give roughly 1.26 s local power-on delay. prepower the dock and let that delay expire before starting the r640. warm host reset then propagates directly through u4. no remote 3.3 vaux, wake, host management bus, or live pull support is planned. scope the clock, both rails and perst# on first power-up. [supervisor timing](https://www.ti.com/lit/ds/symlink/tps3808.pdf) · [reset gate](https://www.ti.com/product/SN74LVC1G08)

