"""thunderwire card: the Thunderbolt 3/4 -> FireWire 800 adapter as a Framework Expansion Card.  THE netlist.

A fork of ../thunderwire (revision D): the same circuit behind a fixed USB-C plug instead of a
receptacle, without the status LEDs, with the bridge's flash in a thinner package.

  USB-C plug --USB4/TB3--> ASM2464PD --PCIe x1 Gen1--> FW643E-2 --1394b--> 9-pin bilingual
  5 V bus power -> input eFuse (5.4 V clamp, 2.4 A = 12 W limit) -> +5V
                -> 3V3 / 1V9 / 1V05 (TB side, always on)
                -> 3V3 switch, then 1V0 (FireWire side, gated by ASM HDDPC = "FW_EN"; the 3V3 also drops first)
                -> 11.9 V boost -> eFuse (0.46 A) -> Schottky -> VP (cable power, ~5 W)
                   (boost is shed while the 5 V input sags below 4.0 V)

Sources for every hookup are cited in ../BOM.md and ../README.md.

Resistors, capacitors and ferrite beads are house parts: c.R / c.C / c.FB take a value and a size
that catalog.py lists, and nothing else.  A part's note says what it does where it sits.
"""
from __future__ import annotations
from model import Circuit, Part, NC
import catalog
import parts
from parts import LIB, pinmap

c = Circuit()


def U(ref, lib_id, value, fp, nets, **kw):
    return c.U(ref, lib_id, value, fp, nets, pinmap(lib_id), **kw)


# parts that are used in more than one place: one description each, so that each is one BOM line
SUPERVISOR = dict(mpn="TPS3808G01DBVR", mfr="Texas Instruments", lcsc="C19653",
                  desc="Supervisor, adjustable 0.405 V sense, 300 ms fixed or capacitor-set delay, SOT-23-6")
# FW643E decoupling, capacitors per rail: Apple's counts (7 / 2 / 5 / 3 / 2), one on each supply via
N_DEC = {"+1V0_FW": 7, "+1V0A_FW": 2, "+3V3_FW": 5, "+3V3A_FW": 3, "+3V3P_FW": 2}


# =============================================================================
# Sheet: USB-C port, ESD, AC coupling, 5 V input
# =============================================================================
c.sheet = "usbc"
c.group = "usbc_conn"
# A plug, not a receptacle: there is no cable in between to cross the lanes, so the crossing is here.
# Contacts with the same number mate, and the host transmits on its TX1 (A2/A3) and TX2 (B2/B3), so the
# plug's "TX" contacts carry what the bridge receives and its "RX" contacts what the bridge sends
# (the wiring of the Type-C specification's captive cables: plug A2/A3 to the device's receiver).
# The same goes for the sideband: the host's SBU1 (its SBTX) arrives on the plug's A8 and goes to the
# bridge's SBU2 (its SBRX).  The plug has one CC contact (A5), to CC1, so the bridge always sees the
# one orientation in which UTX0/URX0 are lane 0; its CC2 stays open.  VCONN (B5) feeds the cable marker U6.
U("J1", "Connector:USB_C_Plug", "USB-C plug (TB3/USB4)", f"{LIB}:USB_C_Plug_Molex_105444_Straddle", {
    "GND": "GND", "SHIELD": "GND", "VBUS": "VBUS",
    "CC": "CC1", "VCONN": "VCONN", "D+": "USB_DP", "D-": "USB_DM", "SBU1": "SBU2", "SBU2": "SBU1",
    "TX1+": "URX0_C_P", "TX1-": "URX0_C_N", "RX1+": "UTX0_C_P", "RX1-": "UTX0_C_N",
    "TX2+": "URX1_C_P", "TX2-": "URX1_C_N", "RX2+": "UTX1_C_P", "RX2-": "UTX1_C_N",
}, mpn="105444-0001", mfr="Molex", lcsc="C134082", desc="USB Type-C plug, 22 contacts, straddle mount on a 0.8 mm board (the plug of Framework's Expansion Card reference design)")

# USB4 / TB3 high-speed lanes: TX 220 nF, RX 330 nF + 220 k bleed (USB4 / Type-C spec values,
# same as the ASMedia reference boards).  One single-line ESD diode per wire (ASMedia: no
# multi-line arrays on these pairs).
c.group = "usbc_hs"
for lane in ("0", "1"):
    for pol in ("P", "N"):
        tx_chip, tx_conn = f"UTX{lane}_{pol}", f"UTX{lane}_C_{pol}"
        rx_chip, rx_conn = f"URX{lane}_{pol}", f"URX{lane}_C_{pol}"
        c.C("220n", tx_chip, tx_conn, size="0201", note="USB4 TX AC coupling")
        c.C("330n", rx_conn, rx_chip, size="0201", note="USB4 RX AC coupling")
        c.R("220k", tx_conn, "GND", size="0201")
        c.R("220k", rx_conn, "GND", size="0201")
        for net in (tx_conn, rx_conn):
            U(c._ref("D"), "Power_Protection:TPD1E05U06DPY", "TPD1E01B04", "Package_SON:Texas_DPY0002A_0.6x1mm_P0.65mm",
              {"I/O": net, "GND": "GND"}, mpn="TPD1E01B04DPYRQ1", mfr="Texas Instruments", lcsc="C3705129",
              desc="ESD diode 0.2 pF, DPY 0402 X1SON (1.0 x 0.6 mm), rated for USB 3.1 Gen 2 / Thunderbolt 3")

c.group = "usbc_ls"
U("U3", "Power_Protection:TPD6E05U06RVZ", "TPD6E05U06", "Package_SON:Texas_R-PUSON-N14", {
    "D1+": "CC1", "D1-": NC, "D2+": "USB_DP", "D2-": "USB_DM", "D3+": "SBU1", "D3-": "SBU2",
    "GND": "GND", "NC": NC,
}, mpn="TPD6E05U06RVZR", mfr="Texas Instruments", lcsc="C962978", desc="6-channel ESD array (CC, SBU, USB 2.0; one channel spare)")

c.group = "vbus_in"
U("D20", "Power_Protection:TVS0500DRV", "TVS0500", "Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm",
  {"IN": "VBUS", "GND": "GND"}, mpn="TVS0500DRVR", mfr="Texas Instruments", lcsc="C609571", desc="5 V flat-clamp surge protector")
c.C("4.7u", "VBUS", size="0603", note="under the 10 uF Type-C sink limit")
c.C("100n", "VBUS")
# Input eFuse.  20 V tolerant (a 5 V TVS alone leaves the 6 V parts behind it exposed), clamps +5V
# to 5.4 V, soft-starts the bulk capacitance (cSnkBulk), blocks reverse current once VBUS is gone,
# and caps what the adapter can pull from the host: 40.2k -> 2.27 / 2.42 / 2.57 A (min/typ/max),
# i.e. the 12 W a bus-powered USB4/TB3 device with a detachable cable may take.
U("U4", f"{LIB}:TPS25200DRV", "TPS25200", "Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm", {
    "IN": "VBUS", "OUT": "+5V", "EN": "VBUS_ON", "ILIM": "VBUS_ILIM", "~{FAULT}": NC, "GND": "GND",   # open drain, not used
}, mpn="TPS25200DRVR", mfr="Texas Instruments", lcsc="C128401",
  desc="5 V eFuse: 20 V tolerant input, 5.4 V output clamp, adjustable current limit, soft start")
c.R("100k", "VBUS", "VBUS_ON", note="EN = VBUS/2: on above ~3.8 V, stays under the 7 V pin limit while the TVS clamps")
c.R("100k", "VBUS_ON", "GND")
c.R("40.2k", "VBUS_ILIM", "GND", note="input current limit 2.4 A")
c.C("22u", "+5V", size="0805")
# VBUS sense for the ASM2464PD (5 V tolerant pin, divided like the reference design)
c.R("4.7k", "VBUS", "ASM_VBUS")
c.R("10k", "ASM_VBUS", "GND")
c.C("1u", "ASM_VBUS")

# =============================================================================
# Sheet: ASM2464PD USB4/Thunderbolt -> PCIe bridge
# =============================================================================
c.sheet = "tb"
c.group = "asm"
asm_nets = {
    "UTXP0": "UTX0_P", "UTXN0": "UTX0_N", "URXP0": "URX0_P", "URXN0": "URX0_N",
    "UTXP1": "UTX1_P", "UTXN1": "UTX1_N", "URXP1": "URX1_P", "URXN1": "URX1_N",
    "UDP": "USB_DP", "UDM": "USB_DM", "CC1": "CC1", "CC2": NC, "SBU1": "SBU1", "SBU2": "SBU2",
    "VBUS": "ASM_VBUS",
    "RST#": "ASM_RST#", "TEST_EN": "ASM_TEST_EN", "UREXT": "ASM_REXT", "XI": "ASM_XI", "XO": "ASM_XO",
    "UART_TX": "ASM_UART_TX", "UART_RX": "ASM_UART_RX", "I2C_CLK_P": NC, "I2C_DATA_P": NC,
    "SPI_CS#": "SPI_CS#", "SPI_CLK": "SPI_CLK", "SPI_DO": "SPI_MOSI", "SPI_DI": "SPI_MISO",
    "HDDPC": "ASM_HDDPC",
    "PTXP0": "PCIE_TX_P", "PTXN0": "PCIE_TX_N", "PRXP0": "PCIE_RX_P", "PRXN0": "PCIE_RX_N",
    "REFCLKP0": "PCIE_CLK_P", "REFCLKN0": "PCIE_CLK_N", "PERST0#": "PCIE_PERST#",
    "GPIO2": "PCIE_PRSNT#", "GPIO8": "PCIE_CLKREQ#", "GPIO22": "PCIE_WAKE#",
    "VDD": "+1V05", "VCCL": "+1V9", "VCCH": "+3V3", "VCCA33": "+3V3A", "GND": "GND", "GNDA": "GND",
    "NC": NC,
}
for lane in "123":
    for n in ("PTXP", "PTXN", "PRXP", "PRXN"):
        asm_nets[n + lane] = NC
for g in (0, 1, 3, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27):      # GPIO15 would drive a port LED
    asm_nets[f"GPIO{g}"] = NC
U("U1", f"{LIB}:ASM2464PD", "ASM2464PD", f"{LIB}:ASMedia_FCCSP-273_10x10mm", asm_nets,
  mpn="ASM2464PD", mfr="ASMedia", desc=parts.SYMS["ASM2464PD"]["desc"])

c.group = "asm_misc"
c.R("12.1k", "ASM_REXT", "GND", note="REXT")
c.R("4.7k", "ASM_TEST_EN", "GND")
c.R("100k", "+3V3", "ASM_RST#")
c.C("1u", "ASM_RST#", note="power-on reset RC, 100 ms")
# A TPS6282x PG pin may sink 1 mA at most (absolute maximum).  4.7k keeps the discharge of the 1 uF at
# 0.7 mA and still holds RST# at 0.15 V against the 100k pull-up.
c.R("4.7k", "PG_CORE", "ASM_RST#", note="1V9 / 1V05 power-good (open drain): holds reset, discharges the RC in 5 ms on a dip")
# straps (both stuffing options are on the board; chip-default levels are fitted)
c.R("4.7k", "+3V3", "SPI_MOSI", note="strap GPIO5/SKT_DET = H (PCIe hot-plug support, chip default)")
c.R("4.7k", "SPI_MOSI", "GND", dnp=True, note="strap GPIO5/SKT_DET = L option")
c.R("4.7k", "+3V3", "ASM_UART_TX", note="strap UART_TX/MEMREPAIR = H (chip default)")
c.R("4.7k", "ASM_UART_TX", "GND", dnp=True, note="strap UART_TX/MEMREPAIR = L option")
c.R("0", "+3V3", "+3V3A", note="VCCA33 feed; swap for a bead if noisy")
c.C("2.2u", "+3V3A", size="0201", note="VCCA33, under the BGA")

c.group = "asm_xtal"
U("Y1", "Device:Crystal_GND24", "25MHz", "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
  {"1": "ASM_XI", "3": "ASM_XO", "G": "GND"}, mpn="X322525MOB4SI", mfr="YXC", lcsc="C9006",
  desc="Crystal 25.000 MHz, CL 12 pF, +/-10 ppm, 3225 4-pad")
c.C("10p", "ASM_XI", "ASM_XO", note="differential-mode crystal load, datasheet CX")

c.group = "asm_flash"
U("U2", "Memory_Flash:W25Q32JVSS", "W25Q32JV", "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", {
    "~{CS}": "SPI_CS#", "CLK": "SPI_CLK", "DI/IO_{0}": "SPI_MOSI", "DO/IO_{1}": "SPI_MISO",
    "~{WP}/IO_{2}": "SPI_WP#", "~{HOLD}/~{RESET}/IO_{3}": "SPI_HOLD#", "VCC": "+3V3", "GND": "GND",
}, mpn="W25Q32JVSNIQ", mfr="Winbond", lcsc="C5355146", desc="32 Mbit SPI NOR flash, SOIC-8 150 mil, 1.75 mm high (ASM2464PD firmware; clip-programmable)")
c.R("4.7k", "+3V3", "SPI_WP#")
c.R("4.7k", "+3V3", "SPI_HOLD#")
c.C("100n", "+3V3")

c.group = "asm_pcie"
c.C("220n", "PCIE_TX_P", "PCIE_TX_C_P", size="0201", note="PCIe AC coupling")
c.C("220n", "PCIE_TX_N", "PCIE_TX_C_N", size="0201", note="PCIe AC coupling")
c.R("100k", "PCIE_PERST#", "GND")
c.C("10n", "PCIE_PERST#", note="glitch filter (the gate behind it has Schmitt-trigger inputs)")
# PERST# reaches the FW643E only once its own rails have been good for 300 ms (U22).  The gate
# runs from the FireWire rail and has Ioff inputs, so the bridge cannot back-drive a dark chip.
# Both inputs are slow (an open drain on a 10 k pull-up, a wire with a glitch filter), slower than
# the 10 ns/V a plain LVC input allows, hence the configurable gate with Schmitt-trigger inputs:
# Y = IN2 ? IN0 : IN1, an AND of IN0 and IN2 with IN1 at ground.
U("U5", "74xGxx:74LVC1G97", "74LVC1G97", "Package_TO_SOT_SMD:SOT-363_SC-70-6",
  {"IN0": "PCIE_PERST#", "IN1": "GND", "IN2": "FW_RST#", "Y": "LSI_PERST#", "VCC": "+3V3_FW", "GND": "GND"},
  mpn="74LVC1G97DW-7", mfr="Diodes Incorporated", lcsc="C460532",
  desc="Configurable gate, Schmitt-trigger inputs, Ioff, SC-70-6 (as an AND: PERST# qualified by FireWire-side power-good)")
c.C("100n", "+3V3_FW")
c.R("100k", "LSI_PERST#", "GND")
c.R("10k", "+3V3", "PCIE_WAKE#")
# CLKREQ# is asserted for as long as the FireWire side has its 3.3 V, so the reference clock is
# requested from the moment the rail is up: 300 ms and more before PERST# lets go (PCIe wants the
# clock stable 100 us before that; Apple asserts CLKREQ# 60 ms ahead of the reset).
U("Q1", "Transistor_FET:BSS138", "BSS138W", "Package_TO_SOT_SMD:SOT-323_SC-70",
  {"G": "+3V3_FW", "S": "GND", "D": "PCIE_CLKREQ#"}, mpn="LBSS138WT1G", mfr="LRC", lcsc="C383201",
  desc="N-MOSFET 50 V 0.2 A SOT-323 (pulls CLKREQ# low while the 1394 side is powered)")
c.R("10k", "+3V3", "PCIE_CLKREQ#")
c.R("1k", "PCIE_CLKREQ#", "GND", dnp=True, note="fit to force CLKREQ# low (REFCLK requested all the time): 0.3 V against the 10k pull-up")
c.R("0", "LSI_CLKREQ#", "PCIE_CLKREQ#", dnp=True, note="CLKREQ# from the FW643E itself (open drain; remove Q1)")
c.R("1k", "PCIE_PRSNT#", "GND", note="device present")
# FireWire-side power enable.  HDDPC is the bridge's "downstream device power" output.  The pin has
# a weak internal pull-up (57-129 k) while the chip is in reset, hence the stiff pull-down.
c.R("470", "ASM_HDDPC", "FW_EN", note="FW_EN follows HDDPC (default). REMOVE before fitting the force-on link")
c.R("0", "+3V3", "FW_EN", dnp=True, note="force the FireWire side always on (only with the 470R removed)")
c.R("4.7k", "FW_EN", "GND")

# No LEDs on the card: nothing of it but the socket shows once it is in the laptop.
c.group = "asm_tp"
c.TP("ASM_UART_TX", "UART_TX")
c.TP("ASM_UART_RX", "UART_RX")
c.TP("ASM_RST#", "RST#")

# Under-BGA decoupling: 0201 parts that sit straight across a power via and its neighbouring ground
# via (0.65 mm apart); bulk 0603 parts just outside the package shadow.
UB = "under the BGA, across a via pair"
c.group = "asm_dec_1v05"
for _ in range(2):
    c.C("22u", "+1V05", size="0603")
for _ in range(8):
    c.C("2.2u", "+1V05", size="0201", note=UB)
c.group = "asm_dec_1v9"
c.C("10u", "+1V9", size="0603")
for _ in range(5):
    c.C("2.2u", "+1V9", size="0201", note=UB)
c.group = "asm_dec_3v3"
c.C("10u", "+3V3", size="0603")
for _ in range(3):
    c.C("2.2u", "+3V3", size="0201", note=UB)

# =============================================================================
# Sheet: FW643E-2 PCIe -> 1394b OHCI + PHY
# =============================================================================
# There is no public datasheet for this chip.  The ball assignment and every hookup below follow the
# FW643E-2 pages of Apple logic-board schematics (MacBook Pro 13-inch boards and the Thunderbolt
# Display), which are not part of this repository.  BOM.md says what was taken from where and what
# is inferred.
c.sheet = "fw"
c.group = "lsi"
lsi_nets = {
    "PCIE_RXD0P": "PCIE_TX_C_P", "PCIE_RXD0N": "PCIE_TX_C_N", "PCIE_TXD0P": "LSI_TX_P", "PCIE_TXD0N": "LSI_TX_N",
    "REFCLKP": "PCIE_CLK_P", "REFCLKN": "PCIE_CLK_N", "PERST#": "LSI_PERST#", "CLKREQN": "LSI_CLKREQ#",
    "WAKE#": NC, "FW_RESET#": "LSI_POR#", "SCL": "FW_SCL", "SDA": "FW_SDA",       # WAKE#: open drain, not routed to the bridge
    "XI": "LSI_XI", "XO": "LSI_XO", "R0": "LSI_R0", "REXT": "LSI_REXT", "TPCPS": "LSI_CPS",
    "DS0": "LSI_DS02", "DS1": "LSI_DS1", "DS2": "LSI_DS02", "VAUX_DETECT": "LSI_VAUX_DET", "TRST#": "LSI_TRST#",
    # port 1 is the one in use, as on the MacBook Pro boards
    "TPA1P": "TPA_P", "TPA1N": "TPA_N", "TPB1P": "TPB_P", "TPB1N": "TPB_N", "TPBIAS1": "TPBIAS",
    "VDD10": "+1V0_FW", "VP": "+1V0A_FW", "VDD33": "+3V3_FW", "VREG_PWR": "+3V3_FW",
    "VDDH": "+3V3A_FW", "VP25": "+3V3P_FW", "VSS": "GND", "VREG_VSS": "GND",
}
# Left open, as on every Apple board (a test point or nothing): the two unused ports ("all unused port
# signals TP/NC", per LSI), the regulator-controller outputs (the 1.0 V comes from U13, not from a
# pass transistor on OCR_CTL_V10), REGCTL (internal pull-down; its pull-up is drawn as an unfitted
# option on the Apple boards looked at), the test controller, SCIF and the factory test pins.
for n in ("TPA0P", "TPA0N", "TPB0P", "TPB0N", "TPBIAS0", "TPA2P", "TPA2N", "TPB2P", "TPB2N", "TPBIAS2",
          "OCR_CTL_V10", "OCR_CTL_V12", "REGCTL", "VAUX_DISABLE", "TCK", "TDI", "TDO", "TMS",
          "SCIFCLK", "SCIFDAIN", "SCIFDOUT", "SCIFMC", "SE", "SM", "MODE_A", "CE", "JASI_EN", "FW620#",
          "NAND_TREE", "AVREG", "VBUF", "ATBUSB", "ATBUSH", "ATBUSN"):
    lsi_nets[n] = NC
U("U20", f"{LIB}:FW643E", "L-FW643E-2", f"{LIB}:LSI_FW643E_BGA-127_7x7mm_P0.5mm", lsi_nets,
  mpn="L-FW643E-2", mfr="LSI (Agere)", desc=parts.SYMS["FW643E"]["desc"],
  note="not stocked by authorised distributors: brokers or a donor board")

c.group = "lsi_pcie"
c.C("220n", "LSI_TX_P", "PCIE_RX_P", size="0201", note="PCIe AC coupling (Apple: 100 nF; an 0201 fits between the 0.5 mm balls)")
c.C("220n", "LSI_TX_N", "PCIE_RX_N", size="0201", note="PCIe AC coupling")

c.group = "lsi_strap"
# Data-strobe straps, one per port.  The pins have internal 100 k pull-downs: low is bilingual (1394b
# beta and legacy), high is legacy data-strobe only, which is what LSI wants on an unused port.
# The two unused ports share one pull-up (4.7 k against two times 100 k: 3.0 V): their balls are diagonal
# neighbours, so only one wire has to leave the package.
c._ref("R")                                  # port 0 had one of its own; the number stays unused
c.R("10k", "LSI_DS1", "GND", note="port 1 bilingual")
c.R("4.7k", "+3V3_FW", "LSI_DS02", note="unused ports 0 and 2 -> data-strobe only")
c.R("10k", "+3V3_FW", "LSI_VAUX_DET", note="as on every Apple board (the pin has an internal pull-down)")
c.R("10k", "LSI_TRST#", "GND", note="holds the test controller in reset")
# Power-on reset pin (internal 100 k pull-up).  Apple fits this network on every board and notes that
# LSI allows leaving it out; PERST# resets the chip as well.
c.C("330n", "LSI_POR#", size="0201", note="power-on reset delay against the internal 100 k pull-up")
c.R("453k", "LSI_POR#", "GND", note="discharges the reset capacitor (Apple: 470 k)")

c.group = "lsi_ref"
# The two reference resistors: 0201, on the back, each on the via of its ball.
c.R("191", "LSI_REXT", "GND", size="0201", note="PCIe SerDes reference: Apple's value, 1 %; on its via under the BGA")
c.R("2.94k", "LSI_R0", "GND", size="0201", note="1394 PHY bias: Apple's value, 1 %; on its via under the BGA")

c.group = "lsi_xtal"
# Apple: a 24.576 MHz 3225 crystal, 22 pF to ground on each side, 412 ohm in series with XO.  Here two
# 18 pF and 470 ohm with a 12 pF crystal (the one 24.576 MHz 3225 crystal that LCSC stocks in depth): 9 pF
# from the capacitors plus about 3 pF of pins and copper.  Calculated, not measured.
U("Y2", "Device:Crystal_GND24", "24.576MHz", "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
  {"1": "LSI_XI", "3": "LSI_XO_X", "G": "GND"}, mpn="X322524576MOB4SI", mfr="YXC", lcsc="C70568",
  desc="Crystal 24.576 MHz, CL 12 pF, +/-10 ppm, 3225 4-pad")
c.C("18p", "LSI_XI", note="crystal load")
c.C("18p", "LSI_XO_X", note="crystal load")
c.R("470", "LSI_XO", "LSI_XO_X", note="limits the crystal drive (Apple: 412 ohm)")

c.group = "lsi_rom"
# Configuration / GUID EEPROM: an option.  The MacBook Pro boards have none (SCL pulled down, SDA open;
# the host firmware supplies the GUID); the Thunderbolt Display has a 24C02 with 4.7 k pull-ups.  The
# image format is not public, so the board is built the first way and keeps the footprints for the
# second: remove the SCL pull-down, fit U21, both pull-ups and the capacitor.
c.R("10k", "FW_SCL", "GND", note="no EEPROM (default). REMOVE before fitting U21")
U("U21", "Memory_EEPROM:24AA02-OT", "24LC02B", "Package_TO_SOT_SMD:SOT-23-5",
  {"SCL": "FW_SCL", "SDA": "FW_SDA", "WP": "GND", "V_{CC}": "+3V3_FW", "V_{SS}": "GND"},
  mpn="24LC02BT-I/OT", mfr="Microchip", dnp=True,
  desc="2 kbit I2C EEPROM, SOT-23-5 (1394 GUID / OHCI configuration; option)")
c.R("4.7k", "+3V3_FW", "FW_SCL", dnp=True, note="EEPROM option")
c.R("4.7k", "+3V3_FW", "FW_SDA", dnp=True, note="EEPROM option")
c.C("100n", "+3V3_FW", dnp=True, note="EEPROM option")
c.TP("FW_SCL", "SCL")
c.TP("FW_SDA", "SDA")

c.group = "lsi_reset"
# PERST# stays low until both FireWire-side rails are up and 300 ms have passed (Apple: a supervisor on
# the 1.0 V rail, 60 ms).  SENSE watches the 3.3 V; the 1.0 V converter's open-drain power-good holds MR
# low until that rail is in regulation (MR has its own 90 k pull-up to VDD, and the converter pulls PG
# low while it is disabled).  CT pulled to VDD gives the fixed delay, 180 ms at worst.
U("U22", "Power_Supervisor:TPS3808DBV", "TPS3808G01", "Package_TO_SOT_SMD:SOT-23-6", {
    "VDD": "+3V3_FW", "SENSE": "FW_RST_SNS", "~{MR}": "PG_1V0", "CT": "FW_RST_CT", "~{RESET}": "FW_RST#", "GND": "GND",
}, note="PERST# gate: released 300 ms after +3V3_FW is above 2.92 V and the 1.0 V converter reports power-good", **SUPERVISOR)
c.R("75k", "+3V3_FW", "FW_RST_SNS", note="0.405 V x (1 + 75/12.1) = 2.92 V, clear of the rail's 3.19 V minimum")
c.R("12.1k", "FW_RST_SNS", "GND")
c.R("100k", "+3V3_FW", "FW_RST_CT", note="CT to VDD through 40k-200k: fixed 300 ms")
c.R("10k", "+3V3_FW", "FW_RST#")
c.C("100n", "+3V3_FW")

# Decoupling: Apple's counts, a capacitor on each supply via under the package (19 capacitors on the
# 26 supply vias: the seven without sit beside the package, one of them under its ferrite bead) and one ferrite bead
# per analog supply.  Apple fits 1 uF 0402; a 0402 pad does not fit between vias 0.5 mm apart, so these are the
# 2.2 uF 0201 parts that sit under the bridge as well (about the same capacitance once biased at 3.3 V,
# more at 1.0 V).  VREG_PWR shares a via, and its capacitor, with the VDD33 ball next to it.
LB = "on its via under the BGA"
c.group = "lsi_dec_10"
for _ in range(N_DEC["+1V0_FW"]):
    c.C("2.2u", "+1V0_FW", size="0201", note="VDD10: digital core, 110 mA; " + LB)
c.FB("120R", "+1V0_FW", "+1V0A_FW")
for _ in range(N_DEC["+1V0A_FW"]):
    c.C("2.2u", "+1V0A_FW", size="0201", note="VP: PCIe SerDes 1.0 V, 25 mA; " + LB)
c.group = "lsi_dec_33"
c.C("10u", "+3V3_FW", size="0603", note="bulk behind the load switch")
for _ in range(N_DEC["+3V3_FW"]):
    c.C("2.2u", "+3V3_FW", size="0201", note="VDD33 / VREG_PWR: I/O, 7 mA; " + LB)
c.FB("120R", "+3V3_FW", "+3V3A_FW")
for _ in range(N_DEC["+3V3A_FW"]):
    c.C("2.2u", "+3V3A_FW", size="0201", note="VDDH: 1394 PHY, 114 mA; " + LB)
c.FB("120R", "+3V3_FW", "+3V3P_FW")
for _ in range(N_DEC["+3V3P_FW"]):
    c.C("2.2u", "+3V3P_FW", size="0201", note="VP25: PCIe SerDes 3.3 V, 17 mA; " + LB)

# =============================================================================
# Sheet: 1394b port, termination, protection, cable power
# =============================================================================
c.sheet = "port"
c.group = "fw_conn"
U("J2", f"{LIB}:FW800_Receptacle", "1394b 9-pin bilingual", f"{LIB}:FW800_Receptacle_YWF_PI4FW-R22B-003", {
    "TPA+ [4]": "TPA_P", "TPA- [3]": "TPA_N", "TPA(R) [5]": "TPA_REF",
    "TPB+ [2]": "TPB_P", "TPB- [1]": "TPB_N", "TPB(R) [9]": "GND",
    "VP [8]": "FW_VP", "VG [6]": "GND", "SC [7]": NC, "SHIELD": "GND",
}, mpn="PI4FW-R22B-003", mfr="YWF (Yuwenfa)", lcsc="C55061496",
  desc="IEEE 1394b 9-pin bilingual receptacle, right-angle SMT (alt: Adam Tech MFW-D-S-RA-SMT-2)")
# pair shields per the 1394TA design guide: TPA(R) HF-coupled, TPB(R) solid
c.R("1M", "TPA_REF", "GND")
c.C("100n", "TPA_REF")
# The socket's shell goes straight onto the ground planes at its six legs.  (The parent joins the two through
# one 0 ohm link at the end of 22 mm of thin track: several nH between a cable discharge and ground.)
c._ref("R")                                  # that link's number stays unused: the parts after it keep the parent's designators

c.group = "fw_term"
# 1394b bilingual termination as on the Apple FW643E boards: 56.2 ohm per leg, TPA to TPBIAS (0.33 uF),
# TPB to 5 k in parallel with a few hundred pF (Apple: 4.99 k and 220 pF).
for leg, cm in (("TPA_P", "TPBIAS"), ("TPA_N", "TPBIAS"), ("TPB_P", "TPB_CM"), ("TPB_N", "TPB_CM")):
    c.R("56.2", leg, cm, note="1394 termination")
c.C("330n", "TPBIAS", size="0201", note="0.33 uF with a PHY that is not TI's (1394 TA design guide, item 3.2; Apple fits the same), 1 uF only with TI's")
for _ in range(2):
    c.R("10k", "TPB_CM", "GND", note="two in parallel: the 5 k of the TPB common-mode termination")
c.C("270p", "TPB_CM", note="TPB common-mode termination")

c.group = "fw_esd"
U("U23", "Power_Protection:TPD4S1394", "TPD4S1394", f"{LIB}:TI_DQL_X2SON-8_2.0x1.4mm_P0.5mm", {
    "8": "TPA_P", "7": "TPA_N", "6": "TPB_P", "5": "TPB_N",
    "VCC": "+3V3_FW", "GND": "GND", "VCLMP": NC, "FWPWR_EN": "FWPWR_EN",   # VCLMP: trip reference, left open (SLVA449)
}, mpn="TPD4S1394DQLR", mfr="Texas Instruments", lcsc="C2867395",
  desc="FireWire ESD clamp + live-insertion (late-VG) detector: cuts cable power on a fault")
c.C("100n", "+3V3_FW")
c.R("10k", "FWPWR_EN", "GND", note="keeps the eFuse off while the clamp IC is unpowered (pulls EN/UVLO to 0.5 V through D26)")

c.group = "fw_vp"
U("U24", "Power_Management:TPS2596xx", "TPS259631", "Package_SO:TI_SO-PowerPAD-8", {
    "VIN": "+12V_BST", "OUT": "FW_VP_SW", "EN/UVLO": "FW_UVLO", "OVLO/OVCSEL": "FW_OVLO",
    "dV/dT": "FW_DVDT", "ILM": "FW_ILM", "~{FLT}": NC, "GND": "GND",      # FLT: open drain, not used
}, mpn="TPS259631DDAR", mfr="Texas Instruments", lcsc="C2155778", desc="19 V eFuse, adjustable current limit, auto-retry (cable power)")
c.R("1k", "FW_ILM", "FW_ILM_M", note="2 x 1k: cable-power limit 0.46 A (903/R + 0.011)")
c.R("1k", "FW_ILM_M", "GND")
c.C("100n", "FW_DVDT", note="0.44 V/ms turn-on (2.11 uA x 20.9 / C): 12 V in 27 ms")
# The switch closes only while the boost output is valid (9.8 V rising / 8.9 V falling), opens
# above 13.7 V, and the clamp IC's fault output pulls the same node low through D26.  The pins leak
# 0.1 uA at most, 1 % of a threshold through this string.
c.R("1M", "+12V_BST", "FW_UVLO", note="1.2 V at EN/UVLO = 9.8 V")
c.R("40.2k", "FW_UVLO", "FW_OVLO")
c.R("100k", "FW_OVLO", "GND", note="1.2 V at OVLO = 13.7 V")
U("D26", "Diode:1N4148WS", "1N4148WS", "Diode_SMD:D_SOD-323", {"A": "FW_UVLO", "K": "FWPWR_EN"},
  mpn="1N4148WS", mfr="JSCJ", lcsc="C2128", desc="Switching diode SOD-323 (late-VG fault opens the cable-power switch)")
c.C("100n", "FW_VP_SW", note="kept small: this charge feeds a port fault")
U("D22", "Device:D_Schottky", "PMEG6020ER", "Diode_SMD:D_SOD-123F", {"A": "FW_VP_SW", "K": "FW_VP_F"},
  mpn="PMEG6020ER,115", mfr="Nexperia", lcsc="C98663", desc="Schottky 60 V 2 A SOD-123W (blocks other power providers on the bus)")
c.FB("120R", "FW_VP_F", "FW_VP", note="0.46 A through a 2 A part")
c.C("100n", "FW_VP", note="50 V: another node may put up to 30 V on the bus")
c.C("10n", "FW_VP")
U("D23", "Device:D_TVS", "SMF33A", "Diode_SMD:D_SOD-123F", {"A1": "FW_VP", "A2": "GND"},
  mpn="SMF33A", mfr="Littelfuse", lcsc="C720059", desc="TVS 33 V standoff, SOD-123FL (cable-power transients)")
c.R("100k", "FW_VP_SW", "LSI_CPS_M", note="2 x 100k: cable power sense (Apple: 200 k), on our side of D22 so that a powered peer cannot pump the dark chip through TPCPS")
c.R("100k", "LSI_CPS_M", "LSI_CPS")
c.TP("FW_VP", "VP")

# =============================================================================
# Sheet: power
# =============================================================================
c.sheet = "power"
BUCK_FP = "Package_SON:Texas_VSON-HR-8_1.5x2mm_P0.5mm"
BUCK_L = "Inductor_SMD:L_Murata_DFE201610P"


def buck(ref, rail, r_top, en, pg, grp, load, r_bot="100k"):
    """One TPS62823 cell.  The 3 A part on every rail: the 1 A and 2 A parts of the family have the
    same package, pinout and feedback, and the inductor is rated for the 3 A part's current limit."""
    c.group = grp
    sw, fb = f"SW_{ref}", f"FB_{ref}"
    vout = 0.6 * (1 + catalog.ohms(r_top) / catalog.ohms(r_bot))
    U(ref, "Regulator_Switching:TPS62823DLC", "TPS62823", BUCK_FP, {
        "VIN": "+5V", "EN": en, "SW": sw, "FB": fb, "PG": pg, "AGND": "GND", "PGND": "GND", "NC": NC,
    }, mpn="TPS62823DLCR", mfr="Texas Instruments", lcsc="C2693497", desc="5.5 V 3 A synchronous buck, 2.2 MHz, VSON-HR-8",
      note=f"{rail}: {vout:.3f} V, {load}")
    c.L("470n", sw, rail, BUCK_L, mpn="DFE201612E-R47M=P2", mfr="Murata", lcsc="C668312", desc="Inductor 470 nH 5 A 2016")
    c.R(r_top, rail, fb, note=f"feedback: 0.6 V x (1 + {r_top} / {r_bot}) = {vout:.3f} V")
    c.R(r_bot, fb, "GND", note="feedback")
    c.C("120p", rail, fb, note="feed-forward (TPS6282x 9.2.2.3)")
    c.C("10u", "+5V", size="0603")
    c.C("22u", rail, size="0603")


buck("U10", "+3V3", "453k", "+5V", "PG_3V3", "pwr_3v3", "about 0.6 A")
c.R("100k", "+3V3", "PG_3V3")
# VCCL is 1.85 to 1.95 V: 1 % from the regulator and 0.1 % resistors keep 1.894 V inside 1.872-1.916 V.
# (220k / 102k because both are stocked by the thousand at 0.1 %; the 324k of 324k / 150k is not.)
buck("U11", "+1V9", "220k", "PG_3V3", "PG_CORE", "pwr_1v9", "ASM VCCL, 0.46 A", r_bot="102k")
buck("U12", "+1V05", "75k", "PG_3V3", "PG_CORE", "pwr_1v05", "ASM core, 1.8 A")
# FireWire side: the 3.3 V first, the 1.0 V core after it.  The 1394 TA design guide (FW643 section,
# item 4.25) wants VDD33 within 10 % of 3.3 V before VDD10 reaches 40 %, or the chip's reset held low
# until the 3.3 V is there; this board does both.  FW_EN high -> load switch on, 3.3 V up in about
# 1 ms -> EN_1V0 follows the rail through 100k / 100n and crosses the converter's threshold (0.4 to
# 1.0 V) 0.7 to 3 ms after the rail is up -> 1.0 V -> power-good releases the supervisor's MR ->
# 300 ms -> PERST#.  FW_EN low -> 3.3 V switched off and discharged (under 2 ms) -> the 1.0 V follows
# 11 to 21 ms later.  The Thunderbolt Display derives its 1.0 V from the 3.3 V, the same order.
buck("U13", "+1V0_FW", "100k", "EN_1V0", "PG_1V0", "pwr_1v0", "FW643E core and SerDes, 0.14 A", r_bot="150k")
c.R("100k", "+3V3_FW", "EN_1V0", note="the 1.0 V converter is enabled from the 3.3 V rail: 3.3 V first (design guide item 4.25)")
c.C("100n", "EN_1V0", note="10 ms with the 100k: the 1.0 V starts once the 3.3 V is up")
c.R("100k", "+3V3_FW", "PG_1V0", note="power-good pull-up (in parallel with the 90 k inside the supervisor's MR pin)")

c.group = "pwr_fw33"
U("U15", f"{LIB}:TPS22919DCK", "TPS22919", "Package_TO_SOT_SMD:SOT-363_SC-70-6", {
    "IN": "+3V3", "ON": "FW_EN", "OUT": "+3V3_FW", "QOD": "+3V3_FW", "GND": "GND", "NC": NC,   # QOD on OUT: 24 ohm discharge
}, mpn="TPS22919DCKR", mfr="Texas Instruments", lcsc="C2149796", desc="1.5 A load switch, controlled rise (3.3 V to the FireWire side, the first rail up)")
c.C("1u", "+3V3")

c.group = "pwr_boost"
U("U16", "Regulator_Switching:TPS61089", "TPS61089", "Package_DFN_QFN:Texas_VQFN-RNR0011A-11", {
    "VIN": "+5V", "EN": "BST_EN", "SW": "SW_BST", "BOOT": "BST_BOOT", "FSW": "BST_FSW", "VCC": "BST_VCC",
    "FB": "BST_FB", "COMP": "BST_COMP", "ILIM": "BST_ILIM", "VOUT": "+12V_BST", "GND": "GND",
}, mpn="TPS61089RNRR", mfr="Texas Instruments", lcsc="C165129", desc="12.6 V 7 A synchronous boost, VQFN-11", note="5 V -> 11.9 V cable power")
c.L("2.2u", "+5V", "SW_BST", "Inductor_SMD:L_Coilcraft_XAL4020-XXX", mpn="XAL4020-222MEC", mfr="Coilcraft", lcsc="C3151182",
    desc="Inductor 2.2 uH 5.6 A 4x4x2 mm")
c.C("100n", "BST_BOOT", "SW_BST")
c.R("150k", "BST_FSW", "SW_BST", note="0.9 MHz: 1/f = R x 24 pF / 4 + 86 ns x Vout / Vin")
c.C("10u", "BST_VCC", size="0603", note="VCC (5.8 V): more than 1 uF effective")
c.R("100k", "+12V_BST", "BST_FB", note="1.212 V x (1 + 100/11.3) = 11.94 V; 11.5-12.4 V over tolerance, under the 12.6 V limit")
c.R("11.3k", "BST_FB", "GND")
# The boost runs only while the FireWire rails are up AND the 5 V input holds 4.0 V: a host that
# cannot feed the cable load loses the cable power (retry every 0.3 s), not the Thunderbolt link.
c.R("10k", "+3V3_FW", "BST_EN")
U("U18", "Power_Supervisor:TPS3808DBV", "TPS3808G01", "Package_TO_SOT_SMD:SOT-23-6", {
    "VDD": "+3V3", "SENSE": "VIN_SNS", "~{MR}": "+3V3", "CT": "VIN_CT", "~{RESET}": "BST_EN", "GND": "GND",
}, note="input-sag load shedding for the boost", **SUPERVISOR)
c.R("100k", "+5V", "VIN_SNS", note="0.405 V x (1 + 100/11.3) = 3.99 V")
c.R("11.3k", "VIN_SNS", "GND")
c.R("100k", "+3V3", "VIN_CT", note="CT to VDD: fixed 300 ms before the boost may restart")
c.C("100n", "+3V3")
# Compensation (TPS61089 8.2.2.7, calculated, not measured): 40.2k puts the crossover at 20-40 kHz for
# 15-30 uF of output capacitance left under 12 V bias, well under a fifth of the right-half-plane
# zero (300 kHz at full load).  The high-frequency capacitor on COMP works out under 10 pF, which the
# datasheet says to leave out.
c.R("40.2k", "BST_COMP", "BST_COMP_RC", note="loop compensation (calculated)")
c.C("10n", "BST_COMP_RC", note="loop compensation (calculated)")
c.R("220k", "BST_ILIM", "GND", size="0201", note="4.7 A switch current limit (1,030,000 / R); the inductor saturates at 5.6 A")
c.C("22u", "+5V", size="0805")
c.C("100n", "+5V")
for _ in range(3):
    c.C("22u", "+12V_BST", size="0805")

c.group = "pwr_tp"
for net, name in (("+5V", "5V"), ("+3V3", "3V3"), ("+1V9", "1V9"), ("+1V05", "1V05"), ("+3V3_FW", "3V3_FW"),
                  ("+1V0_FW", "1V0_FW"), ("+12V_BST", "12V"), ("GND", "GND"), ("FW_EN", "FW_EN")):
    c.TP(net, name)

# (The marker and its pads come last in this file so that every part of the parent keeps its designator.)
c.sheet = "usbc"
# The cable marker.  A USB4 or Thunderbolt host asks the cable what it can carry (a USB-PD Discover Identity
# to SOP') before it brings the link up, and the Type-C specification makes a device that is attached
# without a cable answer that itself, "as a captive passive cable" (release 2.4, sections 3.4.3, 5.4.3.2
# and F.1.6); with no answer the host leaves USB4 discovery, and the bridge is then a USB 3 device with
# nothing it can talk to behind it.  The bridge firmware in circulation comes from enclosures with a
# receptacle, where the cable answers and the bridge must not, so the card carries what a cable has in
# its plug: a marker chip on the CC wire, fed from the plug's VCONN contact, with the Ra the host looks
# for there inside it (no outside resistor: a second Ra in parallel would fall below the 800 ohm minimum;
# for the same reason VCONN2 stays open).  The A version ships programmed as a 1 m USB 3.2 Gen 2 passive
# cable, which a host takes as good for USB4 Gen 2 (two lanes of 10 Gbit/s): what the plug is sold for.
# HUSB332B_U31DA has the same pins and ships as a USB4 Gen 3 cable (two lanes of 20 Gbit/s).
c.group = "usbc_mark"
U("U6", f"{LIB}:HUSB332A", "HUSB332A", f"{LIB}:Hynetek_DFN-6-1EP_2x2mm_P0.65mm", {
    "VCONN1": "VCONN", "CC": "CC1", "VCONN2": NC, "GND": "GND", "SDA": "GND", "SCL": "GND",   # SDA/SCL: debug only, grounded per the datasheet
}, mpn="HUSB332A_U31DA", mfr="Hynetek", lcsc="C7471912",
  desc="USB Type-C cable marker (SOP'), factory default: USB 3.2 Gen 2 passive cable; DFN-6 2 x 2 mm (pin-compatible HUSB332B_U31DA: USB4 Gen 3)")
c.C("100n", "VCONN", note="at the marker's supply pin (well under the 10 uF a cable may put on VCONN)")

# The two wires a USB-PD analyser needs, which a fixed plug leaves no other place to reach (last, so that
# the fifteen pads above keep their numbers and their places in the grid on the back).
c.group = "usbc_tp"
c.TP("CC1", "CC")
c.TP("VCONN", "VCN")

# at U24's input pin: the boost's own capacitors are 24 mm away (last, so that the others keep their numbers)
c.sheet, c.group = "port", "fw_vp"
c.C("100n", "+12V_BST", note="at the eFuse's input pin")

if __name__ == "__main__":
    import collections
    errs = c.check()
    nets = c.nets()
    print(f"{len(c.parts)} parts, {len(nets)} nets, {sum(len(v) for v in nets.values())} nodes")
    print("by prefix:", dict(collections.Counter(''.join(ch for ch in r if ch.isalpha()) for r in c.parts)))
    print("DNP:", [p.ref for p in c.parts.values() if p.dnp])
    for e in errs:
        print("ERR", e)
