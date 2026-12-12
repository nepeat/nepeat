
import zlib,sys,re,os
data=open(sys.argv[1],'rb').read()
out=sys.argv[2]; os.makedirs(out,exist_ok=True)
print(len(data))
print(data[:64].hex())
# find zlib streams by header scanning
pos=0;n=0;res=[]
while pos<len(data) and n<400:
    m=re.compile(b'\x78[\x01\x5e\x9c\xda]').search(data,pos)
    if not m: break
    s=m.start()
    d=zlib.decompressobj()
    try:
        o=d.decompress(data[s:s+(1<<28)])
        used=len(data[s:s+(1<<28)])-len(d.unused_data)
        if d.eof and len(o)>0:
            res.append((s,used,len(o)))
            open(f'{out}/{n:03d}_{s:x}.bin','wb').write(o)
            n+=1; pos=s+used; continue
    except Exception as e: pass
    pos=s+1
for r in res[:60]: print(r)
print(len(res))
