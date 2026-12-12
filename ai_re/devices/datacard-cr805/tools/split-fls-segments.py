
import re,sys,base64,os
d=open(sys.argv[1],'rb').read().decode('latin1')
out=sys.argv[2]; os.makedirs(out,exist_ok=True)
n=0
for m in re.finditer(r'<segment>(.*?)</segment>',d,re.S):
    s=m.group(1)
    g=lambda t:re.search('<%s>([^<]*)</%s>'%(t,t),s).group(1)
    raw=base64.b64decode(g('data'))
    fn='%s/b%s_c%s_v%s_s%03d.pgp'%(out,g('board'),g('category'),g('version'),int(g('id')))
    open(fn,'wb').write(raw); n+=1
    if n%20==1: print(fn,len(raw),g('size'),raw[:8].hex())
print(n)
