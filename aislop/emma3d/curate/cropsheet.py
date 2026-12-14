import sys,json; sys.path.insert(0,'/home/erin/nepeat/aislop/emma3d/curate'); from sheet import sheet
from PIL import Image
D='/home/erin/nepeat/aislop/emmanet/data'
rows=json.load(open(sys.argv[2])); items=[]
for r in rows:
    im=Image.open(D+'/'+r['path']).convert('RGB'); x0,y0,x1,y1=r['boxes'][0]['xyxy']; w,h=x1-x0,y1-y0; s=max(w,h)*1.25
    cx,cy=(x0+x1)/2,(y0+y1)/2
    items.append((im.crop((int(cx-s),int(cy-s),int(cx+s),int(cy+s))), r['meta']['camera'][:5]+' %dx%d'%(w,h)))
for r in rows[::8]: items.append((Image.open(D+'/'+r['path']), 'full '+r['meta']['camera']))
sheet(items, sys.argv[1], 8, 240)