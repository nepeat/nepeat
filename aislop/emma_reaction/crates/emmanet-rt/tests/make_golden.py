import json, sys, numpy as np, cv2
from PIL import Image
out = sys.argv[1]
rng = np.random.default_rng(7)
cases = []
for i, (w, h, ow, oh) in enumerate([(37, 23, 224, 224), (300, 211, 224, 224), (913, 640, 224, 224), (224, 224, 224, 224), (1001, 77, 224, 224), (50, 400, 224, 224)]):
    a = rng.integers(0, 256, (h, w, 3), dtype=np.uint8)
    # smooth-ish content too
    a = cv2.GaussianBlur(a, (5, 5), 0) if i % 2 else a
    Image.fromarray(a).save(f"{out}/pil_in_{i}.png")
    Image.fromarray(a).resize((ow, oh), Image.BICUBIC).save(f"{out}/pil_out_{i}.png")
    cases.append(["pil", i, ow, oh])
for i, (w, h, ow, oh) in enumerate([(1920, 1080, 640, 360), (1920, 1080, 1024, 576), (2304, 1296, 640, 360), (640, 480, 1024, 768), (333, 517, 413, 640)]):
    a = cv2.GaussianBlur(rng.integers(0, 256, (h, w, 3), dtype=np.uint8), (7, 7), 0)
    cv2.imwrite(f"{out}/cv_in_{i}.png", a)
    cv2.imwrite(f"{out}/cv_out_{i}.png", cv2.resize(a, (ow, oh), interpolation=cv2.INTER_LINEAR))
    cases.append(["cv", i, ow, oh])
texts = []
for t in ["emma 97% (0.95) #2", "cat 12% (0.41)", "animal (0.88) #13", "emma 100% (1.00) #104"]:
    for fs, th in [(1.2, 2), (0.5, 1), (0.8, 1), (1.44, 3)]:
        (tw, tht), b = cv2.getTextSize(t, cv2.FONT_HERSHEY_SIMPLEX, fs, th)
        texts.append([t, fs, th, tw, tht, b])
json.dump({"cases": cases, "texts": texts}, open(f"{out}/golden.json", "w"))
print("ok", cv2.__version__)
