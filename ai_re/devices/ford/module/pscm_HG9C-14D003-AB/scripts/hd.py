import sys,struct
d=open(sys.argv[1],'rb').read();a=int(sys.argv[2],16);n=int(sys.argv[3],16);w=int(sys.argv[4])
for o in range(a,a+n,4*w):
    print(hex(o),' '.join('%08x'%x for x in struct.unpack('<%dI'%w,d[o-0xf000:o-0xf000+4*w])))
