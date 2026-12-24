from elm import Elm
import time
src=open('sweep.py').read(); exec(src[src.index('def dec'):src.index('T0=')],globals().update(re=__import__('re')) or globals())
e=Elm('/Users/nep/nocloud/git/nepeat/ai_re/devices/ford/fusion_2018/logs/2026-12-23-session.log')
for c in ['ATSH 7E0','ATCRA 7E8','ATFCSH 7E0','ATST 20']: e.cmd(c)
T=time.time(); nrc={}
L=list(range(0xDE00,0xDE18))+[0xDD00,0xDD01,0xD111,0xD117,0xD118]+[x for x in range(0xF100,0xF1A6) if x!=0xF190]+list(range(0xC000,0xC010))+list(range(0xFD00,0xFD08))
for d in L:
    if time.time()-T>50: print('time up at %04X'%d); break
    r=dec(e.cmd('22%04X'%d,3))
    if isinstance(r,bytes) and r[:1]==b'\x62':
        v=r[3:]; print('%04X'%d,len(v),v.hex(),''.join(chr(c) if 32<=c<127 else '.' for c in v))
    else: k=r[-1:].hex() if isinstance(r,bytes) else r; nrc[k]=nrc.get(k,0)+1
print('refusals',nrc); e.close()
