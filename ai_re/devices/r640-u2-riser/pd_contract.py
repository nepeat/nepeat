"""Evaluate a captured TPS26750 fixed EPR contract. Offline review tool, no I/O."""
import argparse


def eligible(profile, status, pdo, rdo):
    """Accept only a consistent snapshot; PDO and RDO arguments are their low 32 bits."""
    if not 0 <= status < 2**32 or not 0 < pdo < 2**32 or not 0 < rdo < 2**32:
        return False
    present = bool(status & 1)
    attached = ((status >> 1) & 7) in (6, 7)
    source = bool(status & (1 << 5))
    if not present or not attached or source or pdo >> 30:
        return False
    position = rdo >> 28
    giveback_or_mismatch = bool(rdo & (3 << 26))
    epr_flags = (rdo >> 20) & 7
    if not 8 <= position <= 13 or giveback_or_mismatch or epr_flags != 4:
        return False
    mv = ((pdo >> 10) & 1023) * 50
    offered = (pdo & 1023) * 10
    operating = ((rdo >> 10) & 1023) * 10
    maximum = (rdo & 1023) * 10
    if not 0 < operating <= maximum <= offered <= 5000:
        return False
    if profile == "slot":
        return mv in (28000, 36000, 48000) and operating >= 4290
    if profile == "slot+aux":
        return mv == 48000 and operating == 5000
    raise ValueError(f"unknown hardware profile {profile}")


def check_vectors():
    attached = 0x0F
    def pdo(mv, ma):
        return (mv // 50 << 10) | (ma // 10)
    def rdo(position, ma, maximum=None):
        return (position << 28) | (1 << 22) | (ma // 10 << 10) | ((maximum or ma) // 10)
    low = pdo(28000, 5000), rdo(8, 4290)
    high = pdo(48000, 5000), rdo(10, 5000)
    assert eligible("slot", attached, *low) and eligible("slot+aux", 0x0D, *high)
    assert not eligible("slot+aux", attached, *low)
    for status in (0, 0x01, 0x07, 0x0E, attached | 0x20):
        assert not eligible("slot", status, *low)
    for source, request in (
        (0, 0), (pdo(20000, 5000), rdo(5, 5000)), (low[0] | 3 << 30, low[1]),
        (low[0], rdo(8, 4280, 5000)), (pdo(28000, 4000), low[1]),
        (low[0], rdo(8, 4290, 4200)), (low[0], rdo(0, 4290)), (low[0], rdo(14, 4290)),
        (low[0], low[1] & ~(1 << 22)), (low[0], low[1] | (1 << 20)),
        (low[0], low[1] | 1 << 26), (low[0], low[1] | 1 << 27),
    ):
        assert not eligible("slot", attached, source, request)
    assert not eligible("slot+aux", attached, high[0], rdo(10, 4990, 5000))
    print("PD admission vectors passed for both fixed-EPR profiles and rejected captures")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=("slot", "slot+aux"))
    for name in ("status", "pdo", "rdo"):
        parser.add_argument(name, type=lambda text: int(text, 0))
    args = parser.parse_args()
    print("contract eligible" if eligible(args.profile, args.status, args.pdo, args.rdo)
          else "contract ineligible")
