"""Did the food camera move? Find camera epochs and build per-epoch empty-scene medians.

  python -m emma3d.calib.stability

1. one frame per empty-scene negative clip (ffmpeg, 1 s in) -> data/calib/work/neg/*.png
2. SIFT + RANSAC homography between time-consecutive frames (negatives + first frame of every cat clip);
   a jump is a median feature displacement > 5 px with enough inliers on both sides
3. per epoch: median of up to 40 negatives -> data/calib/work/median_<epoch>.png (input to fit.py)
Writes data/calib/work/motion.json and data/calib/work/epochs.json.
"""
from __future__ import annotations

import glob
import json
import os
import subprocess
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
PROTECT = Path("/home/erin/nepeat/aislop/emmanet/data/raw/protect")
CAM = "tp-link-tapo-c120"
WORK = ROOT / "data/calib/work"


def extract_negatives():
    (WORK / "neg").mkdir(parents=True, exist_ok=True)
    for f in sorted((PROTECT / "negatives" / CAM).glob("*.mp4")):
        out = WORK / "neg" / (f.stem + ".png")
        if not out.exists():
            subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "4", "-ss", "1", "-i", str(f),
                            "-frames:v", "1", str(out)], check=False)


def items():
    out = []
    for p in glob.glob(str(WORK / "neg/*.png")):
        out.append((int(Path(p).stem[3:]), "neg", p))
    for d in sorted(glob.glob(str(PROTECT / "frames" / CAM / "*"))):
        n = os.path.basename(d)
        j = PROTECT / "clips" / CAM / (n + ".json")
        if not j.exists():
            j = PROTECT / "clips" / CAM / (n.split("_")[0] + ".json")
        if j.exists():
            m = json.loads(j.read_text())
            out.append((m["start"], "clip", d + "/0001.jpg", m["end"]))
    return sorted(out)


def motion(its):
    sift = cv2.SIFT_create(4000)
    mask = np.full((720, 1280), 255, np.uint8)
    mask[:40, :480] = 0  # timestamp

    def feat(p):
        g = cv2.cvtColor(cv2.resize(cv2.imread(p), (1280, 720), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        return sift.detectAndCompute(g, mask)

    bf = cv2.BFMatcher()

    def rel(a, b):
        m = bf.knnMatch(a[1], b[1], k=2)
        g = [x for x, y in m if x.distance < 0.75 * y.distance]
        if len(g) < 12:
            return None
        pa = np.float32([a[0][x.queryIdx].pt for x in g]); pb = np.float32([b[0][x.trainIdx].pt for x in g])
        Hm, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 2.0)
        if Hm is None:
            return None
        inl = inl.ravel() > 0
        return int(inl.sum()), float(np.median(np.linalg.norm(pb[inl] - pa[inl], axis=1))) * 2  # full-res px

    fs = [feat(it[2]) for it in its]
    return [dict(t=it[0], kind=it[1], path=it[2], end=(it[3] if len(it) > 3 else it[0] + 5000),
                 first=rel(fs[0], fs[i]), last=rel(fs[-1], fs[i]), prev=rel(fs[i - 1], fs[i]) if i else None)
            for i, it in enumerate(its)]


def epochs(mot, jump_px=5.0):
    """Split at large displacements to the previous frame. A clip during which the camera moved (its first
    frame matches the old view, the next item does not) is dropped from both epochs."""
    cuts = [i for i, o in enumerate(mot) if o["prev"] is not None and o["prev"][1] > jump_px]
    bounds, start = [], 0
    for c in cuts + [len(mot)]:
        bounds.append((start, c))
        start = c
    eps = []
    for k, (a, b) in enumerate(bounds):
        idx = list(range(a, b))
        # last item before a cut that matched the previous view only weakly (< 40 inliers) = the moving clip
        moving = []
        if b < len(mot) and idx and mot[idx[-1]]["prev"] and mot[idx[-1]]["prev"][0] < 40:
            moving = [idx.pop()]
        eps.append(dict(name=chr(ord("A") + k), first=idx[0], last=idx[-1], moving=moving,
                        start_ms=mot[idx[0]]["t"] if k else 0, end_ms=None, n_neg=sum(mot[i]["kind"] == "neg" for i in idx),
                        n_clip=sum(mot[i]["kind"] == "clip" for i in idx)))
    for k, e in enumerate(eps):
        e["end_ms"] = (mot[e["moving"][0]]["t"] if e["moving"] else eps[k + 1]["start_ms"]) if k + 1 < len(eps) else 2**62
    return eps


def medians(mot, eps):
    for e in eps:
        ps = [mot[i]["path"] for i in range(e["first"], e["last"] + 1) if mot[i]["kind"] == "neg"]
        ps = ps[:: max(1, len(ps) // 40)]
        med = np.median(np.stack([cv2.imread(p) for p in ps]), axis=0).astype(np.uint8)
        cv2.imwrite(str(WORK / f"median_{e['name']}.png"), med)


def main():
    extract_negatives()
    mf = WORK / "motion.json"
    mot = json.loads(mf.read_text()) if mf.exists() else motion(items())
    mf.write_text(json.dumps(mot))
    eps = epochs(mot)
    (WORK / "epochs.json").write_text(json.dumps(eps, indent=1))
    medians(mot, eps)
    for e in eps:
        print(e)


if __name__ == "__main__":
    main()
