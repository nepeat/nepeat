# vbf.py <in.vbf> <out.bin>: check a Ford/Volvo VBF and write the 0x20000 flat image.
import sys,struct,zlib,binascii
d=open(sys.argv[1],'rb').read()
i=d.index(b'{',d.index(b'header'));dep=0;j=i
while True:
    if d[j:j+2]==b'//': j=d.index(b'\n',j); continue
    c=d[j:j+1]; dep+=(c==b'{')-(c==b'}')
    if c==b'}' and dep==0: break
    j+=1
b=d[j+1:]; print('file crc32 %08x'%zlib.crc32(b))
BASE=0x20000; img=bytearray(b'\xff'*0x174000); o=0; end=0
while o<len(b):
    a,l=struct.unpack('>II',b[o:o+8]); k=b[o+8:o+8+l]; ck,=struct.unpack('>H',b[o+8+l:o+10+l])
    print('block',hex(a),hex(l),'ok' if ck==binascii.crc_hqx(k,0xffff) else 'BAD CRC')
    if a<0xffff0000: img[a-BASE:a-BASE+l]=k; end=max(end,a-BASE+l)
    o+=10+l
open(sys.argv[2],'wb').write(img[:end])
