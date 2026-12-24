import sys,struct
d=open(sys.argv[1],'rb').read()
for t in sys.argv[2:]:
    v=int(t,16)
    for w in (v,):
        b=struct.pack('<I',w);i=d.find(b)
        while i>=0:
            a=i+0xf000; s=max(0,i-32)
            print(t,'ptr at',hex(a),[hex(x) for x in struct.unpack('<%dI'%14,d[s:s+56])]); i=d.find(b,i+1)
