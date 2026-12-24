# gw_routes.py <image_full_8000.bin> [hex ids...]: decode the gateway CAN routing. The image is the
# JG9T-14F535-AB block (0x8000, padded to 0x18000) followed by the JG9T-14F530-AB block.
# Without ids it prints every routed message.
import sys,struct
m=open(sys.argv[1],'rb').read()
u=lambda a,f:struct.unpack('>'+f,m[a-0x8000:a-0x8000+struct.calcsize('>'+f)])
NRX,NTX=u(0x9038,'HH')
rxch={}
for k in range((0xac80-0xa2b4)//12):          # hardware receive objects
    a,last,typ,ch=u(0xa2b4+12*k,'HHIB')
    if typ==1: rxch[last]=ch                  # one buffer, one message
    elif typ==0:                              # shared buffer: list a..last
        for i in range(a,last+1): rxch.setdefault(i,ch)
tx=[]
for i in range(NTX):
    idv,ch,hth,x,conf=u(0x98b8+6*i,'HBBBB'); tx.append((idv&0x7ff,ch,hth,conf))
def dest(r):                                  # 12-byte transmit route
    fn,_,pdu,en,dlc=u(0x17214+12*r,'BBHBB'); return ('CAN%d:%03x'%(tx[pdu][1],tx[pdu][0]) if pdu<NTX else '?%d'%pdu)+('' if en==0 else ' fifo%d'%en)
def route(d):
    t,_,h=u(0x16344+4*d,'BBH')
    if t==0x10: return ['signals only (com %d)'%h]
    if t==0x13: return [dest(h)]
    if t==0x12:
        o=[];k=h
        while True:
            t2,_,h2,grp=u(0x16cfc+6*k,'BBHH')
            if grp!=h: break
            o.append(dest(h2) if t2==0x13 else 'signals only (com %d)'%h2 if t2==0x10 else '?%x'%t2); k+=1
        return o
    return ['type %x'%t]
want={int(x,16) for x in sys.argv[2:]}
rows=[]
for i in range(NRX):
    idv,mask=u(0x9488+2*i,'H')[0],u(0x96a0+2*i,'H')[0]; d,dlc,fn=u(0x9058+4*i,'HBB')
    if want and idv not in want: continue
    r=route(d) if fn==1 else ['no handler: not forwarded'] if fn==0 else ['handler %d'%fn]
    if mask&0x7ff!=0x7ff: r.append('mask %03x'%(mask&0x7ff))
    rows.append((rxch.get(i,'?'),idv,dlc,r))
for ch,i,dlc,r in rows: print('CAN%s rx %03x min-len %d -> %s'%(ch,i,dlc,', '.join(r)))
if want or '-t' in sys.argv:
    for i in range(NTX):
        if tx[i][0] in want: print('CAN%d tx %03x (pdu %d hth %d conf %d)'%(tx[i][1],tx[i][0],i,tx[i][2],tx[i][3]))
