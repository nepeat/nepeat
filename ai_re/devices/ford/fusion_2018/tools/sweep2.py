from elm import Elm
import time,re
e=Elm('/Users/nep/nocloud/git/nepeat/ai_re/devices/ford/fusion_2018/logs/2026-12-23-session.log')
def dec(r):
    b=b'';n=None
    for l in r.split('\n'):
        p=l.split()
        if len(p)<2 or not re.fullmatch('[0-9A-F]{3}',p[0]): continue
        try: d=bytes(int(x,16) for x in p[1:])
        except ValueError: return r
        t=d[0]>>4
        if t==0:
            if d[1:2]==b'\x7f' and d[3:4]==b'\x78': continue
            b=d[1:1+d[0]]; n=len(b)
        elif t==1: n=((d[0]&15)<<8)|d[1]; b=d[2:]
        elif t==2: b+=d[1:]
    return b[:n] if n else r.strip()

import sys
for c in ['STP 53','STPBR 500000','ATS1','ATH1','ATCAF1','STCMM 1','ATST 40','ATFCSD 30 00 00','ATFCSM 1','ATRV']: print(c,e.cmd(c))
br=e.cmd('STPBRR'); print('baud',br)
if '500' not in br: sys.exit('wrong speed, not sending')
T0=time.time()
for m in '760 730 716 727 737 706 764 7D0'.split():
    if time.time()-T0>50: print('time up at',m); break
    for c in [f'ATSH {m}',f'ATCRA {int(m,16)+8:03X}',f'ATFCSH {m}']: e.cmd(c)
    o=[]
    for q in ['22F188','22F113','1902FF']:
        r=dec(e.cmd(q,4)); time.sleep(.3)
        if q=='22F188' and r=='NO DATA': r=dec(e.cmd(q,4))
        if isinstance(r,str): o.append(r); 
        elif r[:1]==b'\x7f': o.append('NRC %02X'%r[-1])
        elif q[0]=='2': o.append(r[3:].rstrip(b'\0 ').decode('latin1'))
        else: o.append([r[i:i+3].hex().upper()+'/%02X'%r[i+3] for i in range(3,len(r)-3,4) if r[i+3]&0x0d])
        if r=='NO DATA': break
    print(m,o,flush=True)
e.close()
