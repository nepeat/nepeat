from elm import Elm
import time,sys
sys.argv=['x','/Users/nep/nocloud/git/nepeat/ai_re/devices/ford/fusion_2018/logs']
exec(open('listen.py').read().split("e=Elm(")[0])
e=Elm(D+'/2026-12-23-session.log')
T0=time.time()
def p(*a): print('%6.2f'%(time.time()-T0),*a,flush=True)
def to(m):
    for c in [f'ATSH {m}',f'ATCRA {int(m,16)+8:03X}',f'ATFCSH {m}']: e.cmd(c)
def stop(why): p('STOP:',why); e.close(); sys.exit(1)
def still():
    to('7E0'); r=e.cmd('010D1',2); to('726')
    if '41 0D 00' not in r: stop('speed not zero or no reply: '+repr(r))
def honk():
    r=e.cmd('2F41D303021',1.5)
    if '6F 41 D3 03' not in r: stop('honk reply '+repr(r))
    return r[-2:]
for c in ['STP 33','STFAC','ATS1','ATH1','ATCAF1','STCMM 1','ATST 64','ATFCSD 30 00 00','ATFCSM 1']: e.cmd(c)
v=e.cmd('ATRV'); p('volts',v)
if not 12.0<=float(v.rstrip('V'))<=15.5: stop('voltage')
p('wake',[e.cmd(c,4)[:40] for c in ['ATSH 7DF','ATAR','0100']])
still(); p('speed 0')
r=e.cmd('10031',2); p('session',r)
if '50 03' not in r: stop('session refused')
# speed test: poll the horn state between honks to see each one start and end
gaps=[.8,.6,.5,.45,.45]; nxt=time.time()
for i,g in enumerate(gaps):
    t=time.time(); s=honk(); tr=[]
    while time.time()-t<g-.07:
        x=e.cmd('2241D31',1); tr.append('%d:%s'%((time.time()-t)*1000,x[-2:]))
    while time.time()-t<g: time.sleep(.005)
    p('honk',i+1,'gap to next %.0f ms'%(g*1000),'first',s,'state',tr)
time.sleep(.6); still(); time.sleep(.9)
G=.46; p('MEOW at',G)
for L,(a,b) in zip('MEOW',[(3,2),(1,5),(3,4),(5,2)]):
    for n in (a,b):
        for _ in range(n):
            t=time.time(); honk(); time.sleep(max(0,G-(time.time()-t)))
        e.cmd('3E001',1); time.sleep(.55)
    p('sent',L); still(); time.sleep(.6)
p('volts',e.cmd('ATRV')); 
# now silent: record what the body module sends while the session times out
for c in ['ATS0','ATCAF0','ATCSM1','STP 31','STCMM 0','STFAC']: e.cmd(c)
for i in sys.stdin.read().split(): e.cmd(f'STFPA {i},7FF')
e.raw(b'STMA\r'); t0=time.time(); ev=[]; buf=b''
while time.time()-t0<13:
    r=e.read(.05,None)
    if r:
        now=time.time(); buf+=r; *ls,buf=buf.split(b'\r')
        ev+=[(now-T0,l.decode('latin1')) for l in ls if l]
        if b'>' in r: e.raw(b'STMA\r')
e.raw(b'\r'); e.read(1)
open(D+'/meow-end.log','w').write('\n'.join('%.3f %s'%x for x in ev))
import collections
by=collections.defaultdict(list)
for t,l in ev: by[l[:3]].append((t,l[3:]))
p('listen started at %.2f'%(t0-T0))
for k,v in by.items():
    g=max(((v[i+1][0]-v[i][0],v[i][0]) for i in range(len(v)-1)),default=(0,0)); print(k,len(v),'biggest gap %.2fs at %.2f'%g)
p('volts',e.cmd('ATRV')); e.close()
