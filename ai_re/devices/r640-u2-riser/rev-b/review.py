"""Check both KiCad projects and the cable path. Run inside ai_re#pcb."""
import csv
from pathlib import Path
import subprocess
import tempfile
from xml.etree import ElementTree

from layout_review import inspect_layout
from pd_contract import check_vectors

ROOT = Path(__file__).resolve().parent


def check_board(board, directory):
    schematic = ROOT / f"{board}.kicad_sch"
    pcb = ROOT / f"{board}.kicad_pcb"
    xml = directory / f"{board}.xml"
    ipc = directory / f"{board}-ipc.xml"
    commands = [
        ["sch", "erc", "--exit-code-violations", "-o", directory / f"{board}.erc", schematic],
        ["pcb", "drc", "--schematic-parity", "--refill-zones", "--exit-code-violations",
         "-o", directory / f"{board}.drc", pcb],
        ["pcb", "export", "ipc2581", "-o", ipc, pcb],
        ["sch", "export", "netlist", "--format", "kicadxml", "-o", xml, schematic],
    ]
    for command in commands:
        result = subprocess.run(["kicad-cli", *command], cwd=ROOT)
        if result.returncode:
            report = command[command.index("-o") + 1]
            if report.exists() and report.suffix in {".erc", ".drc"}:
                print(report.read_text())
            result.check_returncode()
    inspect_layout(board, ipc)
    return {
        (node.attrib["ref"], node.attrib["pin"]): net.attrib["name"]
        for net in ElementTree.parse(xml).findall("./nets/net") for node in net.findall("node")
    }


def expect(nets, ref, pins, wanted):
    for pin in pins.split():
        actual = nets.get((ref, pin))
        if actual != wanted:
            raise ValueError(f"{ref}.{pin} expected {wanted}, got {actual}")


def check_link(host, dock):
    with (ROOT / "link.csv").open() as source:
        rows = list(csv.DictReader(source))
    data = {f"{driver}_TX{lane}_{sign}" for driver in ("HOST", "CARD")
            for lane in range(4) for sign in ("P", "N")}
    expected = data | {"REFCLK_P", "REFCLK_N", "HOST_RESET_N"}
    if len(rows) != len(expected) or {row["signal"] for row in rows} != expected:
        raise ValueError("unexpected signal list in cable schedule")
    # Molex 202143-1001 drawing, pinout A, and Arm host/endpoint contact tables.
    crossover = {f"{a}{i}": f"{b}{i}" for a, b in (("A","B"), ("B","A")) for i in range(1,22)}
    for driver, row in (("HOST","B"), ("CARD","A")):
        for lane, start in enumerate((3,6,15,18)):
            for offset, sign in enumerate(("P","N")):
                expect(host, "J2", f"{row}{start+offset}", f"{driver}_TX{lane}_{sign}")
    for pin, signal in (("A12","REFCLK_P"), ("A13","REFCLK_N"), ("B12","HOST_RESET_N")):
        expect(host, "J2", pin, signal)
    # Endpoints independent of the editable cable schedule. Order is P,N by lane.
    # SFF-9639 device pin table and CEM x16 land numbering on Samtec's drawing.
    for driver, u2, slot in (
        ("HOST", "E10 E11 S17 S18 S23 S24 E17 E18", "B14 B15 B19 B20 B23 B24 B27 B28"),
        ("CARD", "E14 E13 S21 S20 S27 S26 E21 E20", "A16 A17 A21 A22 A25 A26 A29 A30"),
    ):
        for index, (drive_pin, slot_pin) in enumerate(zip(u2.split(), slot.split(), strict=True)):
            signal = f"{driver}_TX{index // 2}_{('P', 'N')[index % 2]}"
            expect(host, "J1", drive_pin, signal)
            expect(dock, "J2", slot_pin, signal)
    for signal, drive_pin, slot_pin in (("REFCLK_P", "E7", "A13"), ("REFCLK_N", "E8", "A14")):
        expect(host, "J1", drive_pin, signal)
        expect(dock, "J2", slot_pin, signal)
    expect(host, "J1", "E5", "HOST_RESET_N")
    expect(dock, "J2", "A11", "SLOT_RESET_N")
    for row in rows:
        signal = row["signal"]
        p1, p2 = row["host_oculink"], row["dock_oculink"]
        if crossover[p1] != p2:
            raise ValueError(f"cable P1.{p1} does not reach P2.{p2}")
        expect(host, "J1", row["u2_device"], signal)
        expect(host, "J2", p1, signal)
        expect(dock, "J1", p2, signal)
        slot_net = "SLOT_RESET_N" if signal == "HOST_RESET_N" else signal
        expect(dock, "J2", row["slot"].split()[0], slot_net)
    cable_grounds = " ".join(f"{row}{pin}" for row in "AB" for pin in (2, 5, 8, 11, 14, 17, 20))
    expect(host, "J2", cable_grounds, "GND")
    expect(dock, "J1", cable_grounds, "GND")
    for nets, port in ((host, "J2"), (dock, "J1")):
        expect(nets, port, "SH", "GND")
        for pin in "A1 B1 A9 B9 A10 B10 A21 B21".split():
            assert nets[port, pin].startswith("unconnected-"), (port, pin)
    expect(host, "J1", "P4", "GND")
    for pin in ("E3", "P1", "P2", "P3", "P7", "P8", "P9", "P10", "P13", "P14", "P15"):
        if not host["J1", pin].startswith("unconnected-"):
            raise ValueError(f"unexpected host connection on J1.{pin}")
    expect(dock, "U4", "1", "HOST_RESET_N")
    expect(dock, "U4", "2", "RAILS_OK")
    expect(dock, "U4", "4", "SLOT_RESET_N")
    expect(dock, "J2", "A2 A3 B1 B2 B3", "SLOT_12V")
    expect(dock, "J2", "A9 A10 B8", "SLOT_3V3")
    expect(dock, "J3", "1", "DISK_12V")
    expect(dock, "J3", "2 3", "GND")
    expect(dock, "J5", "1", "SLOT_12V")
    expect(dock, "J5", "2", "GND")
    if not dock["J3", "4"].startswith("unconnected-"):
        raise ValueError("unexpected 5 V connection at disk input")
    print("verified 19 signal paths, cable grounds, host supply isolation and dock power/reset nets")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        check_vectors()
        directory = Path(temp)
        check_link(check_board("host", directory), check_board("dock", directory))

