"""thunderwire: Thunderbolt 3/4 (USB-C) -> FireWire 800 adapter.  THE netlist.

  USB-C --USB4/TB3--> ASM2464PD --PCIe x1 Gen1--> XIO2213B --1394b--> 9-pin bilingual
  5 V bus power -> input eFuse (5.4 V clamp, 2.4 A = 12 W limit) -> +5V
                -> 3V3 / 1V9 / 1V05 (TB side, always on)
                -> 1V5, then 3V3 / 1V8 (FireWire side, gated by ASM HDDPC = "FW_EN"; 3V3 drops first)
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
LED_GREEN = "LED green 0402"
SUPERVISOR = dict(mpn="TPS3808G01DBVR", mfr="Texas Instruments",
                  desc="Supervisor, adjustable 0.405 V sense, 300 ms fixed or capacitor-set delay, SOT-23-6")


# =============================================================================
# Sheet: USB-C port, ESD, AC coupling, 5 V input
# =============================================================================
c.sheet = "usbc"
c.group = "usbc_conn"
U("J1", "Connector:USB_C_Receptacle", "USB-C (TB3/USB4)", "Connector_USB:USB_C_Receptacle_Molex_105450-0101", {
    "GND": "GND", "SHIELD": "GND", "VBUS": "VBUS",
    "CC1": "CC1", "CC2": "CC2", "D+": "USB_DP", "D-": "USB_DM", "SBU1": "SBU1", "SBU2": "SBU2",
    "TX1+": "UTX0_C_P", "TX1-": "UTX0_C_N", "RX1+": "URX0_C_P", "RX1-": "URX0_C_N",
    "TX2+": "UTX1_C_P", "TX2-": "UTX1_C_N", "RX2+": "URX1_C_P", "RX2-": "URX1_C_N",
}, mpn="105450-0101", mfr="Molex", desc="USB Type-C receptacle, 24-pin, top-mount dual-row SMT")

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
              {"I/O": net, "GND": "GND"}, mpn="TPD1E01B04DPYR", mfr="Texas Instruments",
              desc="ESD diode 0.18 pF, DPY 0402 X1SON (1.0 x 0.6 mm), rated for USB 3.1 Gen 2 / Thunderbolt 3")

c.group = "usbc_ls"
U("U3", "Power_Protection:TPD6E05U06RVZ", "TPD6E05U06", "Package_SON:Texas_R-PUSON-N14", {
    "D1+": "CC1", "D1-": "CC2", "D2+": "USB_DP", "D2-": "USB_DM", "D3+": "SBU1", "D3-": "SBU2",
    "GND": "GND", "NC": NC,
}, mpn="TPD6E05U06RVZR", mfr="Texas Instruments", desc="6-channel ESD array (CC, SBU, USB 2.0)")

c.group = "vbus_in"
U("D20", "Power_Protection:TVS0500DRV", "TVS0500", "Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm",
  {"IN": "VBUS", "GND": "GND"}, mpn="TVS0500DRVR", mfr="Texas Instruments", desc="5 V flat-clamp surge protector")
c.C("4.7u", "VBUS", size="0603", note="under the 10 uF Type-C sink limit")
c.C("100n", "VBUS")
# Input eFuse.  20 V tolerant (a 5 V TVS alone leaves the 6 V parts behind it exposed), clamps +5V
# to 5.4 V, soft-starts the bulk capacitance (cSnkBulk), blocks reverse current once VBUS is gone,
# and caps what the adapter can pull from the host: 40.2k -> 2.27 / 2.42 / 2.57 A (min/typ/max),
# i.e. the 12 W a bus-powered USB4/TB3 device with a detachable cable may take.
U("U4", f"{LIB}:TPS25200DRV", "TPS25200", "Package_SON:WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm", {
    "IN": "VBUS", "OUT": "+5V", "EN": "VBUS_ON", "ILIM": "VBUS_ILIM", "~{FAULT}": "VBUS_FLT#", "GND": "GND",
}, mpn="TPS25200DRVR", mfr="Texas Instruments",
  desc="5 V eFuse: 20 V tolerant input, 5.4 V output clamp, adjustable current limit, soft start")
c.R("100k", "VBUS", "VBUS_ON", note="EN = VBUS/2: on above ~3.8 V, stays under the 7 V pin limit while the TVS clamps")
c.R("100k", "VBUS_ON", "GND")
c.R("40.2k", "VBUS_ILIM", "GND", note="input current limit 2.4 A")
c.R("100k", "+3V3", "VBUS_FLT#")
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
    "UDP": "USB_DP", "UDM": "USB_DM", "CC1": "CC1", "CC2": "CC2", "SBU1": "SBU1", "SBU2": "SBU2",
    "VBUS": "ASM_VBUS",
    "RST#": "ASM_RST#", "TEST_EN": "ASM_TEST_EN", "UREXT": "ASM_REXT", "XI": "ASM_XI", "XO": "ASM_XO",
    "UART_TX": "ASM_UART_TX", "UART_RX": "ASM_UART_RX", "I2C_CLK_P": NC, "I2C_DATA_P": NC,
    "SPI_CS#": "SPI_CS#", "SPI_CLK": "SPI_CLK", "SPI_DO": "SPI_MOSI", "SPI_DI": "SPI_MISO",
    "HDDPC": "ASM_HDDPC",
    "PTXP0": "PCIE_TX_P", "PTXN0": "PCIE_TX_N", "PRXP0": "PCIE_RX_P", "PRXN0": "PCIE_RX_N",
    "REFCLKP0": "PCIE_CLK_P", "REFCLKN0": "PCIE_CLK_N", "PERST0#": "PCIE_PERST#",
    "GPIO2": "PCIE_PRSNT#", "GPIO8": "PCIE_CLKREQ#", "GPIO22": "PCIE_WAKE#", "GPIO15": "LED_LINK#",
    "VDD": "+1V05", "VCCL": "+1V9", "VCCH": "+3V3", "VCCA33": "+3V3A", "GND": "GND", "GNDA": "GND",
    "NC": NC,
}
for lane in "123":
    for n in ("PTXP", "PTXN", "PRXP", "PRXN"):
        asm_nets[n + lane] = NC
for g in (0, 1, 3, 14, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27):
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
  {"1": "ASM_XI", "3": "ASM_XO", "G": "GND"}, mpn="ABM8AIG-25.000MHZ-12-2Z-T3", mfr="Abracon",
  desc="Crystal 25.000 MHz, CL 12 pF, +/-20 ppm, 3225 4-pad (example MPN: confirm at order)")
c.C("10p", "ASM_XI", "ASM_XO", note="differential-mode crystal load, datasheet CX")

c.group = "asm_flash"
U("U2", "Memory_Flash:W25Q32JVSS", "W25Q32JV", "Package_SO:SOIC-8_5.3x5.3mm_P1.27mm", {
    "~{CS}": "SPI_CS#", "CLK": "SPI_CLK", "DI/IO_{0}": "SPI_MOSI", "DO/IO_{1}": "SPI_MISO",
    "~{WP}/IO_{2}": "SPI_WP#", "~{HOLD}/~{RESET}/IO_{3}": "SPI_HOLD#", "VCC": "+3V3", "GND": "GND",
}, mpn="W25Q32JVSSIQ", mfr="Winbond", desc="32 Mbit SPI NOR flash, SOIC-8 208 mil (ASM2464PD firmware; clip-programmable)")
c.R("4.7k", "+3V3", "SPI_WP#")
c.R("4.7k", "+3V3", "SPI_HOLD#")
c.C("100n", "+3V3")

c.group = "asm_pcie"
c.C("220n", "PCIE_TX_P", "PCIE_TX_C_P", size="0201", note="PCIe AC coupling")
c.C("220n", "PCIE_TX_N", "PCIE_TX_C_N", size="0201", note="PCIe AC coupling")
c.R("100k", "PCIE_PERST#", "GND")
c.C("1n", "PCIE_PERST#", note="glitch filter")
# PERST# reaches the XIO2213B only once its own rails have been good for >100 ms (U22).  The gate
# runs from the FireWire rail and has Ioff inputs, so the bridge cannot back-drive a dark chip.
U("U5", "74xGxx:74LVC1G08", "74LVC1G08", "Package_TO_SOT_SMD:SOT-353_SC-70-5",
  {"1": "PCIE_PERST#", "2": "FW_RST#", "4": "XIO_PERST#", "VCC": "+3V3_FW", "GND": "GND"},
  mpn="SN74LVC1G08DCKR", mfr="Texas Instruments",
  desc="Single AND gate with Ioff, SC-70-5 (PERST# qualified by FireWire-side power-good)")
c.C("100n", "+3V3_FW")
c.R("100k", "XIO_PERST#", "GND")
c.R("10k", "+3V3", "PCIE_WAKE#")
# CLKREQ# is asserted only while the FireWire side is powered and out of reset (what an M.2 device does).
U("Q1", "Transistor_FET:BSS138", "BSS138W", "Package_TO_SOT_SMD:SOT-323_SC-70",
  {"G": "FW_RST#", "S": "GND", "D": "PCIE_CLKREQ#"}, mpn="BSS138W-7-F", mfr="Diodes Incorporated",
  desc="N-MOSFET 50 V 0.2 A SOT-323 (pulls CLKREQ# low while the 1394 side is up)")
c.R("10k", "+3V3", "PCIE_CLKREQ#")
c.R("4.7k", "PCIE_CLKREQ#", "GND", dnp=True, note="fit to force CLKREQ# low (REFCLK requested all the time)")
c.R("0", "XIO_CLKREQ#", "PCIE_CLKREQ#", dnp=True, note="CLKREQ# from the XIO2213B itself (needs CPM_EN set by software; remove Q1)")
c.R("1k", "PCIE_PRSNT#", "GND", note="device present")
# FireWire-side power enable.  HDDPC is the bridge's "downstream device power" output.  The pin has
# a weak internal pull-up (57-129 k) while the chip is in reset, hence the stiff pull-down.
c.R("470", "ASM_HDDPC", "FW_EN", note="FW_EN follows HDDPC (default). REMOVE before fitting the force-on link")
c.R("0", "+3V3", "FW_EN", dnp=True, note="force the FireWire side always on (only with the 470R removed)")
c.R("4.7k", "FW_EN", "GND")

c.group = "asm_led"
U("D21", "Device:LED", "green", "LED_SMD:LED_0402_1005Metric", {"A": "+3V3", "K": "LED_LINK_K"},
  desc=LED_GREEN, note="PCIe port LED, firmware dependent")
c.R("1k", "LED_LINK_K", "LED_LINK#")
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
# Sheet: XIO2213B PCIe -> 1394b OHCI + PHY
# =============================================================================
c.sheet = "fw"
c.group = "xio"
xio_nets = {
    "RXP": "PCIE_TX_C_P", "RXN": "PCIE_TX_C_N", "TXP": "XIO_TX_P", "TXN": "XIO_TX_N",
    "REFCLKP": "PCIE_CLK_P", "REFCLKN": "PCIE_CLK_N", "PERST": "XIO_PERST#", "CLKREQ": "XIO_CLKREQ#",
    "REFCLK_SEL": "XIO_REFCLK_SEL", "REF0_PCIE": "XIO_REF0", "REF1_PCIE": "XIO_REF1",
    "GRST": "FW_RST#", "PHY_RESET": "FW_RST#", "SCL": "FW_SCL", "SDA": "FW_SDA", "OHCI_PME": "XIO_PME#",
    "XI": "XIO_XI", "BMODE": "XIO_BMODE", "TESTM": "XIO_TESTM", "VREG_PD": "XIO_A06",
    "SE": "GND", "SM": "GND", "PD": "GND",
    # power class 000 (takes no bus power, provides less than 15 W): hardwired low, which TI allows
    "PC0": "GND", "PC1": "GND", "PC2": "GND", "DS0": "XIO_DS0", "DS1": "XIO_DS1",
    # CNA and CYCLEOUT are outputs: TI wants them left open when unused (CYCLEOUT keeps a test pad)
    "CNA": NC, "CPS": "XIO_CPS", "CYCLEOUT": "XIO_CYCLEOUT", "R0": "XIO_R0", "R1": "XIO_R1",
    # PHY <-> link loop-backs the multi-chip package needs on the board
    "PCLK_L": "XIO_PCLK", "PCLK_P": "XIO_PCLK", "LCLK_L": "XIO_LCLK", "LCLK_P": "XIO_LCLK",
    "LPS_L": "XIO_LPS", "LPS_P": "XIO_LPS", "PINT_L": "XIO_PINT", "PINT_P": "XIO_PINT",
    "LREQ_L": "XIO_LREQ", "LREQ_P": "XIO_LREQ", "LINKON_L": "XIO_LINKON", "LKON_DS2": "XIO_LKON",
    "CTL0": NC, "CTL1": NC,
    "TPA0P": "TPA_P", "TPA0N": "TPA_N", "TPB0P": "TPB_P", "TPB0N": "TPB_N", "TPBIAS0": "TPBIAS",
    "VDD_15": "+1V5_FW", "VDDA_15": "+1V5A_FW", "VDD_33": "+3V3_FW", "VDD_33_AUX": "XIO_B12",
    "VDDA_33": "+3V3A_FW", "DVDD_33": "+3V3_FW", "AVDD_33": "+3V3P_FW", "PLLVDD_33": "+3V3P_FW",
    "DVDD_CORE": "PHY_CORE", "PLLVDD_CORE": "PHY_PLL",
    "VDD_15_COMB": "XIO_15COMB", "VDD_33_COMB": "XIO_33COMB", "VDD_33_COMBIO": "XIO_33COMBIO",
    "VSS": "GND", "VSSA": "GND", "VSSA_PCIE": "GND", "PLLGND": "GND", "GND": "GND", "RSVD_GND": "GND",
    "RSVD": NC,
}
for i in range(8):
    xio_nets[f"D{i}"] = NC
    xio_nets[f"GPIO{i}"] = NC
for port in "12":   # unused ports: TPB pair to ground (SCPS210F PHY section; mandatory VSS on the XIO2221),
    for n in ("TPA%sP", "TPA%sN", "TPBIAS%s"):          # TPA and TPBIAS open
        xio_nets[n % port] = NC
    for n in ("TPB%sP", "TPB%sN"):
        xio_nets[n % port] = "GND"
U("U20", f"{LIB}:XIO2213B_ZAY", "XIO2213BZAY", f"{LIB}:TI_ZAY_NFBGA-167_12x12mm_P0.8mm", xio_nets,
  mpn="XIO2213BZAY", mfr="Texas Instruments", desc=parts.SYMS["XIO2213B_ZAY"]["desc"],
  note="drop-in: XIO2213AZAY, XIO2221ZAY (see variant table)")

c.group = "xio_pcie"
c.C("100n", "XIO_TX_P", "PCIE_RX_P", note="PCIe AC coupling")
c.C("100n", "XIO_TX_N", "PCIE_RX_N", note="PCIe AC coupling")
# TX reference.  TI asks for 14,532 ohm and suggests 14.3k + 232R in series, 1 % each (XIO2001 data
# manual; the XIO2213B manual names the pins but no value).  One 14.5k 0.1 % part is inside that band.
c.R("14.5k", "XIO_REF0", "XIO_REF1", note="PCIe TX reference (TI: 14,532 ohm)")
c.R("1k", "XIO_REFCLK_SEL", "GND", note="100 MHz differential common REFCLK")
c.R("10k", "+3V3_FW", "XIO_PME#")

c.group = "xio_strap"
c.R("1k", "+3V3_FW", "XIO_BMODE")
c.R("1k", "+3V3_FW", "XIO_TESTM")
c.R("1k", "XIO_A06", "GND", note="VREG_PD = L: internal 1.95 V PHY regulator (XIO2213B / XIO2221)")
c.R("1k", "+3V3_FW", "XIO_A06", dnp=True, note="TESTW = H: fit instead for XIO2213A")
c.R("10k", "XIO_B12", "GND", note="XIO2213B VDD_33_AUX: no aux supply, pulled down (SCPS210F, SCPA048 5.5)")
c.R("0", "+3V3_FW", "XIO_B12", dnp=True, note="fit INSTEAD of the 10k for XIO2213A / XIO2221 (B12 is a VDD_33 supply ball there)")
c.R("1k", "XIO_DS0", "GND", note="port 0 bilingual")
c.R("1k", "+3V3_FW", "XIO_DS1", note="unused port 1 -> DS-only (no toning)")
c.R("470", "+3V3_FW", "XIO_LKON", note="unused port 2 -> DS-only")
c.R("1k", "XIO_LKON", "XIO_LINKON")
c.TP("XIO_CYCLEOUT", "CYCLEOUT")
c.R("6.34k", "XIO_R0", "XIO_R1", note="PHY bias: TI's value, 1 %")

c.group = "xio_osc"
U("X1", "Oscillator:ASE-xxxMHz", "98.304MHz", "Oscillator:Oscillator_SMD_Abracon_ASE-4Pin_3.2x2.5mm",
  {"EN": "OSC_VDD", "GND": "GND", "OUT": "OSC_OUT", "Vdd": "OSC_VDD"},
  mpn="SiT8209AC-22-18E-98.304000", mfr="SiTime",
  desc="Oscillator 98.304 MHz, 1.8 V CMOS, +/-25 ppm, <1 ps RMS phase jitter, 3225 4-pad")
c.FB("120R", "+1V8_OSC", "OSC_VDD")
c.C("1u", "OSC_VDD")
c.C("100n", "OSC_VDD")
c.R("56.2", "OSC_OUT", "XIO_XI", note="source termination")

c.group = "xio_rom"
U("U21", "Memory_EEPROM:24AA02-OT", "24LC02B", "Package_TO_SOT_SMD:SOT-23-5",
  {"SCL": "FW_SCL", "SDA": "FW_SDA", "WP": "GND", "V_{CC}": "+3V3_FW", "V_{SS}": "GND"},
  mpn="24LC02BT-I/OT", mfr="Microchip", desc="2 kbit I2C EEPROM, SOT-23-5 (1394 GUID / OHCI config)")
c.R("4.7k", "+3V3_FW", "FW_SCL")
c.R("4.7k", "+3V3_FW", "FW_SDA")
c.C("100n", "+3V3_FW")
c.TP("FW_SCL", "SCL")
c.TP("FW_SDA", "SDA")

c.group = "xio_reset"
# PERST# / GRST# must stay low for more than 100 ms after the rails are good (SCPS210F fig. 3-2).  CT
# pulled to VDD gives a fixed 300 ms, 180 ms at worst.  A capacitor on CT is +/-40 %: the 22 nF of a
# nominal 126 ms can release after 76 ms.
U("U22", "Power_Supervisor:TPS3808DBV", "TPS3808G01", "Package_TO_SOT_SMD:SOT-23-6", {
    "VDD": "+3V3_FW", "SENSE": "FW_RST_SNS", "~{MR}": "+3V3_FW", "CT": "FW_RST_CT", "~{RESET}": "FW_RST#", "GND": "GND",
}, note="GRST# / PHY_RESET# / PERST# gate: released 300 ms after +3V3_FW passes 2.92 V", **SUPERVISOR)
c.R("75k", "+3V3_FW", "FW_RST_SNS", note="0.405 V x (1 + 75/12.1) = 2.92 V: under the 3.0 V the XIO needs, clear of the rail's 3.19 V minimum")
c.R("12.1k", "FW_RST_SNS", "GND")
c.R("100k", "+3V3_FW", "FW_RST_CT", note="CT to VDD through 40k-200k: fixed 300 ms")
c.R("10k", "+3V3_FW", "FW_RST#")
c.C("100n", "+3V3_FW")

# XIO decoupling: one 0402 per supply ball (or adjacent pair), placed on that ball's fan-out via on
# the back; bulk parts and the ferrite beads sit outside the package shadow.
c.group = "xio_dec_15"
c.C("10u", "+1V5_FW", size="0603")
for _ in range(5):
    c.C("100n", "+1V5_FW")
c.FB("120R", "+1V5_FW", "+1V5A_FW")
c.C("1u", "+1V5A_FW")
c.C("1n", "+1V5A_FW")
for _ in range(3):
    c.C("100n", "+1V5A_FW")
c.group = "xio_dec_33"
c.C("10u", "+3V3_FW", size="0603")
for _ in range(5):
    c.C("100n", "+3V3_FW")
c.FB("120R", "+3V3_FW", "+3V3A_FW")
c.C("1u", "+3V3A_FW")
c.C("1n", "+3V3A_FW")
for _ in range(2):
    c.C("100n", "+3V3A_FW")
c.FB("120R", "+3V3_FW", "+3V3P_FW")
c.C("10u", "+3V3P_FW", size="0603")
c.C("1n", "+3V3P_FW")
for _ in range(4):
    c.C("100n", "+3V3P_FW")
c.group = "xio_dec_core"
for _ in range(3):
    c.C("1u", "PHY_CORE", note="one per DVDD_CORE ball")
c.C("1u", "PHY_PLL")
for net in ("PHY_CORE", "PHY_PLL"):
    c.C("100n", net)
    c.C("1n", net)
for net in ("XIO_15COMB", "XIO_33COMB", "XIO_33COMBIO"):
    c.C("1n", net)
    c.C("10n", net)
    c.C("1u", net)

# =============================================================================
# Sheet: 1394b port, termination, protection, cable power
# =============================================================================
c.sheet = "port"
c.group = "fw_conn"
U("J2", f"{LIB}:FW800_Receptacle", "1394b 9-pin bilingual", f"{LIB}:FW800_Receptacle_YWF_PI4FW-R22B-003", {
    "TPA+ [4]": "TPA_P", "TPA- [3]": "TPA_N", "TPA(R) [5]": "TPA_REF",
    "TPB+ [2]": "TPB_P", "TPB- [1]": "TPB_N", "TPB(R) [9]": "GND",
    "VP [8]": "FW_VP", "VG [6]": "GND", "SC [7]": NC, "SHIELD": "FW_SHIELD",
}, mpn="PI4FW-R22B-003", mfr="YWF (Yuwenfa)", lcsc="C55061496",
  desc="IEEE 1394b 9-pin bilingual receptacle, right-angle SMT (alt: Adam Tech MFW-D-S-RA-SMT-2)")
# pair shields per the 1394TA design guide: TPA(R) HF-coupled, TPB(R) solid
c.R("1M", "TPA_REF", "GND")
c.C("100n", "TPA_REF")
c.R("0", "FW_SHIELD", "GND", note="the one DC shell-to-VG link (no chassis in a plastic shell); swap for 1M to float the shell at DC")
c.C("10n", "FW_SHIELD")

c.group = "fw_term"
# 1394b bilingual termination: 56R per leg + 18 nH peaking (1394TA FWDG item 4.12, TI MCM PHYs)
for leg, cm in (("TPA_P", "TPBIAS"), ("TPA_N", "TPBIAS"), ("TPB_P", "TPB_CM"), ("TPB_N", "TPB_CM")):
    mid = leg + "_T"
    c.R("56.2", leg, mid, note="1394 termination")
    c.L("18n", mid, cm, "Inductor_SMD:L_0402_1005Metric", mpn="LQG15HS18NJ02D", mfr="Murata",
        desc="Inductor 18 nH 0402 (S800 peaking)")
c.C("1u", "TPBIAS", note="TI PHY value")
for _ in range(2):
    c.R("10k", "TPB_CM", "GND", note="two in parallel: the 5 k of the TPB common-mode termination")
c.C("270p", "TPB_CM", note="TPB common-mode termination, TI PHY value")

c.group = "fw_esd"
U("U23", "Power_Protection:TPD4S1394", "TPD4S1394", f"{LIB}:TI_DQL_X2SON-8_2.0x1.4mm_P0.5mm", {
    "8": "TPA_P", "7": "TPA_N", "6": "TPB_P", "5": "TPB_N",
    "VCC": "+3V3_FW", "GND": "GND", "VCLMP": NC, "FWPWR_EN": "FWPWR_EN",   # VCLMP: trip reference, left open (SLVA449)
}, mpn="TPD4S1394DQLR", mfr="Texas Instruments",
  desc="FireWire ESD clamp + live-insertion (late-VG) detector: cuts cable power on a fault")
c.C("100n", "+3V3_FW")
c.R("10k", "FWPWR_EN", "GND", note="keeps the eFuse off while the clamp IC is unpowered (pulls EN/UVLO to 0.5 V through D26)")

c.group = "fw_vp"
U("U24", "Power_Management:TPS2596xx", "TPS259631", "Package_SO:TI_SO-PowerPAD-8", {
    "VIN": "+12V_BST", "OUT": "FW_VP_SW", "EN/UVLO": "FW_UVLO", "OVLO/OVCSEL": "FW_OVLO",
    "dV/dT": "FW_DVDT", "ILM": "FW_ILM", "~{FLT}": "FW_FLT#", "GND": "GND",
}, mpn="TPS259631DDAR", mfr="Texas Instruments", desc="19 V eFuse, adjustable current limit, auto-retry (cable power)")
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
  mpn="1N4148WS-7-F", mfr="Diodes Incorporated", desc="Switching diode SOD-323 (late-VG fault opens the cable-power switch)")
c.C("100n", "FW_VP_SW", note="kept small: this charge feeds a port fault")
U("D22", "Device:D_Schottky", "PMEG6020ER", "Diode_SMD:D_SOD-123F", {"A": "FW_VP_SW", "K": "FW_VP_F"},
  mpn="PMEG6020ER,115", mfr="Nexperia", desc="Schottky 60 V 2 A SOD-123W (blocks other power providers on the bus)")
c.FB("120R", "FW_VP_F", "FW_VP", note="0.46 A through a 2 A part")
c.C("100n", "FW_VP", note="50 V: another node may put up to 30 V on the bus")
c.C("10n", "FW_VP")
U("D23", "Device:D_TVS", "SMF33A", "Diode_SMD:D_SOD-123F", {"A1": "FW_VP", "A2": "GND"},
  mpn="SMF33A", mfr="Littelfuse", desc="TVS 33 V standoff, SOD-123FL (cable-power transients)")
c.R("453k", "FW_VP_SW", "XIO_CPS", note="cable power sense (TI: about 400 k), on our side of D22: a powered peer cannot pump the dark PHY")
U("D24", "Device:LED", "red", "LED_SMD:LED_0402_1005Metric", {"A": "LED_FLT_A", "K": "FW_FLT#"},
  desc="LED red 0402", note="cable-power fault")
c.R("1k", "+3V3_FW", "LED_FLT_A")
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
    }, mpn="TPS62823DLCR", mfr="Texas Instruments", desc="5.5 V 3 A synchronous buck, 2.2 MHz, VSON-HR-8",
      note=f"{rail}: {vout:.3f} V, {load}")
    c.L("470n", sw, rail, BUCK_L, mpn="DFE201612E-R47M=P2", mfr="Murata", desc="Inductor 470 nH 5 A 2016")
    c.R(r_top, rail, fb, note=f"feedback: 0.6 V x (1 + {r_top} / {r_bot}) = {vout:.3f} V")
    c.R(r_bot, fb, "GND", note="feedback")
    c.C("120p", rail, fb, note="feed-forward (TPS6282x 9.2.2.3)")
    c.C("10u", "+5V", size="0603")
    c.C("22u", rail, size="0603")


buck("U10", "+3V3", "453k", "+5V", "PG_3V3", "pwr_3v3", "about 0.6 A")
c.R("100k", "+3V3", "PG_3V3")
# VCCL is 1.85 to 1.95 V: 1 % from the regulator and 0.1 % resistors keep 1.896 V inside 1.874-1.918 V.
buck("U11", "+1V9", "324k", "PG_3V3", "PG_CORE", "pwr_1v9", "ASM VCCL, 0.46 A", r_bot="150k")
buck("U12", "+1V05", "75k", "PG_3V3", "PG_CORE", "pwr_1v05", "ASM core, 1.8 A")
# FireWire side: 1.5 V core first up / last down (SCPA048 2.7).  FW_EN high -> EN_1V5 after ~4 ms ->
# 1.5 V good -> PG released (pulled up FROM FW_EN) -> 3.3 V switch on.  FW_EN low -> PG node low at
# once -> 3.3 V switch off and discharged (under 2 ms) -> 1.5 V follows 11 to 21 ms later.
buck("U13", "+1V5_FW", "150k", "EN_1V5", "PG_1V5", "pwr_1v5", "XIO core")
c.R("10k", "FW_EN", "PG_1V5", note="PG pull-up from FW_EN, not from a rail: the 3.3 V switch opens the moment FW_EN drops")
c.R("100k", "FW_EN", "EN_1V5")
c.C("100n", "EN_1V5", note="10 ms with the 100k: holds the 1.5 V rail until 3.3 V is discharged")

c.group = "pwr_fw33"
U("U15", f"{LIB}:TPS22919DCK", "TPS22919", "Package_TO_SOT_SMD:SOT-363_SC-70-6", {
    "IN": "+3V3", "ON": "PG_1V5", "OUT": "+3V3_FW", "QOD": "+3V3_FW", "GND": "GND", "NC": NC,   # QOD on OUT: 24 ohm discharge
}, mpn="TPS22919DCKR", mfr="Texas Instruments", desc="1.5 A load switch, controlled rise (3.3 V to the FireWire side after 1.5 V)")
c.C("1u", "+3V3")

c.group = "pwr_phy"
U("U14", "Regulator_Linear:TLV75518PDBV", "TLV75518P", "Package_TO_SOT_SMD:SOT-23-5", {
    "IN": "+3V3_FW", "EN": "+3V3_FW", "OUT": "+1V8_OSC", "GND": "GND", "NC": NC,
}, mpn="TLV75518PDBVR", mfr="Texas Instruments", desc="500 mA LDO, fixed 1.8 V, SOT-23-5",
  note="the 98.304 MHz oscillator (a 1.8 V +/-5 % part); tracks the 1394 3.3 V rail")
c.C("1u", "+3V3_FW")
c.C("1u", "+1V8_OSC", note="the LDO needs 0.47 uF effective")
# XIO2213A only (no internal PHY-core regulator): its own 1.95 V LDO, enabled with the 1.5 V core
# rail, one bead per supply ball group.  Everything in this group is DNP for XIO2213B / XIO2221.
c.group = "pwr_phy_a"
U("U17", f"{LIB}:TLV75801PDBV", "TLV75801P", "Package_TO_SOT_SMD:SOT-23-5", {
    "IN": "+3V3", "EN": "EN_1V5", "OUT": "+1V95_PHY", "FB": "FB_U17", "GND": "GND",
}, mpn="TLV75801PDBVR", mfr="Texas Instruments", dnp=True,
  desc="500 mA adjustable LDO: 1.95 V PHY core supply, XIO2213A builds only")
c.R("25.5k", "+1V95_PHY", "FB_U17", dnp=True, note="0.55 V x (1 + 25.5/10) = 1.953 V")
c.R("10k", "FB_U17", "GND", dnp=True)
c.C("1u", "+3V3", dnp=True)
c.C("1u", "+1V95_PHY", dnp=True)
c.FB("120R", "+1V95_PHY", "PHY_CORE", dnp=True)
c.FB("120R", "+1V95_PHY", "PHY_PLL", dnp=True)

c.group = "pwr_boost"
U("U16", "Regulator_Switching:TPS61089", "TPS61089", "Package_DFN_QFN:Texas_VQFN-RNR0011A-11", {
    "VIN": "+5V", "EN": "BST_EN", "SW": "SW_BST", "BOOT": "BST_BOOT", "FSW": "BST_FSW", "VCC": "BST_VCC",
    "FB": "BST_FB", "COMP": "BST_COMP", "ILIM": "BST_ILIM", "VOUT": "+12V_BST", "GND": "GND",
}, mpn="TPS61089RNRR", mfr="Texas Instruments", desc="12.6 V 7 A synchronous boost, VQFN-11", note="5 V -> 11.9 V cable power")
c.L("2.2u", "+5V", "SW_BST", "Inductor_SMD:L_Coilcraft_XAL4020-XXX", mpn="XAL4020-222MEC", mfr="Coilcraft",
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

c.group = "pwr_led"
U("D25", "Device:LED", "green", "LED_SMD:LED_0402_1005Metric", {"A": "+3V3_FW", "K": "LED_PWR_K"},
  desc=LED_GREEN, note="FireWire side powered")
c.R("1k", "LED_PWR_K", "GND")
for net, name in (("+5V", "5V"), ("+3V3", "3V3"), ("+1V9", "1V9"), ("+1V05", "1V05"), ("+3V3_FW", "3V3_FW"),
                  ("+1V5_FW", "1V5_FW"), ("+1V8_OSC", "1V8_OSC"), ("+12V_BST", "12V"), ("GND", "GND"), ("FW_EN", "FW_EN")):
    c.TP(net, name)

if __name__ == "__main__":
    import collections
    errs = c.check()
    nets = c.nets()
    print(f"{len(c.parts)} parts, {len(nets)} nets, {sum(len(v) for v in nets.values())} nodes")
    print("by prefix:", dict(collections.Counter(''.join(ch for ch in r if ch.isalpha()) for r in c.parts)))
    print("DNP:", [p.ref for p in c.parts.values() if p.dnp])
    for e in errs:
        print("ERR", e)
