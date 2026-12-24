"""Unpack a VBF into analysis: python3 -I bcm_unpack.py file.vbf outdir (checks CRCs)."""
import sys,struct,zlib,binascii,re
d=open(sys.argv[1],'rb').read()
i=d.index(b'{',d.index(b'header'));dep=0;j=i
while True:
    if d[j:j+2]==b'//': j=d.index(b'\n',j);continue
    c=d[j:j+1]
    if c==b'"': j=d.index(b'"',j+1)+1;continue
    if c==b'{':dep+=1
    if c==b'}':
        dep-=1
        if not dep:break
    j+=1
b=d[j+1:];print('crc32 %08x'%zlib.crc32(b),re.search(rb'file_checksum\s*=\s*(\w+)',d).group(1).decode())
o=0;blks=[]
while o<len(b):
    a,l=struct.unpack('>II',b[o:o+8]);k=b[o+8:o+8+l];ck=struct.unpack('>H',b[o+8+l:o+10+l])[0]
    print(hex(a),hex(l),ck==binascii.crc_hqx(k,0xffff));blks.append((a,k));o+=10+l
lo=min(a for a,_ in blks);hi=max(a+len(k) for a,k in blks);im=bytearray(b'\xff'*(hi-lo))
for a,k in blks: im[a-lo:a-lo+len(k)]=k
open(f'{sys.argv[2]}/image_{lo:x}.bin','wb').write(im)
