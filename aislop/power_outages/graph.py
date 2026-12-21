#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# dependencies = ["matplotlib>=3.9"]
# ///
"""Render PNG graphs from each provider's outage database."""

import argparse
import os
import sqlite3
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter

from providers import PROVIDERS

DATA_ROOT = Path(os.environ.get("POWER_OUTAGES_DIR", "/mnt/data/erin/power_outages"))
TZ = ZoneInfo("America/Los_Angeles")
FLAP_GRACE = 30 * 60  # an outage gone for less than this was a feed glitch

# dataviz reference palette, light mode; fixed slot order
SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#4a3aa7", "#e34948"]
OTHER = "#b5b3ad"
SURFACE, INK, INK2, GRID = "#fcfcfb", "#0b0b0b", "#52514e", "#e6e5e1"

plt.rcParams.update({
    "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "axes.edgecolor": GRID, "axes.labelcolor": INK2, "axes.titlecolor": INK,
    "axes.titlesize": 13, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
    "axes.grid": True, "axes.grid.axis": "y", "grid.color": GRID, "grid.linewidth": 0.8,
    "xtick.color": INK2, "ytick.color": INK2, "xtick.major.size": 0, "ytick.major.size": 0,
    "legend.frameon": False, "legend.labelcolor": INK2, "font.size": 10,
    "lines.linewidth": 2,
})
thousands = FuncFormatter(lambda v, _: f"{v / 1000:.0f}k" if v >= 1000 else f"{v:.0f}")


def local(t: int) -> datetime:
    return datetime.fromtimestamp(t, TZ)


def fmt_time_axis(ax):
    loc = mdates.AutoDateLocator(tz=TZ, maxticks=10)
    ax.xaxis.set_major_locator(loc)
    ax.xaxis.set_major_formatter(mdates.ConciseDateFormatter(loc, tz=TZ))


def replay(db, since: int):
    """Yield (fetched_at, {event_id: state}) for each successful poll, oldest first."""
    snap_t = dict(db.execute("SELECT id, fetched_at FROM snapshots"))
    states, by_event = defaultdict(list), defaultdict(list)
    for eid, sid, present, cust, status, cause in db.execute(
            "SELECT event_id, snapshot_id, present, customers, status, cause FROM outage_states "
            "ORDER BY snapshot_id"):
        states[sid].append((eid, present, cust, status, cause))
        by_event[eid].append((sid, present))
    # PSE's feed drops batches of outages for a few minutes; don't draw those as restorations
    blips = {(eid, sid) for eid, rows in by_event.items()
             for (sid, present), (nxt, _) in zip(rows, rows[1:])
             if not present and snap_t[nxt] - snap_t[sid] <= FLAP_GRACE}
    active = {}
    for sid, t in db.execute(
            "SELECT id, fetched_at FROM snapshots WHERE error IS NULL AND body_hash IS NOT NULL "
            "ORDER BY id"):
        for eid, present, cust, status, cause in states.get(sid, ()):
            if present:
                active[eid] = (cust, status, cause)
            elif (eid, sid) not in blips:
                active.pop(eid, None)
        if t >= since:
            yield t, active


def stacked(ax, times, series: dict[str, list[int]], top_n: int = 7):
    totals = Counter({k: max(v) for k, v in series.items()})
    keep = [k for k, _ in totals.most_common(top_n)]
    rest = [k for k in series if k not in keep]
    ys, labels, colors = [series[k] for k in keep], keep, SERIES[:len(keep)]
    if rest:
        ys.append([sum(series[k][i] for k in rest) for i in range(len(times))])
        labels.append(f"Other ({len(rest)})")
        colors.append(OTHER)
    ax.stackplot(times, ys, labels=labels, colors=colors, step="post",
                 edgecolor=SURFACE, linewidth=0.6)
    ax.yaxis.set_major_formatter(thousands)
    ax.legend(loc="upper left", bbox_to_anchor=(1.01, 1), fontsize=9)
    fmt_time_axis(ax)


def save(fig, out: Path, name: str):
    fig.savefig(out / name, dpi=150, bbox_inches="tight")
    plt.close(fig)
    print(out / name)


def render(provider, hours: float):
    path = DATA_ROOT / provider.DIR / "outages.sqlite"
    if not path.exists():
        print(f"{provider.KEY}: no database yet")
        return
    out = path.parent / "graphs"
    out.mkdir(exist_ok=True)
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    since = int(datetime.now().timestamp() - hours * 3600) if hours else 0
    areas = dict(db.execute("SELECT event_id, area FROM outages"))

    times, total, count = [], [], []
    by = {"area": defaultdict(list), "cause": defaultdict(list), "status": defaultdict(list)}
    for i, (t, active) in enumerate(replay(db, since)):
        times.append(local(t))
        total.append(sum(s[0] for s in active.values()))
        count.append(len(active))
        agg = {k: Counter() for k in by}
        for eid, (cust, status, cause) in active.items():
            agg["area"][areas.get(eid) or "?"] += cust
            agg["cause"][cause or "(none)"] += cust
            agg["status"][status or "(none)"] += cust
        for k, c in agg.items():
            for key in c.keys() | by[k].keys():
                by[k].setdefault(key, [0] * i).append(c[key])
    if not times:
        print(f"{provider.KEY}: no snapshots yet")
        return
    now = f"as of {times[-1]:%b %-d %-I:%M %p}"

    # overview: two panels sharing x instead of a dual axis
    fig, (a1, a2) = plt.subplots(2, 1, figsize=(12, 7), sharex=True,
                                 gridspec_kw={"height_ratios": [2, 1]})
    a1.fill_between(times, total, step="post", color=SERIES[0], alpha=0.18, linewidth=0)
    a1.step(times, total, where="post", color=SERIES[0])
    a1.set_title(f"{provider.NAME}: customers without power — {total[-1]:,} {now}")
    a1.yaxis.set_major_formatter(thousands)
    pk = max(range(len(total)), key=total.__getitem__)
    a1.set_ylim(0, total[pk] * 1.18 or 1)  # headroom so the peak label clears the title
    edge = "left" if pk < len(total) * 0.1 else "right" if pk > len(total) * 0.9 else "center"
    a1.annotate(f"peak {total[pk]:,}\n{times[pk]:%b %-d %-I:%M %p}", (times[pk], total[pk]),
                xytext=(0, 8), textcoords="offset points", ha=edge, va="bottom",
                color=INK2, fontsize=9)
    a2.step(times, count, where="post", color=SERIES[0])
    a2.set_title(f"Active outage events — {count[-1]:,}", fontsize=11)
    a2.set_ylim(bottom=0)
    fmt_time_axis(a2)
    save(fig, out, "overview.png")

    for key, title in [("area", "Customers out by area"), ("cause", "Customers out by cause"),
                       ("status", "Customers out by repair status")]:
        fig, ax = plt.subplots(figsize=(12, 5.5))
        stacked(ax, times, by[key])
        ax.set_title(f"{provider.NAME} · {title} — {now}")
        save(fig, out, f"by_{key}.png")

    # where it's worst right now
    cur = sorted(((v[-1], k) for k, v in by["area"].items() if v[-1]), reverse=True)[:25]
    if cur:
        fig, ax = plt.subplots(figsize=(10, 0.32 * len(cur) + 1.2))
        ax.barh([k for _, k in cur][::-1], [v for v, _ in cur][::-1], color=SERIES[0], height=0.7)
        for i, (v, _) in enumerate(cur[::-1]):
            ax.text(v, i, f" {v:,}", va="center", color=INK2, fontsize=8)
        ax.grid(axis="x")
        ax.grid(axis="y", visible=False)
        ax.xaxis.set_major_formatter(thousands)
        ax.set_title(f"{provider.NAME} · Top areas by customers out — {now}")
        save(fig, out, "areas_now.png")

    # history the watcher missed: outages still open at the first poll, by start time
    first = db.execute(
        "SELECT MIN(fetched_at) FROM snapshots WHERE error IS NULL AND body_hash IS NOT NULL"
    ).fetchone()[0]
    rows = db.execute(
        "SELECT o.start_at, s.customers FROM outage_states s JOIN outages o USING (event_id) "
        "WHERE s.snapshot_id = (SELECT MIN(id) FROM snapshots WHERE fetched_at = ?) "
        "AND s.present = 1 AND o.start_at IS NOT NULL ORDER BY o.start_at", (first,)).fetchall()
    if rows:
        acc, xs, ys = 0, [], []
        for start, cust in rows:
            acc += cust
            xs.append(local(start))
            ys.append(acc)
        xs.append(local(first))
        ys.append(acc)
        # a few months-old stragglers would squash the storm; start where 0.5% of customers are in
        lo = next(x for x, y in zip(xs, ys) if y >= acc * 0.005)
        fig, ax = plt.subplots(figsize=(12, 5))
        ax.fill_between(xs, ys, step="post", color=SERIES[1], alpha=0.18, linewidth=0)
        ax.step(xs, ys, where="post", color=SERIES[1])
        ax.set_xlim(lo - (xs[-1] - lo) * 0.02, xs[-1])
        ax.set_title(f"{provider.NAME} · Backfill: customers still out at first poll ({local(first):%b %-d %-I:%M %p}),"
                     " by outage start time", pad=22)
        ax.text(0, 1.02, "lower bound — outages already restored before the watcher started "
                "aren't in the feed", transform=ax.transAxes, color=INK2, fontsize=9, va="bottom")
        ax.yaxis.set_major_formatter(thousands)
        ax.set_ylim(bottom=0)
        fmt_time_axis(ax)
        save(fig, out, "backfill.png")

    # map of what's out right now plus what's been restored
    pts = db.execute(
        "SELECT o.lon, o.lat, s.customers, o.ended_at IS NULL FROM outages o "
        "JOIN outage_states s ON s.event_id = o.event_id AND s.present = 1 "
        "AND s.snapshot_id = (SELECT MAX(snapshot_id) FROM outage_states "
        "                     WHERE event_id = o.event_id AND present = 1) "
        "WHERE o.lon IS NOT NULL").fetchall()
    if pts:
        lons, lats = [p[0] for p in pts], [p[1] for p in pts]
        ratio = (max(lons) - min(lons)) * 0.68 / max(max(lats) - min(lats), 1e-3)
        fig, ax = plt.subplots(figsize=(min(max(10 * ratio, 6), 14), 10))
        for is_active, color, label in [(0, OTHER, "restored"), (1, SERIES[0], "out now")]:
            sel = [p for p in pts if p[3] == is_active]
            if sel:
                ax.scatter([p[0] for p in sel], [p[1] for p in sel],
                           s=[max(8, p[2] ** 0.5 * 4) for p in sel], color=color, alpha=0.55,
                           edgecolors=SURFACE, linewidths=0.6, label=f"{label} ({len(sel):,})")
        ax.set_aspect(1 / 0.68)  # ~cos(47°) so the map isn't squashed
        ax.grid(False)
        ax.set_xticks([])
        ax.set_yticks([])
        ax.set_title(f"{provider.NAME} · Outage locations\nsized by customers — {now}")
        ax.legend(loc="lower left", markerscale=0.6)
        save(fig, out, "map.png")

    durs = [(end - start) / 3600 for start, end in db.execute(
        "SELECT start_at, ended_at FROM outages WHERE ended_at IS NOT NULL AND start_at IS NOT NULL")]
    if durs:
        fig, ax = plt.subplots(figsize=(10, 4.5))
        ax.hist(durs, bins=40, color=SERIES[2], edgecolor=SURFACE, linewidth=1)
        ax.set_title(f"{provider.NAME} · Restored outages: hours without power ({len(durs):,} outages)")
        ax.set_xlabel("hours from outage start to dropping off the map")
        save(fig, out, "durations.png")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("provider", nargs="*", choices=sorted(PROVIDERS), help="default: all")
    ap.add_argument("--hours", type=float, default=0, help="only the last N hours (0 = all)")
    args = ap.parse_args()
    for key in args.provider or sorted(PROVIDERS):
        render(PROVIDERS[key], args.hours)


if __name__ == "__main__":
    main()
