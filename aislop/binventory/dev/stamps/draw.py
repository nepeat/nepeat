"""Draws lines of coded print, as on cans and food packages, to train and test the stamp reader."""
import math
import random
from datetime import date, timedelta
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

CHARS = " 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:/.-,#()&'%$+*"
HEIGHT = 32
WIDEST = 512
MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split()
FONTS = Path(__file__).parent / "fonts"

# One byte is a column of the 5 by 7 font, its lowest bit is the top dot.
DOTS = {
    "!": "00005F0000", "#": "147F147F14", "$": "242A7F2A12", "%": "2313086462", "&": "3649562050", "'": "0008070300",
    "(": "001C224100", ")": "0041221C00", "*": "2A1C7F1C2A", "+": "08083E0808", ",": "0080703000", "-": "0808080808",
    ".": "0000606000", "/": "2010080402", ":": "0000140000",
    "0": "3E5149453E 3E4141413E 3E4141413E", "1": "00427F4000 04027F0000 00027F0000 0042FF4000",
    "2": "7249494946 4261514946 6251494946", "3": "2141494D33 2241494936", "4": "1814127F10 0F08087F08 181412117F",
    "5": "2745454539 2F49494931", "6": "3C4A494931 3E49494932", "7": "4121110907 0171090503",
    "8": "3649494936", "9": "464949291E 2649493E00 264949493E",
    "A": "7C1211127C 7E0909097E", "B": "7F49494936", "C": "3E41414122 3E41414141", "D": "7F4141413E 7F4141221C", "E": "7F49494941",
    "F": "7F09090901", "G": "3E41415173 3E4149497A", "H": "7F0808087F", "I": "00417F4100 00007F0000", "J": "2040413F01 304040403F",
    "K": "7F08142241", "L": "7F40404040", "M": "7F021C027F 7F0204027F", "N": "7F0408107F 7F0204087F", "O": "3E4141413E", "P": "7F09090906",
    "Q": "3E4151215E", "R": "7F09192946", "S": "2649494932 4649494931", "T": "03017F0103 01017F0101", "U": "3F4040403F", "V": "1F2040201F",
    "W": "3F4038403F 7F2018207F", "X": "6314081463", "Y": "0304780403 0708700807", "Z": "6159494D43 6151494543",
}


def dot_glyph(code):
    columns = np.frombuffer(bytes.fromhex(code), np.uint8)
    return (columns[None] >> np.arange(8)[:, None]) & 1


GLYPHS = {char: [dot_glyph(code) for code in codes.split() if len(code) == 10] for char, codes in DOTS.items()}


def random_date(rng):
    return date(2015, 1, 1) + timedelta(days=rng.randrange(365 * 25))


def no_date(rng):
    """Day, month and year of a day that does not exist, however they are put in order: the 71st, a day 0 or the 30th of February."""
    d, m = rng.choice([(rng.randrange(41, 100), rng.randrange(1, 13)), (rng.randrange(41, 100), rng.randrange(1, 13)), (0, rng.randrange(1, 13)), (30, 2), (31, rng.choice([2, 4, 6, 9, 11]))])
    # With two digits for the year, 31.04.27 could be the 27th of April 2031.
    return d, m, rng.randrange(2032, 2100) if d in (30, 31) else rng.randrange(2000, 2100)


def date_text(rng, day=None):
    """A date in one of the forms that packages have. One in four is impossible, so that the network reads what is there."""
    if day is None and rng.random() < .25:
        d, m, y = no_date(rng)
    else:
        day = day or random_date(rng)
        d, m, y = day.day, day.month, day.year
    name, short = MONTHS[m - 1], f"{y % 100:02}"
    s = rng.choice(["", " ", " ", "  "])
    p = rng.choice("/.- ")
    return rng.choice([
        f"{name}{s}{d:02}{s}{y}", f"{name}{s}{d:02}{s}{y}", f"{name}{s}{d:02}{s}{short}", f"{d:02}{s}{name}{s}{y}", f"{d:02}{s}{name}{s}{y}",
        f"{d:02}{s}{name}{s}{short}", f"{name}{s}{y}", f"{m:02}{p}{d:02}{p}{y}", f"{m:02}{p}{d:02}{p}{short}", f"{d:02}{p}{m:02}{p}{y}",
        f"{d:02}{p}{name}{p}{y}", f"{d:02}{p}{name}{p}{short}", f"{name}{p}{d:02}{p}{y}",
        f"{d:02}{p}{m:02}{p}{short}", f"{y}{p}{m:02}{p}{d:02}", f"{y}{m:02}{d:02}", f"{m:02}{p}{y}", f"{d:02}{m:02}{short}",
    ])


def code_text(rng, most=10):
    if rng.random() < .3:
        return "".join(rng.choice("0123456789") for _ in range(rng.randrange(2, most)))
    if rng.random() < .3:
        return f"{rng.randrange(24):02}{rng.choice([':', ':', ''])}{rng.randrange(60):02}"
    parts = []
    for _ in range(rng.randrange(1, 4)):
        # Letters that look like a number are what goes wrong in a lot, so they come more often.
        kind = rng.choice(["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789", "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0OQD0OQD2Z5S6G8B1I7T"])
        parts.append("".join(rng.choice(kind) for _ in range(rng.randrange(1, 6))))
    return rng.choice(["", " ", " "]).join(parts)


def caption(rng):
    return rng.choice([
        "BEST BY", "BEST BY:", "BEST IF USED BY", "BEST IF USED BY:", "BEST BEFORE", "USE BY", "EXP", "EXP.", "EXP:", "BB", "BBE", "SELL BY",
        "BBD", "BBE:", "B/B", "BEST IF USED BEFORE", "DISPLAY UNTIL", "MHD", "VAL:", "VEN:", "VENC", "CAD", "PRD", "MFG.DATE:", "FAB.", "E:", "P:",
        "BEST BEFORE END", "PACKED ON", "MFG", "PROD", "ENJOY BY", "USE OR FREEZE BY",
    ])


def line_text(rng):
    r = rng.random()
    if r < .30:
        text = date_text(rng)
    elif r < .42:
        text = date_text(rng) + rng.choice(["", " ", " ", "  "]) + code_text(rng)
    elif r < .54:
        text = caption(rng) + rng.choice([" ", " ", ""]) + date_text(rng)
    elif r < .60:
        text = caption(rng) + " " + date_text(rng) + rng.choice(["", " "]) + code_text(rng)
    elif r < .68:
        text = rng.choice(["LOT ", "LOT", "LOT# ", "L", "BATCH ", "LOT: ", "BN ", "LOTE: ", "LOTE ", "L:", "L."]) + code_text(rng)
    elif r < .75:
        text = " ".join("".join(rng.choice(CHARS[11:37]) for _ in range(rng.randrange(2, 9))) for _ in range(rng.randrange(1, 4)))
    else:
        text = " ".join(code_text(rng, 8) for _ in range(rng.randrange(1, 4)))
    return " ".join(text.split())[:34]


fonts = {}


def load_font(path, size):
    if (path, size) not in fonts:
        fonts[path, size] = ImageFont.truetype(path, size)
    return fonts[path, size]


def font_files(kind="*.ttf"):
    return sorted(str(p) for p in FONTS.glob(kind))


def dotted(text, rng, np_rng, pitch, is_can=False):
    """The amount of ink per pixel for a line from a dot printer. On cans the letters are narrow, leaning and of separate dots."""
    pitch_x = pitch * (rng.uniform(.48, .9) if is_can else rng.uniform(.55, 1.35))
    rows, columns = 7, []
    big = rng.random() < (.15 if is_can else .3)
    if big:
        rows = rng.choice([9, 12, 16])
        font = load_font(rng.choice(font_files()), 40)
    gap, space = rng.choice([1, 1, 1, 2, 2, 3]), rng.randrange(2, 7)
    double = not big and rng.random() < .12
    picked = {}
    for char in text:
        if char == " ":
            columns.append(np.zeros((rows + 1, space)))
            continue
        if char not in picked:
            if big:
                x0, _, x1, _ = font.getbbox(char)
                sheet = Image.new("L", (max(4, x1 - x0) + 4, 46))
                ImageDraw.Draw(sheet).text((2 - x0, 40), char, font=font, fill=255, anchor="ls")
                wide = max(1, round(sheet.width * rows / 30 * rng.choice([.8, 1])))
                small = cv2.resize(np.array(sheet)[10:], (wide, rows + 1), interpolation=cv2.INTER_AREA)
                picked[char] = (small > 105).astype(float)
            else:
                glyph = rng.choice(GLYPHS[char]).astype(float)
                if char in ":.,1I'()!" and rng.random() < .5:
                    glyph = glyph[:, glyph.any(0)]
                picked[char] = np.repeat(glyph, 2, 1) if double else glyph
        columns += [picked[char], np.zeros((rows + 1, gap))]
    grid = np.hstack(columns[:-1] if columns[-1].shape[1] == gap else columns)
    y, x = np.nonzero(grid)
    if not len(y):
        return np.zeros((8, 8), np.float32)
    strength = np_rng.uniform(rng.uniform(.4, 1), 1, len(y))
    strength[np_rng.random(len(y)) < rng.choice([0, 0, .02, .05, .1])] = 0
    if rng.random() < .15:
        strength[y == rng.randrange(rows)] *= rng.uniform(0, .5)
    slant = rng.choice([0, rng.uniform(0, .5)]) if is_can else rng.choice([0, 0, rng.uniform(-.15, .5)])
    jitter = rng.uniform(0, .16)
    px = (x + slant * (rows - y)) * pitch_x + np_rng.normal(0, jitter * pitch_x, len(x)) + rng.uniform(0, .18) * pitch * np.sin(y * 2.1 + 1)
    wobble = np_rng.normal(0, rng.uniform(0, .13) * pitch, grid.shape[1])
    py = y * pitch + np_rng.normal(0, jitter * pitch, len(y)) + wobble[x]
    margin = int(pitch * 1.5)
    px, py = px - px.min() + margin, py + margin
    ink = np.zeros((int((rows + .5) * pitch) + 2 * margin, int(px.max()) + margin + 1), np.float32)
    np.maximum.at(ink, (np.clip(py.astype(int), 0, ink.shape[0] - 1), np.clip(px.astype(int), 0, ink.shape[1] - 1)), strength)
    radius = pitch * (rng.uniform(.33, .52) if is_can else rng.uniform(.33, .8))
    stretch = rng.uniform(.75, 1.7) if is_can else rng.uniform(.8, 1.7)
    rx, ry = max(1, radius * stretch), max(1, radius)
    k = np.mgrid[-math.ceil(ry):math.ceil(ry) + 1, -math.ceil(rx):math.ceil(rx) + 1]
    kernel = np.clip(1.4 - (k[0] / ry) ** 2 - (k[1] / rx) ** 2, 0, 1).astype(np.float32)
    return np.clip(cv2.filter2D(ink, -1, kernel), 0, 1)


def printed(text, rng, size):
    font = load_font(rng.choice(font_files("dots/*.ttf" if rng.random() < .3 else "*.ttf")), size)
    track = rng.choice([0, 0, rng.uniform(0, .25) * size])
    wide = font.getlength(text) + track * len(text) + size
    sheet = Image.new("L", (int(wide), int(size * 1.5)))
    pen, x = ImageDraw.Draw(sheet), size / 2
    for char in text:
        pen.text((x, size * 1.1), char, font=font, fill=255, anchor="ls", stroke_width=rng.choice([0, 0, 1]) if size > 30 else 0)
        x += font.getlength(char) + track
    ink = np.array(sheet, np.float32) / 255
    rows, cols = np.nonzero(ink.any(1))[0], np.nonzero(ink.any(0))[0]
    if not len(rows):
        return np.zeros((8, 8), np.float32)
    ink = ink[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    if rng.random() < .3:
        speckle = cv2.GaussianBlur(np.random.default_rng(rng.randrange(1 << 30)).random(ink.shape, np.float32), (0, 0), 2)
        ink = ink * np.clip((speckle - .5) * rng.uniform(4, 14) + 1, .3, 1)
    return cv2.resize(ink, None, fx=rng.uniform(.7, 1.25), fy=1)


def smooth(np_rng, h, w, cells):
    return cv2.resize(np_rng.random((max(2, cells), max(2, cells * w // max(h, 1) // 2)), np.float32), (w, h), interpolation=cv2.INTER_CUBIC)


def surface(rng, np_rng, h, w, is_can=False):
    """Metal, foil, coloured film or paper, as light from 0 to 1 in three colours."""
    kind = "metal" if is_can else rng.choice(["metal", "metal", "metal", "film", "film", "paper", "busy"])
    tone = np.array([rng.uniform(.05, .95) for _ in range(3)], np.float32) if kind in ("film", "busy") else rng.uniform(.45 if is_can else .25, .9) * np.array(
        [1, rng.uniform(.93, 1.02), rng.uniform(.85, 1.08)], np.float32)
    light = np.ones((h, w), np.float32)
    if kind == "metal":
        grain = np_rng.normal(0, 1, (h, w)).astype(np.float32)
        length, angle = rng.randrange(7, 41), rng.uniform(0, math.pi)
        line = np.zeros((length, length), np.float32)
        c = length // 2
        cv2.line(line, (int(c - c * math.cos(angle)), int(c - c * math.sin(angle))), (int(c + c * math.cos(angle)), int(c + c * math.sin(angle))), 1, 1)
        grain = cv2.filter2D(grain, -1, line / math.sqrt(line.sum()))
        light += grain * (rng.uniform(.04, .22) if is_can else rng.uniform(.01, .13))
        if is_can and rng.random() < .6:
            # The pressed rings of a can: bright bands that cross the letters.
            r, a = rng.uniform(1.5, 7) * h, rng.uniform(-.7, .7) + rng.choice([0, math.pi])
            x, y = rng.uniform(0, w) - r * math.cos(a), h / 2 - r * math.sin(a)
            for _ in range(rng.choice([1, 2, 2, 3])):
                ring = np.zeros((h, w), np.float32)
                cv2.circle(ring, (int(x), int(y)), int(r), rng.uniform(-.5, 1.6), max(2, int(rng.uniform(.08, .4) * h)))
                light += cv2.GaussianBlur(ring, (0, 0), rng.uniform(1, 6))
                r += rng.uniform(.5, 1.6) * h
        for _ in range(rng.choice([0, 0, 1, 2, 3])):
            ring = np.zeros((h, w), np.float32)
            r = rng.uniform(1, 8) * h
            a = rng.uniform(0, 2 * math.pi)
            x, y = rng.uniform(0, w), rng.uniform(0, h)
            cv2.circle(ring, (int(x + r * math.cos(a)), int(y + r * math.sin(a))), int(r), rng.uniform(-.6, .6), max(1, int(rng.uniform(.03, .35) * h)))
            light += cv2.GaussianBlur(ring, (0, 0), rng.uniform(1, 9))
    if kind == "busy":
        for _ in range(rng.randrange(1, 7)):
            x, y = rng.randrange(w), rng.randrange(h)
            cv2.rectangle(light, (x, y), (x + rng.randrange(h * 2), y + rng.randrange(h)), rng.uniform(.3, 1.8), rng.choice([-1, 1, 3]))
        light = cv2.GaussianBlur(light, (0, 0), rng.uniform(.5, 3))
    light *= 1 + (smooth(np_rng, h, w, rng.choice([2, 2, 3, 5])) - .5) * rng.uniform(.1, 1.4)
    if rng.random() < .3:
        light += np.clip(smooth(np_rng, h, w, rng.choice([2, 3, 6])) - rng.uniform(.6, .95), 0, 1) * rng.uniform(1, 5)
    return np.clip(light, 0, 4)[..., None] * tone


def ink_color(rng, tone, is_can=False):
    choice = rng.random()
    if is_can and choice < .55:
        return np.array([rng.uniform(0, .25), rng.uniform(.1, .38), rng.uniform(.4, .85)], np.float32)
    if is_can and choice < .85:
        return np.array([rng.uniform(.55, .9), rng.uniform(.05, .3), rng.uniform(.1, .38)], np.float32)
    if is_can:
        return np.array([rng.uniform(0, .12), rng.uniform(0, .12), rng.uniform(0, .25)], np.float32)
    if choice < .35:
        return np.array([rng.uniform(0, .2), rng.uniform(.05, .3), rng.uniform(.25, .75)], np.float32)
    if choice < .5:
        return np.array([rng.uniform(.45, .85), rng.uniform(0, .2), rng.uniform(0, .25)], np.float32)
    if choice < .85 or tone > .7:
        return np.full(3, rng.uniform(0, .2), np.float32)
    return np.full(3, rng.uniform(.8, 1), np.float32)


def draw_line(text, rng, height=HEIGHT):
    """A cut-out of one line as the reader gets it: RGB bytes, "height" high and at most WIDEST wide."""
    np_rng = np.random.default_rng(rng.randrange(1 << 60))
    pitch = rng.uniform(4.5, 7)
    is_can = rng.random() < .5
    is_dotted = is_can or rng.random() < .55

    def write(words):
        if is_dotted:
            return dotted(words, rng, np_rng, pitch, is_can)
        return printed(words, rng, 42)

    ink = write(text)
    tall = ink.shape[0]
    above, below = int(tall * rng.uniform(-.04, .4)), int(tall * rng.uniform(-.04, .4))
    left, right = int(tall * rng.uniform(-.02, .8)), int(tall * rng.choice([rng.uniform(-.02, .8), rng.uniform(1, 4)]))
    h, w = tall + above + below + 40, ink.shape[1] + left + right + 40
    sheet = np.zeros((h, w), np.float32)
    y0, x0 = 20 + above, 20 + left

    def stamp(piece, y, x):
        top, near = max(0, -y), max(0, -x)
        bottom, far = min(piece.shape[0], h - y), min(piece.shape[1], w - x)
        if bottom > top and far > near:
            place = sheet[y + top:y + bottom, x + near:x + far]
            np.maximum(place, piece[top:bottom, near:far], out=place)

    if rng.random() < .45:
        for side in rng.sample([-1, 1], rng.choice([1, 1, 2])):
            other = write(line_text(rng)[:18])
            space = int(tall * (rng.uniform(-.02, .25) if is_can else rng.uniform(.1, .5)))
            stamp(other, y0 + tall + space if side > 0 else y0 - space - other.shape[0], x0 + rng.randrange(-tall * 2, max(1, w - tall)))
    stamp(ink, y0, x0)
    if rng.random() < (.5 if is_can else .2):
        # Many stamps have large letters and a round mark beside the lines. They are no text of this line.
        mark, large = np.zeros_like(ink[:, :tall]), write("".join(rng.choice(CHARS[1:37]) for _ in range(rng.randrange(1, 4))))
        cv2.ellipse(mark, (tall // 2, tall // 2), (int(tall * rng.uniform(.12, .22)), int(tall * rng.uniform(.18, .32))), 0, 0, 360, 1, -1)
        if is_dotted:
            mark[::max(2, int(pitch))] *= .3
        large = cv2.resize(large, None, fx=rng.uniform(1.5, 2.2), fy=rng.uniform(1.9, 2.3))
        up, space = int(large.shape[0] * rng.choice([0, .5, rng.random()])), int(tall * rng.uniform(.3, .9))
        if rng.random() < .75:
            stamp(mark, y0 + rng.randrange(-tall // 2, tall), x0 + ink.shape[1])
            stamp(large, y0 - up, x0 + ink.shape[1] + tall + space // 3)
        else:
            stamp(large, y0 - up, x0 - large.shape[1] - space)
    fade = rng.uniform(.7, 1) if is_can else rng.uniform(.5, 1)
    sheet *= fade
    if rng.random() < .2:
        sheet *= np.clip(smooth(np_rng, h, w, 3) * rng.uniform(1.2, 3), .15, 1)

    bend = rng.choice([0, 0, rng.uniform(-.12, .12)]) * tall
    turn = math.radians(rng.gauss(0, 2.4)) * w
    corners = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    lean = rng.gauss(0, .05) * h
    moved = corners + np.float32([[lean, -turn / 2], [lean, turn / 2], [-lean, turn / 2], [-lean, -turn / 2]]) * .5
    moved += np_rng.normal(0, tall * .025, (4, 2)).astype(np.float32)
    if bend:
        grid_x, grid_y = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
        sheet = cv2.remap(sheet, grid_x, grid_y + bend * (1 - (2 * grid_x / w - 1) ** 2), cv2.INTER_LINEAR)
    sheet = cv2.warpPerspective(sheet, cv2.getPerspectiveTransform(corners, moved), (w, h))

    back = surface(rng, np_rng, h, w, is_can)
    tone = float(back.mean())
    color = ink_color(rng, tone, is_can)
    if not is_can and float(np.abs(color - back.mean((0, 1))).max()) < .3:
        color = np.full(3, 0. if tone > .4 else 1., np.float32)
    im = back * (1 - sheet[..., None]) + color * sheet[..., None] * rng.uniform(.85, 1.1)
    im = np.clip(im, 0, 1)[20:-20, 20:-20]
    if im.shape[0] < 8 or im.shape[1] < 8:
        return np.zeros((height, height, 3), np.uint8)

    level = rng.uniform(.4, 1) if is_can else rng.uniform(.15, 1) if rng.random() < .45 else 1
    im = im ** rng.uniform(.65, 1.4) * level
    blur = rng.choice([0, 0, rng.uniform(0, 1.5), rng.uniform(0, 2.6)]) if is_can else rng.choice([0, rng.uniform(0, 1.8), rng.uniform(0, 3.4)])
    if blur > .3:
        im = cv2.GaussianBlur(im, (0, 0), blur)
    if rng.random() < .15:
        length = rng.randrange(3, 12)
        kernel = np.zeros((length, length), np.float32)
        kernel[length // 2] = 1 / length
        im = cv2.filter2D(im, -1, kernel if rng.random() < .5 else kernel.T)
    first = max(12, int(height * (rng.uniform(.8, 3) if is_can else rng.uniform(.55, 2))))
    scale = first / im.shape[0]
    im = cv2.resize(im, (max(8, int(im.shape[1] * scale)), first), interpolation=cv2.INTER_AREA)
    im = im + np_rng.normal(0, rng.uniform(.002, .05) * (.4 + .6 * level), im.shape) + np_rng.normal(0, .02 * rng.random(), im.shape[:2])[..., None]
    im = (np.clip(im, 0, 1) * 255).astype(np.uint8)
    if rng.random() < .7:
        im = cv2.imdecode(cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, rng.randrange(45, 95)])[1], cv2.IMREAD_COLOR)
    wide = min(WIDEST * height // HEIGHT, max(16, round(im.shape[1] * height / im.shape[0] * rng.uniform(.85, 1.15))))
    im = cv2.resize(im, (wide, height), interpolation=rng.choice([cv2.INTER_LINEAR, cv2.INTER_AREA]))
    if rng.random() < (.05 if is_can else .25):
        im = np.repeat(im.mean(2, keepdims=True), 3, 2).astype(np.uint8)
    return im


if __name__ == "__main__":
    import sys
    rng = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 1)
    rows = []
    for _ in range(28):
        row = np.zeros((HEIGHT + 4, 1200, 3), np.uint8)
        x = 0
        while x < 1100:
            im = draw_line(line_text(rng), rng)[:, :1200 - x]
            row[2:2 + HEIGHT, x:x + im.shape[1]] = im
            x += im.shape[1] + 6
        rows.append(row)
    Image.fromarray(np.vstack(rows)).save(sys.argv[1])
