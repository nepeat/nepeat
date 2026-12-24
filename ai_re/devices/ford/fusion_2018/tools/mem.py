from elm import Elm
import time,sys
e=Elm('/Users/nep/nocloud/git/nepeat/ai_re/devices/ford/fusion_2018/logs/2026-12-23-session.log')
def q(c,t=6):
    r=e.cmd(c,t); print(time.strftime('%T'),c,repr(r),flush=True); time.sleep(.4); return r
for c in ['STP 33','STFAC','ATS1','ATH1','ATCAF1','STCMM 1','ATST 96','ATFCSD 30 00 00','ATFCSM 1','ATSH 7DF','ATAR']: e.cmd(c)
e.cmd('0100',4)
for c in ['ATSH 7E0','ATCRA 7E8','ATFCSH 7E0']: e.cmd(c)
if '41 0C 00 00' not in q('010C') or '41 0D 00' not in q('010D') or 'D1 00 01' not in q('22D100'): sys.exit('state not right, nothing sent')
for c in ['23140001000004','STPX H:7E0, D:2324000100000004, R:1','231301000004']:
    r=q(c)
    if '7F 23' not in r: print('stopping: not a refusal'); break
    if r.split()[-1] not in ('13','31'): print('stopping: refusal',r.split()[-1]); break
for c in ['010C','010D','22D100','03','ATRV']: q(c)
e.close()
