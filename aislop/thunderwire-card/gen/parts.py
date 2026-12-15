"""Project-local symbols (box symbols generated from pin lists) and pin maps."""
from __future__ import annotations
from collections import OrderedDict
from model import load_balls
import ksym

LIB = "thunderwire"

# ---------------------------------------------------------------------------
# Custom symbol definitions.  unit = (title, left pins, right pins)
# pin = (name, number, etype)
# ---------------------------------------------------------------------------

def _asm():
    balls = load_balls("asm2464pd_balls.json")
    by = OrderedDict()
    for b in balls:
        # ASM2464PD (non-X): the PDX-only clock/reset balls are NC
        name = "NC" if b["pdx_only"] else b["name"]
        by.setdefault(name, []).append(b["ball"])
    sig = lambda n: [(n, x, "passive") for x in by[n]]
    pwr = lambda n: [(n, x, "power_in") for x in by[n]]
    a_l = sum((sig(n) for n in ["UTXP0", "UTXN0", "URXP0", "URXN0", "UTXP1", "UTXN1", "URXP1", "URXN1",
                                "UDP", "UDM", "CC1", "CC2", "SBU1", "SBU2", "VBUS"]), [])
    a_r = sum((sig(n) for n in ["RST#", "TEST_EN", "UREXT", "XI", "XO", "UART_TX", "UART_RX", "I2C_CLK_P",
                                "I2C_DATA_P", "SPI_CS#", "SPI_CLK", "SPI_DO", "SPI_DI", "HDDPC"]), [])
    b_l = sum((sig(n) for n in ["PTXP0", "PTXN0", "PRXP0", "PRXN0", "REFCLKP0", "REFCLKN0", "PERST0#",
                                "PTXP1", "PTXN1", "PRXP1", "PRXN1", "PTXP2", "PTXN2", "PRXP2", "PRXN2",
                                "PTXP3", "PTXN3", "PRXP3", "PRXN3"]), [])
    b_r = sum((sig(f"GPIO{i}") for i in [0, 1, 2, 3, 8, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]), [])
    c_l = pwr("VDD")
    c_r = pwr("VCCL") + pwr("VCCH") + pwr("VCCA33")
    gnd = pwr("GND") + pwr("GNDA")
    d_l, d_r = gnd[:48], gnd[48:]
    nc = [("NC", x, "no_connect") for x in by["NC"]]
    e_l, e_r = nc[:21], nc[21:]
    return dict(ref="U", desc="USB4/Thunderbolt to PCIe Gen4 x4 bridge, FCCSP-273 10x10 mm",
                units=[("USB4 / Type-C", a_l, a_r), ("PCIe / GPIO", b_l, b_r), ("Power", c_l, c_r),
                       ("Ground", d_l, d_r), ("No connect", e_l, e_r)])


def _lsi():
    balls = load_balls("fw643e_balls.json")
    by = OrderedDict()
    for b in balls:
        by.setdefault(b["name"], []).append(b["ball"])
    sig = lambda n: [(n, x, "passive") for x in by[n]]
    pwr = lambda n: [(n, x, "power_in") for x in by[n]]
    a_l = sum((sig(n) for n in ["PCIE_RXD0P", "PCIE_RXD0N", "PCIE_TXD0P", "PCIE_TXD0N", "REFCLKP", "REFCLKN", "PERST#",
                                "CLKREQN", "WAKE#", "FW_RESET#", "SCL", "SDA", "XI", "XO"]), [])
    a_r = sum((sig(n) for n in ["REGCTL", "VAUX_DETECT", "VAUX_DISABLE", "OCR_CTL_V10", "OCR_CTL_V12", "TCK", "TDI",
                                "TDO", "TMS", "TRST#", "SCIFCLK", "SCIFDAIN", "SCIFDOUT", "SCIFMC", "SE", "SM",
                                "MODE_A", "CE", "JASI_EN", "FW620#", "NAND_TREE"]), [])
    b_l = sum((sig(n) for n in ["DS0", "DS1", "DS2", "R0", "REXT", "TPCPS", "AVREG", "VBUF", "ATBUSB", "ATBUSH",
                                "ATBUSN"]), [])
    b_r = sum((sig(n) for n in ["TPA0P", "TPA0N", "TPB0P", "TPB0N", "TPBIAS0", "TPA1P", "TPA1N", "TPB1P", "TPB1N",
                                "TPBIAS1", "TPA2P", "TPA2N", "TPB2P", "TPB2N", "TPBIAS2"]), [])
    c_l = sum((pwr(n) for n in ["VDD10", "VP", "VDD33", "VREG_PWR", "VDDH", "VP25"]), [])
    c_r = sum((pwr(n) for n in ["VSS", "VREG_VSS"]), [])
    return dict(ref="U", desc="PCIe to IEEE 1394b OHCI link + 3-port PHY, 127-ball BGA 7x7 mm",
                units=[("PCIe / control", a_l, a_r), ("1394 PHY", b_l, b_r), ("Power / ground", c_l, c_r)])


SYMS = {
    "ASM2464PD": _asm(),
    "FW643E": _lsi(),
    # 9-pin 1394b bilingual receptacle.  Pad numbers are the SMT tail positions
    # (YWF PI4FW-R22B-003 / Adam Tech MFW-D-S-RA-SMT-2 numbering); the IEEE
    # contact number is in brackets in the pin name.
    "FW800_Receptacle": dict(ref="J", desc="IEEE 1394b 9-pin bilingual receptacle, right-angle SMT", units=[(
        "1394b bilingual",
        [("TPA+ [4]", "9", "passive"), ("TPA- [3]", "7", "passive"), ("TPA(R) [5]", "8", "passive"),
         ("TPB+ [2]", "3", "passive"), ("TPB- [1]", "1", "passive"), ("TPB(R) [9]", "2", "passive")],
        [("VP [8]", "4", "passive"), ("VG [6]", "6", "passive"), ("SC [7]", "5", "no_connect")] +
        [("SHIELD", str(n), "passive") for n in range(10, 16)])]),
    # Hynetek HUSB332A/B in DFN2x2-6L (datasheet rev 1.5, pin table): the marker chip of a cable plug.
    "HUSB332A": dict(ref="U", desc="USB Type-C cable marker (SOP'), Ra and VCONN diodes inside, DFN-6 2x2 mm", units=[(
        "HUSB332A",
        [("VCONN1", "1", "passive"), ("CC", "2", "bidirectional"), ("VCONN2", "3", "no_connect")],
        [("SCL", "6", "passive"), ("SDA", "5", "passive"), ("GND", "4", "power_in"), ("GND", "7", "passive")])]),
    "TPS25200DRV": dict(ref="U", desc="5 V eFuse, 20 V tolerant input, 5.4 V output clamp, adjustable current limit, WSON-6", units=[(
        "TPS25200",
        [("IN", "6", "power_in"), ("EN", "4", "input"), ("ILIM", "2", "passive")],
        [("OUT", "1", "power_out"), ("~{FAULT}", "3", "passive"), ("GND", "5", "power_in"), ("GND", "7", "passive")])]),
    # Stock pin numbers.  QOD is passive here: tied straight to OUT it discharges the output through the
    # internal resistor (one of the datasheet's three hookups), which the stock symbol's open-collector
    # pin type reports as an ERC conflict with the power output.
    "TPS22919DCK": dict(ref="U", desc="1.5 A load switch with quick output discharge, SC-70-6", units=[(
        "TPS22919",
        [("IN", "1", "power_in"), ("ON", "3", "input"), ("GND", "2", "power_in")],
        [("OUT", "6", "power_out"), ("QOD", "5", "passive"), ("NC", "4", "no_connect")])]),
}

# power rails that get a generated power symbol (GND uses stock power:GND)
RAILS = ["VBUS", "+5V", "+3V3", "+3V3A", "+1V9", "+1V05", "+3V3_FW", "+3V3A_FW", "+3V3P_FW", "+1V0_FW", "+1V0A_FW",
         "+12V_BST"]


def pinmap(lib_id: str) -> dict:
    """pad number -> pin name, for stock or project symbols."""
    nick, name = lib_id.split(":", 1)
    if nick == LIB:
        d = SYMS[name]
        out = OrderedDict()
        for _, left, right in d["units"]:
            for pname, num, _ in left + right:
                out[num] = pname
        return out
    sym = ksym.get(lib_id)
    return OrderedDict((p[1], p[2]) for p in ksym.pins(sym))
