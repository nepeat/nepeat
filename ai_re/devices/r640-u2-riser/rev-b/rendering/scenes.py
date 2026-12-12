"""Illustrative component solids, optical materials and camera positions. Units are mm."""
import math, struct, sys
from pathlib import Path
W=Path(sys.argv[1]).resolve()
def v(x,y,z):return f'<{x:.5f},{z:.5f},{y:.5f}>'
def vv(p):return v(*p)
def obj(a,m):return f'object {{ {a} texture {{ {m} }} }}'
def box(a,b,m=None):
    return 'box { '+vv(a)+','+vv(b)+(f' texture {{ {m} }}' if m else '')+' }'
def cyl(a,b,r,m=None):return 'cylinder { '+vv(a)+','+vv(b)+f',{r}'+(f' texture {{ {m} }}' if m else '')+' }'
def diff(a,*cuts):return 'difference {\n'+a+'\n'+'\n'.join(cuts)+'\n}'
def group(l,op=''):return 'union {\n'+'\n'.join(l)+'\n'+op+'\n}'
def move(x,y,z):return 'translate '+v(x,y,z)
def mount(span):return f'scale <-1,1,1> translate <{span},0,0>'
def mesh(name):
    data=(W/(name+'.stl')).read_bytes()
    pts={};faces=[]
    for rec in struct.iter_unpack('<12fH',data[84:]):
        face=[]
        for i in (3,6,9):
            p=tuple(rec[i:i+3])
            if p not in pts:pts[p]=len(pts)
            face.append(pts[p])
        faces.append('<%d,%d,%d>'%tuple(face))
    return f'#declare M_{name} = mesh2 {{ vertex_vectors {{ {len(pts)},'+','.join(map(vv,pts))+'} face_indices {'+str(len(faces))+','+','.join(faces)+'} }\n'
def skin(name):
    if name=='host': x0,x1,y0,y1,z=3.2,64.05,1.89,100,2.221
    else:x0,x1,y0,y1,z=0,140,0,110,1.601
    verts=[v(x0,y0,z),v(x1,y0,z),v(x1,y1,z),v(x0,y1,z)]
    return 'mesh2 { vertex_vectors {4,'+','.join(verts)+'} uv_vectors {4,<0,1>,<1,1>,<1,0>,<0,0>} face_indices {2,<0,1,2>,<0,2,3>} uv_indices {2,<0,1,2>,<0,2,3>} uv_mapping texture {pigment {image_map {png "'+name+'-tex.png" interpolate 2 once}} finish {diffuse .9 ambient .18}} }'
def cage(cx,mouth,top):
    topplate=diff(box((-6.725,0,3.60),(6.725,9.22,3.92),'Nickel'),
                  *[box((x-.56,2.4,3.50),(x+.56,4.0,4.01)) for x in (-4.2,4.2)])
    a=[topplate,box((-6.725,0,.38),(6.725,9.22,.76),'Nickel'),
       box((-6.725,0,.48),(-6.425,9.22,3.80),'Nickel'),box((6.425,0,.48),(6.725,9.22,3.80),'Nickel'),
       box((-6.40,6.45,.64),(6.40,8.90,3.60),'Ink'),box((-5.55,2.3,1.94),(5.55,7.0,2.44),'Black')]
    for j in range(21):
        x=-5.0+j*.50
        a.append(box((x-.105,2.32,2.43),(x+.105,5.4,2.47),'Gold'))
    for x in (-6.91,6.91):
        for y in (3.77,8.49):a.append(box((x-.55,y-.61,.02),(x+.55,y+.61,.3),'Tin'))
    return group(a,move(cx,mouth,top))
def u2():
    a=[];h=2.22
    a.append(diff(box((4.82,90.3,h+.35),(55.43,100.35,h+5.05),'Black'),
                  box((8,95,h+1.05),(52.2,101,h+4.45))))
    a.append(box((10.0,95.6,h+2.20),(51,100.12,h+3.0),'Black'))
    for c in range(34):
        x=10.9+c*1.14
        if c in (6,7):continue
        a.append(box((x,97.0,h+2.99),(x+.55,100.02,h+3.06),'Gold'))
    for x in (6.0,53.25):
        a.append(box((x-1.1,92.4,h+.2),(x+1.1,97.1,h+.7),'LightMetal'))
    for j in range(37):
        x=12.8+j*.95;a.append(box((x,90.0,h+.25),(x+.33,91.0,h+1.2),'Tin'))
    return group(a)
def slot():
    a=[];y=48;z=1.60
    o=box((20,y-4.4,z),(109,y+4.4,z+11),'Black')
    a.append(diff(o,box((21.5,y-.9,z+3),(33.55,y+.9,z+12)),box((35.25,y-.9,z+3),(107,y+.9,z+12))))
    for j in range(82):
        x=22+j+(2 if j>=11 else 0)
        for r in (-1,1):
            a.append(box((x-.19,y+r*.73-.09,z+7.1),(x+.19,y+r*.73+.09,z+10.45),'Gold'))
    return group(a)
def disk():
    a=[]; z=1.60;c=97.62
    a.append(diff(box((c-12.65,-2.55,z),(c+12.65,9.65,z+10.5),'Ivory'),
                  box((c-10.95,-3,z+1.2),(c+10.95,6.8,z+9.1))))
    for j in range(4):
        x=90+j*5.08
        a.append(cyl((x,-1.0,z+5.05),(x,6.8,z+5.05),.76,'Tin'))
    return group(a)
def package(x,y,z,n):
    o=[box((x-1.5,y-.83,z+.08),(x+1.5,y+.83,z+1.25),'Black')]
    for i in range(n):
        xx=x-.96+(i%3)*.96; yy=y+(.99 if i<3 else -.99)
        o.append(box((xx-.14,yy-.48,z+.02),(xx+.14,yy+.48,z+.37),'Tin'))
    return group(o)
def dock_board():
    z=1.60;a=[obj('M_dock','PCBEdge'),skin('dock'),cage(32,-1.51,z),slot(),disk()]
    for x,y in [(53,66),(46,64),(76,66),(74,72),(45,53),(59,71),(68,75),(62,66),(70,69),(52,57),(114,51),(123,56),(24,56),(32,56)]:
        large=x in (114,123,24,32);L=3.2 if large else 2.;w=2.5 if large else 1.25
        a.append(box((x-L/2,y-w/2,z+.04),(x+L/2,y+w/2,z+(.99 if large else .54)),'Tin'))
        a.append(box((x-L*.32,y-w/2-.01,z+.08),(x+L*.32,y+w/2+.01,z+(1.01 if large else .56)),'Ceramic' if large or (x,y) in [(59,71),(68,75),(62,66),(70,69),(52,57)] else 'Black'))
    a += [package(60,68,z,6),package(70,72,z,6),package(50,62,z,5)]
    a.append(box((112.7,52.2,z+.9),(123.25,59.65,z+12),'Black'))
    for x in (115,117.54,120.08):a.append(cyl((x,55,z),(x,55,z+2),.32,'Tin'))
    for x in (113,115.54):
        a.extend([box((x-1.27,83.73,z),(x+1.27,86.27,z+2.3),'Black'),box((x-.32,84.68,z+2),(x+.32,85.32,z+7.5),'Gold')])
    return group(a)
def host_board():return group([obj('M_host','PCBEdge'),skin('host'),cage(35,.38,2.22),u2()])
def plug(jacket=True):
    a=[obj('M_snout','Nickel'),obj('M_shell','Black'),obj('M_boot','Rubber'),obj('M_tab','LightMetal')]
    for j in range(21):
        x=-5.+.5*j
        a.append(box((x-.095,2.9,-.92),(x+.095,5.68,-.79),'Gold'))
    for y in (-12.,-13.9,-15.8):
        a.append(box((-3.1,y,5.62),(3.1,y+.55,5.9),'Nickel'))
    if jacket:a.append(obj('M_wire','Rubber'))
    return group(a)
def demo_card():
    # Illustrative add-in card inside the 245 mm allowance. Datum follows dock slot.
    a=[box((3,49.0,18.8),(239,50.6,124),'CardGreen'),
       box((24,49.12,15),(109,50.48,22),'CardGreen'),
       box((1,45.8,14),(3.3,68.0,132),'Nickel'),
       box((1,45.8,129.8),(9,68,132),'Nickel')]
    for x in range(25,108,2):a.append(box((x,49.06,15.25),(x+1.3,49.13,19.6),'Gold'))
    a.append(box((37,43.8,33),(195,48.9,105),'Steel'))
    for x in range(39,194,4):a.append(box((x,33,34),(x+1.05,44.1,104),'Nickel'))
    for x in (27,214):
        for z in (27,115):a.append(cyl((x,48.7,z),(x,50.8,z),1.55,'Tin'))
    return group(a)
def dock_case():
    a=[obj('M_casecut','Frame'),group([dock_board()],move(4,1.89,7)),demo_card(),
       group([obj('M_saddle','Steel')],move(226,42,2)),group([obj('M_plate','Nickel')],move(148,232,4))]
    # Power hardware is rendered as footprint/volume reserves from the enclosure model.
    a+= [box((12,122,5),(134,222,75),'ReserveGray'),box((145,127,8),(271,229,48),'ReserveBlue')]
    for y in (123.5,220.5):
        for x in (13.5,132.5):a.append(cyl((x,y,74.9),(x,y,75.3),.85,'Steel'))
    return group(a)
def mounted_board(what,span):return group([what],mount(span))
def meshlib():
    return ''.join(mesh(name) for name in ['host','dock','carrier','casecut','saddle','plate','snout','shell','boot','tab','wire'])
def mat(name,rgb,metal=0):
    return f'#declare {name}=texture{{pigment{{color srgb <{rgb}>}} finish{{ambient .105 diffuse .79 specular {0.38 if metal else .16} roughness {0.045 if metal else .075} metallic {metal}}}}};\n'
from textwrap import dedent
materials=''.join(mat(*row) for row in [
('Frame','.48,.58,.62',.45),('Nickel','.66,.72,.73',.5),('Steel','.28,.34,.37',.5),('LightMetal','.79,.81,.79',.45),('Tin','.72,.75,.72',.5),('Gold','.87,.65,.28',.45),('Black','.105,.13,.14',0),('Ink','.04,.06,.07',0),('Rubber','.19,.21,.22',0),('Ivory','.86,.83,.73',0),('PCBEdge','.105,.25,.215',0),('CardGreen','.12,.31,.25',0),('Ceramic','.57,.38,.23',0),('ReserveGray','.57,.63,.63',0),('ReserveBlue','.35,.52,.60',0)])
def scene(name,models,focus,offset,width,ground):
    # Offsets and focus are specified as service X, rearward Y and elevation.
    pos=[x+y for x,y in zip(focus,offset)]
    scene=dedent(f'''\
    #version 3.7;
    global_settings{{assumed_gamma 1.0 max_trace_level 6}}
    #include "meshes.inc"
    #include "mats.inc"
    background{{color srgb <.946,.953,.95>}}
    camera{{orthographic location {vv(pos)} right x*{width} up y*{width*0.645}
      look_at {vv(focus)} }}
    light_source{{{vv([focus[0]-170,focus[1]-135,focus[2]+280])} color rgb <.98,.96,.93> area_light <65,0,0>,<0,0,65>,5,5 adaptive 1 jitter}}
    light_source{{{vv([focus[0]+170,focus[1]-70,focus[2]+130])} color rgb <.47,.52,.56> shadowless}}
    light_source{{{vv([focus[0]+50,focus[1]+160,focus[2]+145])} color rgb <.40,.42,.40> shadowless}}
    plane{{y,{ground} pigment{{color srgb <.92,.935,.925>}} finish{{ambient .24 diffuse .72}}}}
    ''')
    (W/(name+'.pov')).write_text(scene+'\n'+models+'\n')
(W/'meshes.inc').write_text(meshlib());(W/'mats.inc').write_text(materials)
scene('host-board',mounted_board(host_board(),69.85),(35,48,3),(68,-108,102),136,-.3)
scene('host-carrier',mounted_board(group([host_board(),obj('M_carrier','Frame'),group([plug()],move(35,.38,4.41))]),69.85),(35,4,5),(135,-100,118),218,-3.5)
scene('dock-board',mounted_board(dock_board(),140),(70,52,4),(55,-135,122),190,-1.15)
scene('dock-assembly',mounted_board(dock_case(),315),(156,114,67),(165,-316,226),510,-1.15)
scene('plug-detail',mounted_board(group([plug()],move(0,0,4.41)),0),(-6,-20,4),(61,65,58),78,-2.7)

# Fluently bent free cable, laid down with its loop and two matching straight plugs visible.
# Two 32.75 mm backshell/boot runs, two legs and a 65 mm radius semicircle.
def entire_cable():
    radius=65.;boot=32.75;leg=(500-2*boot-math.pi*radius)/2;z=4.1
    a=[group([plug(False)],move(-radius,0,z)),group([plug(False)],move(radius,0,z))]
    pts=[(-radius,-boot+.015),(-radius,-boot-leg)]
    for deg in range(3,181,3):
        th=math.radians(deg)
        pts.append((-radius*math.cos(th),-boot-leg-radius*math.sin(th)))
    pts.append((radius,-boot+.015))
    sides=[]
    for i,(x,y) in enumerate(pts):
        u=pts[max(0,i-1)];v1=pts[min(i+1,len(pts)-1)];dx=v1[0]-u[0];dy=v1[1]-u[1];l=math.hypot(dx,dy)
        sides.append([(x-sign*6*dy/l,y+sign*6*dx/l,z+lev) for sign,lev in [(1,-1),(-1,-1),(-1,1),(1,1)]])
    for r,t in zip(sides,sides[1:]):
        for j in range(4):
            k=(j+1)%4
            for tri in [(r[j],r[k],t[k]),(r[j],t[k],t[j])]:
                a.append('triangle {'+','.join(vv(q) for q in tri)+' texture{Rubber}}')
    return group(a)
scene('cable-coil',entire_cable(),(0,-95,7),(50,89,196),405,-1)

def donor_study():
    # Only the own-design insert has controlled dimensions. Show the outer rail concept
    # as an open-front donor study, with its cam parked away from the cable path.
    frame=[]
    for x in (-1.25,69.85):
        rail=box((x,-2,-.8),(x+1.25,102,15.15),'Steel')
        holes=[cyl((x-.2,y,3),(x+1.5,y,3),1.6) for y in (9.4,86)]
        frame.append(diff(rail,*holes))
        frame.append(box((x,-1,-.95),(x+3,100,-.35),'Steel'))
        for y in (9.4,86):
            frame.append(cyl((x-.13,y,3),(x+1.38,y,3),1.85,'Tin'))
    for x in (0,55.5):
        cheek=box((x,-10,.4),(x+14.35,-1,14.3),'Black')
        cuts=[box((x+1.8+i*3.1,-11,3),(x+3.0+i*3.1,-.5,12.2)) for i in range(4)]
        frame.append(diff(cheek,*cuts))
    frame.append(box((-.1,-10,.20),(69.95,-6,1.65),'Black'))
    frame.append(box((2,-10.5,2.1),(13.4,-9.7,4.1),'Steel'))
    frame.append(cyl((62,-10.8,7.5),(62,-9.8,7.5),3.6,'Orange'))
    # An illustrative open handle pinned on the side; no Dell cam/sweep dimensions.
    frame.append(group([box((-.5,-1,4.5),(2,-35,11.2),'Black'),
                        box((-.3,-36,4.2),(4,-33,11.4),'Black')],move(.2,-6,0)))
    return group([mounted_board(group([host_board(),obj('M_carrier','Frame'),group([plug()],move(35,.38,4.41))]),69.85),
        group(frame)])
with (W/'mats.inc').open('a') as fh:fh.write(mat('Orange','.85,.37,.14',0))
scene('donor-study',donor_study(),(34,-3,6),(42,-146,78),184,-3.6)

# Rear service view. Plug, hardware and jacket are explicit fit-study geometry.
def power_panel():
    x, y, z = 177, 234, 21
    parts = [dock_case(), box((x-12,y,z-4),(x+12,y+16,z+4),'Black'),
             box((x-4.15,y-4,z-1.45),(x+4.15,y+1,z+1.45),'Nickel')]
    for side in (-1, 1):
        sx=x+side*7.5
        parts += [cyl((sx,y-1,z),(sx,y+12,z),.9,'Tin'),
                  cyl((sx,y+11,z),(sx,y+21,z),2.35,'Nickel')]
    parts += [cyl((x,y+15,z),(x,y+28,z),3.1,'Black'),
              cyl((x,y+27,z),(x,y+59,z),2.35,'Rubber')]
    return mounted_board(group(parts),315)

scene('dock-power',power_panel(),(138,229,24),(-45,117,47),105,-1.15)
