from elm import Elm
import time,sys,collections
D=sys.argv[1]
e=Elm(D+'/2026-12-23-session.log')
def mon(name,cmd,secs):
    # listen only: ATCSM1/STCMM0 = no ACK, nothing transmitted
    e.raw(cmd.encode()+b'\r'); t0=time.time(); buf=b''; full=0
    f=open(f'{D}/{name}.log','a')
    while time.time()-t0<secs:
        r=e.read(.25,None); buf+=r
        if b'>' in r:
            full+=1; e.raw(cmd.encode()+b'\r')
    e.raw(b'\r'); buf+=e.read(2)
    f.write(buf.decode('latin1').replace('\r','\n')); f.close()
    c=collections.Counter(); last={}; odd=collections.Counter()
    for l in buf.decode('latin1').replace('>','\r').split('\r'):
        l=l.replace(' ','').strip()
        if len(l)>=5 and all(x in '0123456789ABCDEF' for x in l): c[l[:3]]+=1; last[l[:3]]=l[3:]
        elif l: odd[l]+=1
    print(name,'frames',sum(c.values()),'ids',len(c),'restarts',full,'other',dict(odd.most_common(4)))
    return c,last
if __name__=='__main__':
    for x in ['ATE0','ATL0','ATS0','ATH1','ATCAF0','ATCSM1']: print(x,e.cmd(x))
    for name,p in [('hs','STP 31'),('ms','STP 51')]:
        print(p,e.cmd(p),e.cmd('STPRS'),'CMM',e.cmd('STCMM 0'),e.cmd('STFAC'))
        c,l=mon(name,'STMA',9)
        for i in sorted(c): print(i,c[i],l[i],end=' | ')
        print()
    print(e.cmd('STP 31'),e.cmd('STFAC'))
    for i in ['24C','24B','3C7','3CC','41E','083','186','3CA','200','230','165','202','204']:
        e.cmd('STFAC'); e.cmd(f'STFPA {i},7FF'); c,l=mon('hs-'+i,'STMA',1.2); print('   ',dict(c),l)
    print(e.cmd('STFAC'),e.cmd('ATRV'))
