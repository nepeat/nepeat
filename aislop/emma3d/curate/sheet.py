"""contact sheets: python sheet.py out.jpg cols thumb label1=path1 ... (or a .json list of [path,label])"""
import sys, json
from PIL import Image, ImageDraw, ImageFont, ImageOps

def sheet(items, out, cols=8, thumb=256, title=None, bg=(40,40,40)):
    rows = (len(items)+cols-1)//cols
    th = 28 if title else 0
    S = Image.new('RGB', (cols*thumb, rows*(thumb+16)+th), (20,20,20))
    d = ImageDraw.Draw(S)
    try: f = ImageFont.load_default(size=13)
    except Exception: f = ImageFont.load_default()
    if title: d.text((6,6), title, fill=(255,255,0), font=ImageFont.load_default(size=18) if hasattr(ImageFont,'load_default') else f)
    for i,(p,lab) in enumerate(items):
        im = p if isinstance(p, Image.Image) else Image.open(p)
        im = ImageOps.exif_transpose(im)
        if im.mode in ('RGBA','LA'):
            b = Image.new('RGB', im.size, bg); b.paste(im, mask=im.getchannel('A')); im = b
        im = im.convert('RGB'); im.thumbnail((thumb,thumb))
        x,y = (i%cols)*thumb, (i//cols)*(thumb+16)+th
        S.paste(im, (x+(thumb-im.width)//2, y+(thumb-im.height)//2))
        d.text((x+2, y+thumb), str(lab)[:40], fill=(230,230,230), font=f)
    S.save(out, quality=85)
    return out

if __name__ == '__main__':
    out, cols, thumb = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    if sys.argv[4].endswith('.json'): items = json.load(open(sys.argv[4]))
    else: items = [a.split('=',1)[::-1] for a in sys.argv[4:]]
    sheet(items, out, cols, thumb)
