import sys,struct,zlib,binascii
img=bytearray(b'\xff'*0x80000)
for p in sys.argv[2:]:
    d=open(p,'rb').read()
    # header ends at matching brace
    i=d.index(b'header'); i=d.index(b'{',i); dep=0; j=i; 
    incom=False
    while True:
        c=d[j:j+1]
        if d[j:j+2]==b'//': j=d.index(b'\n',j); continue
        if c==b'{':dep+=1
        if c==b'}':
            dep-=1
            if dep==0:break
        j+=1
    j+=1; body=d[j:]
    print(p, 'body',hex(len(body)),'file crc32 %08x'%zlib.crc32(body))
    o=0
    while o<len(body):
        a,l=struct.unpack('>II',body[o:o+8]); blk=body[o+8:o+8+l]; ck=struct.unpack('>H',body[o+8+l:o+10+l])[0]
        print('block',hex(a),hex(l),'crc',hex(ck),'calc',hex(binascii.crc_hqx(blk,0xffff)))
        img[a:a+l]=blk; o+=10+l
open(sys.argv[1],'wb').write(img[0xf000:0x80000])
print('0x7448b =',img[0x7448b], 'nearby', img[0x74480:0x744a0].hex())
