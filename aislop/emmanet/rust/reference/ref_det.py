"""Raw detector head output (= det_v2.onnx's output0, no NMS) of a YOLO checkpoint on fixture det inputs.
    python -I ref_det.py WEIGHTS.pt OUT.json"""
import json, sys
from pathlib import Path
import numpy as np, torch
from PIL import Image
from ultralytics import YOLO
E = Path(__file__).resolve().parents[2]   # the emmanet project directory
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
m = YOLO(sys.argv[1]).model.float().fuse().eval()
rows = []
for f in ["00_tapo_close", "12_night_ir", "21_outdoor_black_cat", "28_outdoor_animal", "38_lookalike_cat"]:
    p = E / "data/onnx/fixtures/frames" / f / "det_input.png"
    a = np.asarray(Image.open(p).convert("RGB"), np.float32) / 255.0
    x = torch.from_numpy(a.transpose(2, 0, 1)[None].copy())
    with torch.no_grad():
        y = m(x)
    y = y[0] if isinstance(y, (list, tuple)) else y
    rows.append({"png": str(p), "shape": list(y.shape), "out": [round(float(v), 6) for v in y.flatten().tolist()]})
Path(sys.argv[2]).write_text(json.dumps({"weights": sys.argv[1], "rows": rows}))
print(sys.argv[2], [r["shape"] for r in rows])
