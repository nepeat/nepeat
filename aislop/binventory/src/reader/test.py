import io
import json
import math
import subprocess

from PIL import Image, ImageDraw, ImageFont

BLUE, RED = "#182445", "#8c1620"


def can(*stamps, dim=False):
    """The bottom of a can. Each stamp is its lines, their color and how far it is turned."""
    width = 1200
    metal = Image.new("RGB", (width, width))
    draw = ImageDraw.Draw(metal)
    for x in range(width):
        light = int(171 + 28 * math.sin(x / 91) + 7 * math.sin(x * 1.8))
        draw.line((x, 0, x, width), (light, light, light))
    for edge in [9, 15, 42, 45, 80]:
        draw.ellipse((edge, edge, width - edge, width - edge), outline="#757c81", width=4)
    font = ImageFont.truetype("/usr/share/fonts/dejavu/DejaVuSansMono-Bold.ttf", 78)
    for lines, color, angle in stamps:
        mask, dots = Image.new("L", metal.size), Image.new("L", metal.size)
        pen, printer = ImageDraw.Draw(mask), ImageDraw.Draw(dots)
        for row, line in enumerate(lines):
            pen.text((600 - 24 * len(lines[0]), 520 + 92 * row), line, font=font, fill=255, anchor="lm")
        for y in range(440, 760, 6):
            for x in range(40, width - 40, 6):
                if mask.getpixel((x, y)) >= 110:
                    printer.ellipse((x - 2, y - 2, x + 2, y + 2), fill=255)
        metal.paste(color, mask=dots.rotate(angle, resample=Image.Resampling.BICUBIC))
    return metal.point(lambda v: v * .42) if dim else metal


def captioned(date, lot, angle=0, dim=False):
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
                draw.ellipse((x-1, y-1, x+2, y+2), fill=BLUE)
    if dim:
        metal = metal.point(lambda v: v * .42)
    return metal.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor="#292625")


def label(*lines):
    """Black print on a white sticker."""
    image = Image.new("RGB", (900, 500), "#8a8f86")
    pen, font = ImageDraw.Draw(image), ImageFont.truetype("/usr/share/fonts/dejavu/DejaVuSans.ttf", 44)
    pen.rectangle((40, 120, 860, 380), fill="#f4f4f1")
    for row, line in enumerate(lines):
        pen.text((90, 210 + 60 * row), line, font=font, fill="#1c1c20", anchor="lm")
    return image


def read(image):
    data = io.BytesIO()
    image.save(data, format="JPEG", quality=85)
    codes, *lines = subprocess.check_output(["package-reader"], input=data.getvalue(), timeout=8).splitlines()
    return json.loads(codes), list(map(json.loads, lines))


def dates(image):
    return [line for line in read(image)[1] if "date" in line]


def said(line):
    return line["date"].replace(" ", "")


def carton(height=250):
    image = Image.new("L", (700, height + 80), "white")
    pen = ImageDraw.Draw(image)
    stripes = "101" + "0010011" + "0001101" * 5 + "01010" + "1110010" * 5 + "1011100" + "101"
    for i, bit in enumerate(stripes):
        if bit == "1":
            pen.rectangle((65 + 6 * i, 40, 70 + 6 * i, 40 + height), fill="black")
    return image


if __name__ == "__main__":
    for angle, dim in [(0, False), (157, True)]:
        lines = read(captioned("JUN 17 2029", "Q124", angle, dim))[1]
        print([{**line, "crop": ""} for line in lines])
        assert any(said(line) == "JUN172029" for line in lines if "date" in line)
        assert [line["text"].replace(" ", "") for line in lines if "text" in line] == ["LOTQ124"]
        found = dates(can((["JUN 17 2029", "B731 KF"], BLUE, angle), dim=dim))
        print(found and {**found[0], "crop": ""})
        assert said(found[0]) == "JUN172029" and found[0]["clear"]
        assert found[0]["below"].strip() == "B731 KF"
    both = dates(can((["MAR 08 2028"], BLUE, 100), (["OCT 21 2029"], RED, 8)))
    print([said(line) for line in both])
    assert {"OCT212029", "MAR082028"} == set(map(said, both))
    month = dates(can((["BEST BY", "JAN 2029"], BLUE, 0)))
    assert said(month[0]) == "JAN2029" and not month[0]["clear"]
    assert read(carton())[0][0]["text"].lstrip("0") == "200000000004"
    # Days that do not exist, and an hour that looks like a year, are no dates.
    for trap in ["2029-02-30", "JUN 31 2029", "02.02. 28:17 M0"]:
        traps = dates(captioned(trap, "Q124"))
        print(trap, [(said(line), line["clear"]) for line in traps])
        assert not any(line["clear"] for line in traps)
    # Together with the minutes before it, this could be a day in 2029.
    timed = dates(captioned("08:20 29.06.23", "Q124"))
    print([(said(line), line["clear"]) for line in timed])
    assert not any(line["clear"] for line in timed if said(line) != "29.06.23")
    # A caption in letters that it cannot read, and a second date below, say which date it is or make it doubt.
    for lines in [["\u0418\u0437\u0433\u043e\u0442\u043e\u0432\u043b\u0435\u043d\u043e: 17.06.2029"], ["17.06.2027", "17.06.2029"]]:
        found = dates(label(*lines))
        print(lines, [(said(line), line["clear"], line["made"]) for line in found])
        assert found and not any(line["clear"] for line in found)
    aslant = carton(46).transform((700, 260), Image.Transform.AFFINE, (1, 0, 0, -.14, 1, 0), fillcolor="white")
    assert read(aslant)[0][0]["text"].lstrip("0") == "200000000004"
    assert not read(Image.new("RGB", (400, 300), "#777"))[1]
    assert subprocess.run(["package-reader"], input=b"not a photo", timeout=8).returncode != 0
