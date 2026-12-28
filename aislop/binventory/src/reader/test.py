import io
import json
import math
import subprocess

from PIL import Image, ImageDraw, ImageFont


def can(date, lot, angle=0, dim=False):
    width = 920
    metal = Image.new("RGB", (width, width))
    draw = ImageDraw.Draw(metal)
    for x in range(width):
        light = int(191 + 28 * math.sin(x / 91) + 7 * math.sin(x * 1.8))
        draw.line((x, 0, x, width), (light, light, light))
    for edge in [9, 15, 42, 45, 80]:
        draw.ellipse((edge, edge, width - edge, width - edge), outline="#757c81", width=4)
    font = ImageFont.truetype("/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf", 51)
    mask = Image.new("L", metal.size)
    pen = ImageDraw.Draw(mask)
    for y, line in [(400, "BEST BY " + date), (499, "LOT " + lot)]:
        pen.text((460, y), line, font=font, fill=255, anchor="mm")
    for y in range(340, 560, 4):
        for x in range(48, width - 48, 4):
            if mask.getpixel((x, y)) >= 90:
                draw.ellipse((x-1, y-1, x+2, y+2), fill="#182445")
    if dim:
        metal = metal.point(lambda v: v * .42)
    return metal.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor="#292625")


def read(image):
    data = io.BytesIO()
    image.save(data, format="JPEG", quality=85)
    codes, *lines = subprocess.check_output(["package-reader"], input=data.getvalue(), timeout=8).splitlines()
    return {"codes": json.loads(codes), "lines": list(map(json.loads, lines))}


def carton():
    image = Image.new("L", (700, 330), "white")
    pen = ImageDraw.Draw(image)
    stripes = "101" + "0010011" + "0001101" * 5 + "01010" + "1110010" * 5 + "1011100" + "101"
    for i, bit in enumerate(stripes):
        if bit == "1":
            pen.rectangle((65 + 6*i, 40, 70 + 6*i, 290), fill="black")
    return image


if __name__ == "__main__":
    for angle, dim in [(0, False), (157, True)]:
        result = read(can("JUN 17 2029", "Q124", angle, dim))
        lines = [line["text"].upper().replace(" ", "") for line in result["lines"]]
        print(lines)
        assert any("JUN172029" in line for line in lines)
        assert any("LOTQ124" in line for line in lines)
    assert read(carton())["codes"][0]["text"].lstrip("0") == "200000000004"
    assert not read(Image.new("RGB", (400, 300), "#777"))["lines"]
    assert subprocess.run(["package-reader"], input=b"not a photo", timeout=8).returncode != 0
