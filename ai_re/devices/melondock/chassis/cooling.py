"""Fan, duct, noise and fans-stopped estimates for the melondock chassis.

Run: uv run cooling.py          (writes cooling.txt)

Fin pitch, fin height and heatsink resistance are not published, so they are sampled over
the ranges in draw(). Only samples that reproduce nepeat's reading are kept: about 44 C on
an idling BlueField-2 (about 24 W) in front of a free-standing 120 x 38 mm fan.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.*"]
# ///
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
CFM = 0.000471947
MMH2O = 9.80665
RHO, MU, K_AIR, CP, PR = 1.16, 1.87e-5, 0.0263, 1007.0, 0.71
FANS = json.loads((HERE / "fans.json").read_text())

# Free areas from check.py, mm2.
INTAKE, EXHAUST = 6100.0, 5100.0
BLEED = 250.0 + 154.0          # slot over the power parts, jet over the port cages
DUCT = 2800.0                  # smallest passage between the fans and the fins

# L along the air, W across it, H total height; None is sampled.
CARDS = {
    # Outline scaled from a photo of a 0JNDCM, +/- 5 mm. Two finned blocks, 5 mm apart.
    "BF2 25G": dict(L=89.0, W=93.0, H=None, pitch=(2.6, 3.3)),
    "BF3 single slot": dict(L=139.6, W=92.7, H=10.2, pitch=(1.5, 3.3)),
    "BF3 dual slot": dict(L=139.6, W=92.7, H=29.3, pitch=(1.5, 3.3)),
}
LOADS = [("BF2 25G", 24, "idle"), ("BF2 25G", 42, "busiest measured"), ("BF2 25G", 63, "NVIDIA maximum, second hand"),
         ("BF3 single slot", 35, "loaded, measured"), ("BF3 single slot", 75, "slot limit"),
         ("BF3 dual slot", 150, "card limit")]
lines = []


def say(text=""):
    print(text)
    lines.append(text)


def draw(n, rng):
    u = rng.uniform
    return dict(
        pitch=u(0, 1, n), fin=u(0.25, 0.6, n), base=u(3.0, 5.0, n), height=u(11.0, 14.0, n),
        r_js=u(0.10, 0.60, n),       # chip to heatsink base, K/W
        share=u(0.70, 1.0, n),       # share of the card's heat leaving through the fins
        wet=u(0.95, 1.25, n),        # roof, dimples and entry effects against a plain channel
        leak=u(150, 400, n),         # gaps after foam: between the two blocks and under the base plate, mm2
        loss=u(1.5, 3.5, n),         # turns between fan and fins, velocity heads
        room=u(21, 28, n),           # room temperature during the 44 C reading
        v_free=u(1.5, 6.0, n),       # air speed between the fins during that reading, m/s
        idle=u(22, 26, n),
    )


def sink(p, card):
    H = p["height"] if card["H"] is None else np.full_like(p["fin"], card["H"])
    lo, hi = card["pitch"]
    pitch = lo + (hi - lo) * p["pitch"]
    b, h = (pitch - p["fin"]) * 1e-3, (H - p["base"] - p["fin"]) * 1e-3
    return b, h, card["W"] / pitch, card["L"] * 1e-3


def resistance(p, card, v):
    """Chip to inlet air, K/W, for air speed v between the fins."""
    b, h, n, L = sink(p, card)
    dh = 2 * b * h / (b + h)
    gz = RHO * v * dh / MU * PR * dh / L
    # Developing laminar flow; 5.6 replaces 7.54 because these channels are about 3:1, not flat gaps.
    htc = (5.6 + 0.03 * gz / (1 + 0.016 * gz ** (2 / 3))) * K_AIR / dh * p["wet"]
    m = np.sqrt(2 * htc / (180 * p["fin"] * 1e-3))
    eta = np.tanh(m * h) / (m * h)
    area = n * L * (2 * h * eta + b * (1 + eta * 0.8))
    mcp = RHO * CP * v * n * b * h
    return p["r_js"] + 1 / (mcp * (1 - np.exp(-htc * area / mcp)))


def fin_loss(v, dh, L):
    re = np.maximum(RHO * v * dh / MU, 1)
    f = np.where(re < 2300, 80 / re, 0.316 / re ** 0.25)
    return (f * L / dh + 1.5) * RHO * v * v / 2


def solve_v(dp, dh, L):
    lo, hi = np.zeros_like(dp), np.full_like(dp, 40.0)
    for _ in range(45):
        mid = (lo + hi) / 2
        big = fin_loss(mid, dh, L) > dp
        hi, lo = np.where(big, mid, hi), np.where(big, lo, mid)
    return (lo + hi) / 2


def orifice(area_mm2, dp):
    return area_mm2 * 1e-6 * np.sqrt(2 * dp / (2.5 * RHO))


def system(p, card, dp):
    """Fan flow and pressure when the plenum sits dp above the exhaust side."""
    b, h, n, L = sink(p, card)
    v = solve_v(dp, 2 * b * h / (b + h), L)
    q_fin = v * n * b * h
    q_card = q_fin + orifice(p["leak"], dp)
    total = dp + p["loss"] * RHO / 2 * (q_card / (DUCT * 1e-6)) ** 2
    q = q_card + orifice(BLEED, total)
    total = total + 2.5 * RHO / 2 * (q / (EXHAUST * 1e-6)) ** 2 + 3.0 * RHO / 2 * (q / (INTAKE * 1e-6)) ** 2
    return q, total, v, q_fin


def fan_dp(fan, q, rpm):
    """Pressure from the nearest measured curve, moved to rpm by the fan laws."""
    c = min(fan["curves"], key=lambda c: abs(c["rpm"] - rpm))
    r = rpm / c["rpm"]
    return np.interp(q / CFM / r, c["cfm"], c["mmh2o"], right=0) * r * r * MMH2O


def noise(fan, rpm, count=1):
    a = np.array(fan["noise"])
    return float(np.interp(rpm, a[:, 0], a[:, 1])) + 10 * np.log10(count)


def operate(p, card, fan, rpm, fans=1, dead=0):
    grid = np.geomspace(0.05, 200, 70)
    out = [system(p, card, np.full_like(p["fin"], d)) for d in grid]
    Q, DP, V, F = (np.array([o[i] for o in out]) for i in range(4))
    face = np.pi / 4 * (fan["size"] * 1e-3) ** 2
    DP = DP + dead * 10 * RHO / 2 * (Q / face) ** 2       # a stopped rotor, about ten velocity heads
    slack = (fans - dead) * fan_dp(fan, Q, rpm) - DP
    i = np.maximum(np.argmax(slack < 0, axis=0), 1)
    j = np.arange(Q.shape[1])
    w = slack[i - 1, j] / (slack[i - 1, j] - slack[i, j])
    return tuple(A[i - 1, j] * (1 - w) + A[i, j] * w for A in (Q, DP, V, F))


def chip(p, name, watts, room=25.0, **kw):
    card = CARDS[name]
    q, dp, v, q_fin = operate(p, card, **kw)
    t = room + watts * p["share"] * resistance(p, card, v)
    exit_air = room + watts * p["share"] / (RHO * CP * q_fin)
    return dict(t=t, q=q / CFM, dp=dp / MMH2O, fin=q_fin / CFM, v=v, exit=exit_air)


def calibrated(n=80000, seed=7):
    p = draw(n, np.random.default_rng(seed))
    t = p["room"] + p["idle"] * p["share"] * resistance(p, CARDS["BF2 25G"], p["v_free"])
    keep = np.abs(t - 44) < 1.5
    say(f"{keep.mean():.0%} of {n} samples reproduce 44 C at idle; 1500 used")
    return {k: v[keep][:1500] for k, v in p.items()}


def band(x):
    lo, mid, hi = np.percentile(x, [10, 50, 90])
    return f"{mid:.0f} ({lo:.0f}-{hi:.0f})"


def quietest(fan, budget, count):
    """Highest speed at which count fans stay within a noise budget, dB(A); None if they never do."""
    speeds = np.arange(600, max(r for r, _ in fan["noise"]) + 1, 10)
    fit = [r for r in speeds if noise(fan, r, count) <= budget]
    return int(max(fit)) if fit else None


def fans_stopped(hot, seed=3, n=20000):
    """Temperatures of air and plastic with the fans stopped and the heatsink held at a given temperature."""
    u = np.random.default_rng(seed).uniform
    room, watts = u(21, 30, n), u(20, 30, n) * (hot - 25) / 74
    area, height, lost = u(3000, 6000, n) * 1e-6, u(0.07, 0.13, n), u(0.5, 1.2, n)
    lo, hi = np.zeros(n), np.full(n, 90.0)
    for _ in range(40):                       # air rise that carries the heat out of the vents and walls
        d = (lo + hi) / 2
        flow = area * np.sqrt(2 * 9.81 * height * d / (room + 273) / 5)
        big = RHO * CP * flow * d + lost * d > watts
        hi, lo = np.where(big, d, hi), np.where(big, lo, d)
    air = room + d
    gap, h_far, view = u(2.0, 4.0, n) * 1e-3, u(6, 12, n), u(3, 7, n)
    near = 0.045 / gap + view                 # foam or still air between the heatsink and the gate
    gate = (near * hot + h_far * air) / (near + h_far)
    h_in, h_out = u(5, 9, n), u(7, 12, n)
    shell = (h_in * air + h_out * room) / (h_in + h_out)
    return air, gate, shell


def main():
    p = calibrated()
    a12, a14, p12 = FANS
    say("\nChip temperature, C, in a 25 C room: median (10th to 90th percentile). Two fans in series.")
    say("dB(A) is Cybenetics' single-fan reading plus 3 dB for two.")
    say("| fans | rpm | dB(A) | plenum, mmH2O | through the fins, CFM | " + " | ".join(f"{c} {w} W" for c, w, _ in LOADS) + " |")
    say("|---" * (5 + len(LOADS)) + "|")
    for f in FANS:
        for rpm in ([900, 1200, 1500] if f["size"] == 140 else [1000, 1300, 1800] + ([2400, 3000] if f is p12 else [])):
            r = [chip(p, c, w, fan=f, rpm=rpm, fans=2) for c, w, _ in LOADS]
            say(f"| {f['name']} | {rpm} | {noise(f, rpm, 2):.0f} | {np.median(r[0]['dp']):.1f} | {np.median(r[0]['fin']):.1f} | "
                + " | ".join(band(x["t"]) for x in r) + " |")

    say("\nOne fan or two at the same noise, BF2 25G at 42 W")
    say("| dB(A) | " + " | ".join(f"{n} x {f['name'].replace(' PWM', '')}" for n, f in ((1, a14), (1, p12), (2, a12), (2, p12))) + " | 2 x P12 Pro, one stopped |")
    say("|---" * 6 + "|")
    for budget in (20, 25, 30, 35, 40):
        cells = []
        for n, f in ((1, a14), (1, p12), (2, a12), (2, p12)):
            rpm = quietest(f, budget, n)
            cells.append("too loud" if rpm is None else f"{band(chip(p, 'BF2 25G', 42, fan=f, rpm=rpm, fans=n)['t'])} at {rpm} rpm")
        rpm = quietest(p12, budget, 2)
        cells.append(band(chip(p, "BF2 25G", 42, fan=p12, rpm=rpm, fans=2, dead=1)["t"]))
        say(f"| {budget} | " + " | ".join(cells) + " |")

    say("\nHow close 40-50 C is, BF2 25G, 25 C room, two " + p12["name"])
    for w in (24, 42):
        for rpm in (1300, 1800, 3000):
            t = chip(p, "BF2 25G", w, fan=p12, rpm=rpm, fans=2)["t"]
            say(f"  {w} W, {rpm} rpm, {noise(p12, rpm, 2):.0f} dB(A): {band(t)}; {np.mean(t <= 50):.0%} of samples at or below 50 C")
    say(f"  42 W with unlimited air, from the chip-to-base resistance alone: {band(25 + 42 * p['share'] * p['r_js'])}")

    say("\nFans beside the card or at its tail, BF2 25G 42 W, two P12 Pro at 1300 rpm")
    straight = p | {"loss": p["loss"] - 1.5}
    for name, q in (("beside, one more turn", p), ("at the tail", straight)):
        say(f"  {name}: {np.median(chip(q, 'BF2 25G', 42, fan=p12, rpm=1300, fans=2)['t']):.1f}")

    say("\nPort cages, 25 C room, two " + p12["name"])
    for rpm in (1300, 1800):
        for w in (24, 42):
            r = chip(p, "BF2 25G", w, fan=p12, rpm=rpm, fans=2)
            dp = np.median(r["dp"]) * MMH2O
            say(f"  {rpm} rpm, {w} W: air leaving the fins {band(r['exit'])} C; jet of room air "
                f"{orifice(154, dp) / CFM:.1f} CFM at {np.sqrt(2 * dp / RHO):.1f} m/s across {np.median(r['v']):.1f} m/s")

    say("\nWhat moves the 42 W result most, two fans at 1300 rpm (correlation with chip temperature)")
    r = chip(p, "BF2 25G", 42, fan=p12, rpm=1300, fans=2)["t"]
    order = sorted(((np.corrcoef(p[k], r)[0, 1], k) for k in p), key=lambda x: -abs(x[0]))
    say("  " + ", ".join(f"{k} {c:+.2f}" for c, k in order[:5]))

    say("\nFans stopped, room 21 to 30 C, temperature in C")
    for hot in (99, 115):
        air, gate, shell = fans_stopped(hot)
        say(f"  heatsink at {hot}: air on the card side {band(air)}; duct gate beside the heatsink {band(gate)}; hood wall {band(shell)}")
    (HERE / "cooling.txt").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
