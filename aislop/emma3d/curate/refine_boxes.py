"""refine_boxes.py in.jsonl out.jsonl : re-detect the cat box on decoded frames (yolo11x COCO), nearest to the prior box"""
import sys, json, numpy as np
from ultralytics import YOLO
m = YOLO('/home/erin/nepeat/aislop/emmanet/data/weights/yolo11x.pt')
rows = [json.loads(l) for l in open(sys.argv[1])]
def iou(a, b):
    ix = max(0, min(a[2],b[2]) - max(a[0],b[0])); iy = max(0, min(a[3],b[3]) - max(a[1],b[1]))
    u = (a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1]) - ix*iy
    return ix*iy/u if u > 0 else 0
nf = 0
with open(sys.argv[2], 'w') as f:
    for i in range(0, len(rows), 8):
        batch = rows[i:i+8]
        res = m([r['path'] for r in batch], imgsz=1280, conf=0.15, classes=[15,16,17,18,19,20,21,22,23,77], verbose=False)
        for r, rs in zip(batch, res):
            bs = rs.boxes.xyxy.cpu().numpy().tolist()
            best = max(bs, key=lambda b: iou(b, r['box']), default=None)
            if best is not None and iou(best, r['box']) > 0.3:
                r['prior_box'] = r['box']; r['box'] = [round(v,1) for v in best]
            else: nf += 1; r['box_note'] = 'prior box (no re-detection)'
            f.write(json.dumps(r) + '\n')
print('no redetect', nf, 'of', len(rows))
