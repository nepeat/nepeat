#!/usr/bin/env python3
"""ATSC PSIP for one EQAM QAM, kept current for TSDuck's inject --poll-files.

Started by scripts/channels.sh (psip_start), which has already written
cvct.xml/cvct.bin into --dir. Writes into --dir:
  stt.xml           every second (GPS time, US daylight-saving flag)
  eit0..8.xml       EIT-0..EIT-8: the current 3-hour UTC slot and the next 8
  ett0..8.xml       their event descriptions (ETT-k pairs with EIT-k)
  mgt.xml           MGT listing CVCT, EIT-k and ETT-k with versions and sizes

Events, per program in --progs (source_id = channel number):
  * the --local channel, if it plays a playlist (PLAYLIST_<ch>[_<MM>] in the
    environment): one event per play, from the playout start in --dir/t0 (ms,
    written by channels.sh just before tsp starts) and each file's exact
    duration, 27 hours ahead. A month boundary ends the run (channels.sh stops
    ffmpeg there and systemd restarts it ~6 s later) and the next month's list
    starts. Title and description come from "<file>.epg" ("Title|Description"),
    else from EPG_<ch>, else the file name.
  * any other program with EPG_<ch>="Title|Description": one long event that
    started an hour ago and lasts the 20-bit maximum (~12 days).
Each table's version only changes when its content does.
"""
import argparse
import json
import os
import subprocess
import sys
import time
from xml.sax.saxutils import quoteattr

# The service invokes this script with python -I, which omits its directory.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playlist_plan import files_for, next_month, resolve

GPS_EPOCH = 315964800      # 1980-01-06 00:00:00 UTC
LEAP = 18                  # GPS - UTC since 2017
SLOT = 3 * 3600            # EIT-k covers 3-hour UTC slots
NSLOTS = 9                 # EIT-0..8: at least 24 hours ahead
AHEAD = NSLOTS * SLOT
RESTART_GAP = 6.0          # seconds between a month's run ending and the next starting
MAXLEN = 1048575           # 20-bit length_in_seconds
HDR = '<?xml version="1.0" encoding="UTF-8"?>\n<tsduck>\n'

ap = argparse.ArgumentParser()
ap.add_argument("--dir", required=True)
ap.add_argument("--media", required=True)
ap.add_argument("--local", required=True, type=int)
ap.add_argument("--progs", required=True)
ap.add_argument("--tstabcomp", required=True)
ap.add_argument("--ffprobe", required=True)
ap.add_argument("--playlist", help="resolved manifest used to build the local ffconcat input")
args = ap.parse_args()
plan = None
if args.playlist:
    with open(args.playlist) as f:
        plan = json.load(f)
D = args.dir
PROGS = [int(p) for p in args.progs.split()]
os.environ["TZ"] = os.environ.get("EPG_TZ", "America/Los_Angeles")
time.tzset()


def log(msg):
    print(time.strftime("%F %T"), "psip:", msg, flush=True)


def put(name, body):
    tmp = os.path.join(D, "." + name)
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(HDR + body + "</tsduck>\n")
    os.replace(tmp, os.path.join(D, name))


def size(name):
    """Compiled section size of an XML table file (for the MGT)."""
    out = os.path.join(D, "." + name + ".bin")
    r = subprocess.run([args.tstabcomp, "-o", out, os.path.join(D, name)],
                       capture_output=True, text=True)
    if r.returncode:
        log("tstabcomp %s: %s" % (name, r.stderr.strip()))
        return 0
    return os.path.getsize(out)


def split_epg(s):
    title, _, desc = s.partition("|")
    return title.strip(), desc.strip()


def file_epg(f, ch):
    try:
        with open(f + ".epg", encoding="utf-8") as e:
            return split_epg(e.readline())
    except OSError:
        pass
    if os.environ.get("EPG_%d" % ch):
        return split_epg(os.environ["EPG_%d" % ch])
    return os.path.splitext(os.path.basename(f))[0], ""


def schedule(ch, t0, now):
    """(start, length, title, desc) for every play from t0 until now + AHEAD."""
    out, start, end = [], t0, now + AHEAD
    while start < end:
        if start < plan["until"]:
            files = plan["entries"]
        else:
            try:
                files = resolve(files_for(ch, args.media, start), args.ffprobe)
            except (ValueError, OSError, subprocess.CalledProcessError) as error:
                log(f"future playlist unavailable: {error}")
                break
        if not files:
            break
        boundary = next_month(start)
        i = 0
        while start < end and start < boundary:
            f, d = files[i % len(files)]
            title, desc = file_epg(f, ch)
            out.append((start, min(d, boundary - start), title, desc))
            start += d
            i += 1
        if start >= boundary:            # run stopped at the boundary; restart
            start = boundary + RESTART_GAP
    return out


def events_for(now):
    """{source_id: [(start, length, title, desc), ...]}"""
    ev = {}
    for p in PROGS:
        if p == args.local and plan:
            try:
                t0 = int(open(os.path.join(D, "t0")).read().strip()) / 1000.0
            except (OSError, ValueError):
                t0 = now
            ev[p] = schedule(p, t0, now)
        elif os.environ.get("EPG_%d" % p):
            title, desc = split_epg(os.environ["EPG_%d" % p])
            ev[p] = [((int(now) // 3600 - 1) * 3600, MAXLEN, title, desc)]
    return ev


def event_id(start):
    # stable across rebuilds and unique for ~11 days (plays are minutes apart)
    return int(start) // 60 % 16383 + 1


def tables(ev, slot0):
    """Bodies (without version) of EIT-k and ETT-k, k = 0..NSLOTS-1."""
    eits, etts = [], []
    for k in range(NSLOTS):
        lo, hi = slot0 + k * SLOT, slot0 + (k + 1) * SLOT
        eit, ett = "", ""
        for src, lst in ev.items():
            sel = [e for e in lst if e[0] < hi and e[0] + e[1] > lo]
            if not sel:
                continue
            eit += '  <ATSC_EIT version="{v}" source_id="%d">\n' % src
            for start, length, title, desc in sel:
                eid = event_id(start)
                eit += ('    <event event_id="%d" start_time="%s" ETM_location="%d" length_in_seconds="%d">'
                        '<title_text><string language="eng" text=%s/></title_text></event>\n'
                        % (eid, time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(int(start))),
                           1 if desc else 0, min(MAXLEN, max(1, round(length))), quoteattr(title[:120])))
                if desc:
                    ett += ('  <ETT version="{v}" ETT_table_id_extension="%d" ETM_id="%d">'
                            '<extended_text_message><string language="eng" text=%s/></extended_text_message></ETT>\n'
                            % (eid, (src << 16) | (eid << 2) | 2, quoteattr(desc[:200])))
            eit += "  </ATSC_EIT>\n"
        eits.append(eit)
        etts.append(ett)
    return eits, etts


cvct_bytes = os.path.getsize(os.path.join(D, "cvct.bin"))
last = {}                  # file name -> body without version
ver = {}                   # file name -> version
nbytes = {}                # file name -> compiled size
mgt_ver = -1
built_slot, built_t0 = None, None
dst, dst_checked = (False, 0, 0), 0


def dst_flags(now):
    lt = time.localtime(now)
    base = int(now) // 3600 * 3600
    for h in range(1, 24 * 32):
        x = time.localtime(base + h * 3600)
        if x.tm_isdst != lt.tm_isdst:
            if x.tm_mon == lt.tm_mon:
                return lt.tm_isdst > 0, x.tm_mday, x.tm_hour
            break
    return lt.tm_isdst > 0, 0, 0


while True:
    now = time.time()
    slot0 = int(now) // SLOT * SLOT
    try:
        t0_mtime = os.path.getmtime(os.path.join(D, "t0"))
    except OSError:
        t0_mtime = None
    if slot0 != built_slot or t0_mtime != built_t0:
        built_slot, built_t0 = slot0, t0_mtime
        ev = events_for(now)
        eits, etts = tables(ev, slot0)
        changed = mgt_ver < 0
        for k in range(NSLOTS):
            for name, body in (("eit%d.xml" % k, eits[k]), ("ett%d.xml" % k, etts[k])):
                if last.get(name) != body:
                    last[name] = body
                    ver[name] = (ver.get(name, 0) + 1) % 32
                    put(name, body.replace("{v}", str(ver[name])))
                    nbytes[name] = size(name) if body else 0
                    changed = True
        if changed:
            mgt_ver = (mgt_ver + 1) % 32
            rows = ['    <table type="CVCT-current" PID="0x1FFB" version_number="0" number_bytes="%d"/>' % cvct_bytes]
            for k in range(NSLOTS):
                rows.append('    <table type="EIT-%d" PID="0x%04X" version_number="%d" number_bytes="%d"/>'
                            % (k, 0x1D00 + k, ver["eit%d.xml" % k], nbytes["eit%d.xml" % k]))
                rows.append('    <table type="ETT-%d" PID="0x%04X" version_number="%d" number_bytes="%d"/>'
                            % (k, 0x1E00 + k, ver["ett%d.xml" % k], nbytes["ett%d.xml" % k]))
            put("mgt.xml", '  <MGT version="%d">\n%s\n  </MGT>\n' % (mgt_ver, "\n".join(rows)))
            n = sum(len(v) for v in ev.values())
            first = min((e for v in ev.values() for e in v if e[0] + e[1] > now), default=None)
            log("tables v%d: %d events through %s; on now: %s" % (
                mgt_ver, n,
                time.strftime("%F %T", time.localtime(max((e[0] + e[1] for v in ev.values() for e in v), default=now))),
                "%s (%s)" % (first[2], time.strftime("%T", time.localtime(first[0]))) if first else "-"))
    if now - dst_checked > 60:
        dst, dst_checked = dst_flags(now), now
    put("stt.xml", '  <STT system_time="%d" GPS_UTC_offset="%d" DS_status="%s" DS_day_of_month="%d" DS_hour="%d"/>\n'
        % (int(now) - GPS_EPOCH + LEAP, LEAP, "true" if dst[0] else "false", dst[1], dst[2]))
    time.sleep(1 - (time.time() % 1))
