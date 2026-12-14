"""decode_best.py windows.json outdir : per 2 fps window (t +- 0.25 s) decode the 24 fps frames and keep the 2 sharpest (Laplacian var in the box)"""
import sys, json, os, numpy as np, cv2
W = json.load(open(sys.argv[1])); out = sys.argv[2]; os.makedirs(out+'/frames', exist_ok=True)
D = '/home/erin/nepeat/aislop/emmanet/data/'
res = []
for k, c in enumerate(W):
    cap = cv2.VideoCapture(c['path']); fps = cap.get(cv2.CAP_PROP_FPS)
    wins = c['wins']; idx = 0; per = {w['id']: [] for w in wins}
    first = True
    while True:
        ok, fr = cap.read()
        if not ok: break
        t = idx / fps
        for w in wins:
            if abs(t - w['t']) <= 0.25 + 1e-6:
                x0,y0,x1,y1 = [int(v) for v in w['box']]
                g = cv2.cvtColor(fr[max(0,y0):y1, max(0,x0):x1], cv2.COLOR_BGR2GRAY)
                s = float(cv2.Laplacian(g, cv2.CV_32F).var())
                per[w['id']].append((s, idx, fr if s >= min([p[0] for p in per[w['id']]] + [1e18]) or len(per[w['id']]) < 3 else None))
                per[w['id']].sort(key=lambda p: -p[0]); per[w['id']] = per[w['id']][:3]
                if first and abs(t - w['t']) < 0.5/fps:
                    ref = cv2.imread(D + 'raw/protect/frames/tp-link-tapo-c120/' + c['clip'] + '/' + w['id'].split('_')[-1] + '.jpg')
                    if ref is not None:
                        print('align check', c['clip'], idx, 'mad', float(np.abs(cv2.resize(ref,(320,180)).astype(int) - cv2.resize(fr,(320,180)).astype(int)).mean()), flush=True)
                    first = False
        idx += 1
    for wid, lst in per.items():
        base = next(w for w in wins if w['id'] == wid)
        center = [p for p in lst]
        chosen = []
        for s, i, fr in lst:
            if fr is None or any(abs(i - j) < 3 for _, j in chosen): continue
            chosen.append((s, i)); fid = f"{c['clip']}_f{i:05d}"
            cv2.imwrite(f'{out}/frames/{fid}.jpg', fr, [cv2.IMWRITE_JPEG_QUALITY, 95])
            res.append(dict(id=fid, path=f'{out}/frames/{fid}.jpg', box=base['box'], clip=c['clip'], t=round(i/fps, 3), frame=i, fps=fps, from_id=wid, lap=s))
            if len(chosen) == 2: break
    print(k, len(W), len(res), flush=True)
with open(out+'/in.jsonl','w') as f:
    for r in res: f.write(json.dumps(r)+'\n')
