"""Draw a set of phone photos with known page boundaries and text (numpy, pillow, opencv-python)."""

import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


def receipt():
    paper = Image.new("RGB", (780, 2040), "white")
    draw = ImageDraw.Draw(paper)
    lines = []

    def line(y, text, size=32, *, bold=False, color="#303039"):
        style = "-Bold" if bold else ""
        font = ImageFont.truetype(f"DejaVuSansMono{style}.ttf", size)
        draw.text((390, y), text, font=font, anchor="mm", fill=color)
        lines.append(text)

    line(116, "MOSS & FINCH", 78, bold=True, color="#006756")
    line(210, "GARDEN SUPPLY", 46, bold=True)
    line(308, "7 Wren Lane, Riverbend")
    line(368, "December 18, 2026  11:45 AM")
    draw.rectangle((43, 438, 737, 535), "#191b23")
    line(483, "CUSTOMER RECEIPT", 45, bold=True, color="white")
    for i, (item, price) in enumerate([
        ("Potting soil", "12.50"), ("Brass labels", "6.00"),
        ("Wildflower seeds", "3.25"), ("Garden gloves", "9.75"),
        ("Twine", "4.50"), ("Clay pot", "8.00"), ("Member discount", "-4.00"),
    ]):
        line(630 + 78*i, f"{item:22s}{price:>8s}", 35)
    draw.line((60, 1170, 720, 1170), "#444444", 3)
    line(1245, "Subtotal                 40.00", 35)
    line(1320, "Sales tax                 3.20", 35)
    line(1450, "TOTAL          $43.20", 49, bold=True)
    line(1580, "CARD PAYMENT     APPROVED", 36)
    line(1650, "Order 0248   Register 03")
    line(1830, "Thank you for shopping", 34)
    line(1890, "with us!", 34)
    return np.asarray(paper), "\n".join(lines)


def photo(out, page, table, corners, bend, light):
    rng = np.random.default_rng(12)
    w, h = 1500, 2000
    src_h, src_w = page.shape[:2]
    frame = np.full((h, w, 3), table, np.uint8)
    if table == 97:
        for i in range(55):
            x, y = rng.integers([0, 0], [w, h])
            color = tuple(map(int, rng.integers(30, 210, 3)))
            cv2.rectangle(frame, (x, y), (x+230, y+130), color, -1)
            cv2.circle(frame, (x+80, y+70), 41, (125, 130, 131), 14)
        frame = cv2.GaussianBlur(frame, (0, 0), 8)
        for i in [44, 75, 150, 1280, 1350]:
            cv2.line(frame, (i, 0), (i+83, h), (175, 183, 190), 10)
        for i in [140, 200, 1760, 1800]:
            cv2.line(frame, (0, i), (w, i+94), (181, 187, 194), 12)
        frame = cv2.GaussianBlur(frame, (0, 0), 3)
    y, x = np.indices((h, w), dtype=np.float32)
    src = np.float32([[0, 0], [src_w, 0], [src_w, src_h], [0, src_h]])
    warp = cv2.getPerspectiveTransform(np.float32(corners), src)
    u, v = cv2.perspectiveTransform(np.dstack((x, y)), warp).transpose(2, 0, 1)
    u += bend*src_w*np.sin(2*np.pi*v/src_h)
    v += bend*src_h*.43*np.sin(np.pi*u/src_w)
    mask = (u >= 0) & (u < src_w-1) & (v >= 0) & (v < src_h-1)
    shadow = cv2.GaussianBlur(np.roll(mask.astype("float32"), (11, 7), (0, 1)), (0, 0), 7)
    frame = frame.astype("float32") * (1 - .28*shadow[:, :, None])
    warped = cv2.remap(page, u, v, cv2.INTER_LINEAR)
    frame[mask] = warped[mask]
    crease = np.abs(v/src_h - .64 + u/src_w*.09)
    frame[mask] *= (1 - .21*np.exp(-crease[mask]/.009))[:, None]
    shade = .96 - light*(.55*x/w + .42*np.exp(-((y-1240+x*.31)/372)**2))
    frame *= shade[:, :, None]
    frame += rng.normal(0, 2, (h, w, 1))
    cv2.imwrite(str(out)+".jpg", np.clip(frame, 0, 255).astype("uint8")[:, :, ::-1],
                [cv2.IMWRITE_JPEG_QUALITY, 91])
    cv2.imwrite(str(out)+".png", mask.astype("uint8")*255)


if __name__ == "__main__":
    dest = Path(sys.argv[1])
    dest.mkdir(exist_ok=True)
    page, text = receipt()
    for name, table, corners, bend, shade in [
        ("box", 97, [[459, 104], [1156, 157], [1041, 1864], [404, 1780]], .016, .42),
        ("dark", 32, [[640, 153], [1230, 311], [898, 1882], [201, 1700]], 0, .54),
        ("white", 235, [[404, 215], [1042, 99], [1173, 1807], [466, 1908]], .008, .22),
        ("long", 63, [[570, 95], [914, 127], [959, 1851], [558, 1905]], .023, .33),
        ("clipped", 52, [[500, -80], [1230, -20], [1051, 1904], [370, 1772]], 0, .33),
    ]:
        photo(dest/name, page, table, corners, bend, shade)
        (dest/f"{name}.txt").write_text(text)
