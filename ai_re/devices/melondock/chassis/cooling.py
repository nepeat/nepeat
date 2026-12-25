"""Air flow, chip temperature, noise and fans-stopped estimates for the 1U melondock.

Run: uv run cooling.py          (writes cooling.txt)

Fin pitch, fin height and heatsink resistance are not published, so they are sampled over the ranges
in draw(). Only samples that reproduce nepeat's reading are kept: about 44 C on an idling BlueField-2
(about 24 W) in front of a free-standing 120 x 38 mm fan.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.*"]
# ///
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
CFM, MMH2O = 0.000471947, 9.80665
RHO, MU, K_AIR, CP, PR = 1.16, 1.87e-5, 0.0263, 1007.0, 0.71
FANS = json.loads((HERE / "fans.json").read_text())

# Free areas from check.py, mm2. DUCT is taken smaller than the 3200 drawn: half of the first fan
# blows at the slanted wall beside the board.
AREA = dict(intake=2300.0, front=1280.0, jets=80.0, bleed=205.0, duct=2100.0)
GRILLE = 510.0                                # the part of "front" that lies in front of our board
BOARD_W, CHIP_W = 2.6, 2.8                    # everything on our board but the USB4 controller, and that controller; board-interface.json

# L along the air, W across it, H total height; None is sampled.
CARDS = {
    # Outline scaled from a photo of a 0JNDCM, +/- 5 mm. Two finned blocks, 5 mm apart.
    "BF2 25G": dict(L=89.0, W=93.0, H=None, pitch=(2.6, 3.3)),
    "BF3 single slot": dict(L=139.6, W=92.7, H=10.2, pitch=(1.5, 3.3)),
}
LOADS = [("BF2 25G", 24), ("BF2 25G", 42), ("BF2 25G", 63), ("BF3 single slot", 35), ("BF3 single slot", 75)]
lines = []


def say(text=""):
    print(text, flush=True)
    lines.append(text)


def draw(n, rng):
    u = rng.uniform
    return dict(
        pitch=u(0, 1, n), fin=u(0.25, 0.6, n), base=u(3.0, 5.0, n), height=u(11.0, 14.0, n),
        r_js=u(0.10, 0.60, n),       # chip to heatsink base, K/W
        share=u(0.70, 1.0, n),       # share of the card's heat leaving through the fins
        wet=u(0.95, 1.25, n),        # roof, dimples and entry effects against a plain channel
        leak=u(150, 400, n),         # gaps after foam: between the two blocks and under the base plate, mm2
        spare=u(1.5, 3.5, n),        # kept so that the samples stay the same as in the first version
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
    return area_mm2 * 1e-6 * np.sqrt(2 * np.maximum(dp, 0) / (2.5 * RHO))


def head(k, q, area_mm2):
    return k * RHO / 2 * (q / (area_mm2 * 1e-6)) ** 2


def calibrated(n=80000, seed=7):
    p = draw(n, np.random.default_rng(seed))
    t = p["room"] + p["idle"] * p["share"] * resistance(p, CARDS["BF2 25G"], p["v_free"])
    keep = np.abs(t - 44) < 1.5
    say(f"{keep.mean():.0%} of {n} samples reproduce 44 C at idle; 1500 used")
    p = {k: v[keep][:1500] for k, v in p.items()}
    rng = np.random.default_rng(11)
    p["fit"] = rng.uniform(0.75, 1.0, 1500)      # installed fan pressure against the published curve
    p["turns"] = rng.uniform(0.3, 2.0, 1500)     # between fans and fins, velocity heads
    return p


def bank(fan, rpm, rows=2, across=3, stopped=0):
    """Pressure of the fan bank against flow. Stopped fans sit in one row and let air back through."""
    r = rpm / fan["rpm"]
    q, dp = np.array(fan["cfm"]) * r * CFM, np.array(fan["mmh2o"]) * r * r * MMH2O
    bore = np.pi / 4 * (fan["bore_mm"] * 1e-3) ** 2
    grid = np.linspace(-dp[0], dp[0], 801)
    one = np.interp(grid, dp[::-1] + np.linspace(1e-9, 0, len(dp)), q[::-1])
    one = one + bore * np.sqrt(2 * np.clip(-grid, 0, None) / (RHO * 4))
    back = bore * np.sign(grid) * np.sqrt(2 * np.abs(grid) / (RHO * 10))
    qs, total = np.linspace(0, 60 * CFM, 1500), 0
    for i in range(rows):
        k = stopped if i == rows - 1 else 0
        row = (across - k) * one - k * back
        total = total + np.interp(qs, row[::-1], grid[::-1], right=-1e3)
    return lambda x: np.interp(x, qs, total)


def noise(fan, rpm, count):
    return None if fan["dba"] is None else fan["dba"] + fan["dba_per_decade_of_speed"] * np.log10(rpm / fan["rpm"]) + 10 * np.log10(count)


def system(p, card, dp, a):
    """Flows and the pressure the fans must give, for a pressure dp across the fins."""
    b, h, n, L = sink(p, card)
    v = solve_v(dp, 2 * b * h / (b + h), L)
    fins = v * n * b * h
    past = fins + orifice(p["leak"] + a["jets"], dp)
    plenum = dp + head(p["turns"], past, a["duct"])
    bleed = orifice(a["bleed"], plenum)
    q = past + bleed
    front = head(2.5, q, a["front"])                     # the board's space and the front share one pressure
    return dict(q=q, need=plenum + front + head(2.0, q, a["intake"]), v=v, fins=fins, bleed=bleed, dp=dp)


def run(p, name, watts, fan, room=25.0, **area):
    card, a = CARDS[name], AREA | area
    out = [system(p, card, np.full_like(p["fin"], d), a) for d in np.geomspace(0.02, 200, 90)]
    F = {k: np.array([o[k] for o in out]) for k in out[0]}
    slack = p["fit"] * fan(F["q"]) - F["need"]
    i = np.maximum(np.argmax(slack < 0, axis=0), 1)
    j = np.arange(slack.shape[1])
    w = slack[i - 1, j] / (slack[i - 1, j] - slack[i, j])
    r = {k: A[i - 1, j] * (1 - w) + A[i, j] * w for k, A in F.items()}
    r["t"] = room + watts * p["share"] * resistance(p, card, r["v"])
    r["exit"] = room + watts * p["share"] / (RHO * CP * r["fins"])
    return r


def band(x, digits=0):
    lo, mid, hi = np.percentile(x, [10, 50, 90])
    return f"{mid:.{digits}f} ({lo:.{digits}f}-{hi:.{digits}f})"


def sink_on_chip(v, u, n):
    """CTS BDN12-5CB/A01 on a 10 x 10 mm chip, K/W, for air at v m/s: 16.5 in still air and 5.2 at 400 ft/min on the
    maker's data sheet, for heat spread over the whole base. Under a small chip its tape, 0.82 C in2/W, takes 5.3 K/W,
    and the heat has to spread through the base."""
    forced = 5.2 * np.sqrt(2.03 / np.maximum(v, 1e-3))
    return (16.5 ** -3 + forced ** -3) ** (-1 / 3) * u(.9, 1.2, n) + u(5, 7, n)


def controller(r, room=25.0, front=AREA["front"], seed=9):
    """Air over our board, air at the USB4 controller, and the top of its package: with the heatsink alone, and with a
    guessed 15 to 35 K/W through the board beside it. The grille draws our board's air and some of what leaves the fins."""
    u = np.random.default_rng(seed).uniform
    n = len(r["t"])
    board = room + BOARD_W / (RHO * CP * r["bleed"])
    out = r["q"] * GRILLE / front
    own, card = np.minimum(r["bleed"], out), np.maximum(out - r["bleed"], 0) * u(.3, 1, n)
    air = (own * board + card * r["exit"]) / (own + card)
    v = out / (u(900, 2400, n) * 1e-6)                           # through the heatsink's own cross-section, or all of the bay's
    alone, through = sink_on_chip(v, u, n), u(15, 35, n)
    return board, air, v, air + CHIP_W * alone, air + CHIP_W / (1 / alone + 1 / through)


def controller_still(air, seed=10):
    u = np.random.default_rng(seed).uniform
    n = len(air)
    alone, through = sink_on_chip(np.zeros(n), u, n), u(20, 45, n)
    return air + CHIP_W * alone, air + CHIP_W / (1 / alone + 1 / through)


def fans_dead(hot=None, watts=None, n=20000, seed=5):
    """Card flat in the closed case, no air movement but its own. Lid and floor beside the card, air around it, heat lost."""
    u = np.random.default_rng(seed).uniform
    room = u(21, 30, n)
    up, down = room + u(0, 15, n), room + u(0, 10, n)            # equipment above, shelf below
    a = 0.1677 * 0.1112
    h_sl, h_sf = u(4, 8, n), u(5, 9, n)                          # still air plus radiation across 8.8 and 7 mm
    h_lo, h_fo = u(6, 13, n), u(6, 13, n)                        # lid and floor to what lies above and below
    s_air, shell, vent, h_in = u(.05, .15, n), u(.35, .6, n), u(.03, .25, n), u(3, 6, n)
    out = shell + vent

    def solve(S):
        A = room + 20.0
        for _ in range(60):
            L = (h_sl * S + h_lo * up + h_in * A) / (h_sl + h_lo + h_in)
            F = (h_sf * S + h_fo * down + h_in * A) / (h_sf + h_fo + h_in)
            A = (s_air * S + out * room + a * h_in * (L + F)) / (s_air + out + 2 * a * h_in)
        return L, F, A, a * h_sl * (S - L) + a * h_sf * (S - F) + s_air * (S - A)
    if watts is None:
        L, F, A, w = solve(np.full(n, float(hot)))
        # Edge of the gate above 2.3 mm of silicone foam on the roof. rest() does the parts that carry the card.
        near, far = u(.05, .1, n) / 2.3e-3 + u(3, 6, n), u(8, 16, n)
        return L, F, A, w, (near * hot + far * A) / (near + far)
    lo, hi = np.full(n, 30.0), np.full(n, 500.0)
    for _ in range(40):
        mid = (lo + hi) / 2
        big = solve(mid)[3] > watts
        hi, lo = np.where(big, mid, hi), np.where(big, lo, mid)
    return mid


def column(top, pad, area, touch, around, tall, air, base, spread, k):
    """Top of a printed column whose pad touches something hot. Heat goes down the column, off its sides, and into its base."""
    h, conduct = air[1], k * area
    m = np.sqrt(h * around / conduct)
    c, C, S = conduct * m, np.cosh(m * tall), np.sinh(m * tall)
    g = pad * touch
    # T - air = a cosh(mz) + b sinh(mz), z down from the pad.
    pull = g / c * (c * C + spread * S)
    a = (pull * (top - air[0]) - spread * (air[0] - base)) / (c * S + spread * C + pull)
    return air[0] + a


def rests(hot, pad_mm, tail=None, n=20000, seed=6):
    """The three rests under the card's tail, 6.4 x 12 mm, and the two lid pins above it. With tail=None the tail is
    cooler than the chip, by a plain board acting as a fin beyond the heatsink; its regulators would add to that."""
    u = np.random.default_rng(seed).uniform
    L, F, A, _, _ = fans_dead(hot, n=n)
    fin = np.sqrt(u(10, 18, n) / (u(15, 40, n) * 1.57e-3))       # loss from both faces, and a multilayer board along its plane
    at = lambda far: A + (hot - A) / np.cosh(fin * far)
    t = at(.0356) if tail is None else np.full(n, float(tail))
    k, side = u(.18, .25, n), u(5, 9, n)                         # printed PC, still air plus radiation
    floor = np.sqrt((u(5, 9, n) + u(6, 13, n)) / (k * 2e-3)) * 4.9e-3       # 2 mm floor around a rest, as a round fin
    s = np.linspace(0, 6, 400)[:, None]
    k0, k1 = (np.trapezoid(np.exp(-floor * np.cosh(s)) * w, s, axis=0) for w in (1, np.cosh(s)))
    spread = 2 * np.pi * k * 2e-3 * floor * k1 / k0
    tall = 9.6 - pad_mm
    rest = column(t, u(.18, .30, n) / (pad_mm * 1e-3), 6.4 * 12e-6, 4.45 * 12e-6, 36.8e-3, tall * 1e-3, (A, side), F, spread, k)
    pin = column(t, u(.05, .10, n) / 1.6e-3, 4.8 * 4.8e-6, 4.8 * 4.8e-6, 19.2e-3, 21.7e-3, (A, side), L, spread, k)
    return t, rest, pin, at(.043)


def main():
    p = calibrated()
    nf, s4 = FANS
    say(f"\nChip temperature, C, intake air 25 C: median (10th to 90th percentile). Two rows of three fans.")
    say("dB(A) is the maker's figure for one fan plus 7.8 for six.")
    say("| fans | rpm | dB(A) | through the fins, CFM | " + " | ".join(f"{c} {w} W" for c, w in LOADS) + " |")
    say("|---" * (4 + len(LOADS)) + "|")
    for f, speeds in ((nf, (3500, 4400, 5000)), (s4, (3500, 5000, 6000))):
        for rpm in speeds:
            r = [run(p, c, w, bank(f, rpm)) for c, w in LOADS]
            db = noise(f, rpm, 6)
            say(f"| {f['name']} | {rpm} | {'not published' if db is None else f'{db:.0f}'} | {np.median(r[0]['fins']) / CFM:.1f} | " + " | ".join(band(x["t"]) for x in r) + " |")

    say(f"\nThe rest: BF2 25G, six {nf['name']} at 5000 rpm")

    def both(label, fan=bank(nf, 5000), **kw):
        r = [run(p, "BF2 25G", w, fan, **kw) for w in (24, 42)]
        say(f"  {label}: {band(r[0]['t'])} at 24 W, {band(r[1]['t'])} at 42 W")
        return r

    r = both("as designed")
    say(f"  share of samples at or below 50 C: {np.mean(r[0]['t'] <= 50):.0%} at 24 W, {np.mean(r[1]['t'] <= 50):.0%} at 42 W")
    say(f"  42 W with unlimited air, from the chip-to-base resistance alone: {band(25 + 42 * p['share'] * p['r_js'])}")
    for k in (1, 2, 3):
        both(f"{k} of 6 fans stopped, all in one row", bank(nf, 5000, stopped=k))
    both("one row only", bank(nf, 5000, rows=1))
    for t in (20.0, 30.0, 35.0):
        both(f"intake air {t:.0f} C", room=t)
    both("front openings half blocked", front=AREA["front"] / 2)
    both("half as much air for the board", bleed=AREA["bleed"] / 2)
    both("twice as much air for the board", bleed=AREA["bleed"] * 2)

    say("\nAir and heat beside the fins")
    for w, x in zip((24, 42), r):
        board, air, v, alone, both_ways = controller(x)
        say(f"  {w} W: total {np.median(x['q']) / CFM:.1f} CFM, fins {band(x['fins'] / CFM, 1)}, board {np.median(x['bleed']) / CFM:.2f}, "
            f"slots over the cages {np.median(orifice(AREA['jets'], x['dp'])) / CFM:.2f}; {np.median(x['q']) * GRILLE / AREA['front'] / CFM:.1f} leave by the grille")
        say(f"        air leaving the fins {band(x['exit'])}, over the board {band(board)}, at the USB4 controller {band(air)}, {band(v, 1)} m/s")
        say(f"        top of the USB4 controller at {CHIP_W} W: {band(both_ways)}, {band(alone)} if the board took no heat; its designer asks for 85 at most")

    say("\nFans stopped, room 21 to 30 C, temperature in C")
    for hot in (99, 115):
        L, F, A, w, g = fans_dead(hot)
        say(f"  card at {hot}: lid {band(L)}, floor {band(F)}, gate edge at the foam {band(g)}, air in the bay {band(A)}; the case can shed {band(w)} W")
        alone, both_ways = controller_still(A)
        say(f"               top of the USB4 controller {band(both_ways)}, {band(alone)} if the board took no heat")
    for hot in (99, 115):
        for pad in (1.0, 3.0):
            t, rest, pin, bracket = rests(hot, pad)
            _, worst, high, _ = rests(hot, pad, tail=hot)
            say(f"  card at {hot}, {pad:.0f} mm solid pads: top of the rests {band(rest)} with the tail at {band(t)}, {band(worst)} with the tail as hot as the chip"
                + (f"; lid pins {band(high)}, bracket {band(bracket)}" if pad == 3 else ""))
    for w in (24, 42):
        t = fans_dead(watts=w)
        say(f"  {w} W and no shutdown: {band(t)}; stays below 99 in {np.mean(t < 99):.0%}, below 115 in {np.mean(t < 115):.0%}")
    (HERE / "cooling.txt").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
