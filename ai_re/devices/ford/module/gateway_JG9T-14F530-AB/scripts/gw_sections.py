# gw_sections.py <image_18000.bin>: print the linker section table the gateway app carries at 0x39258.
import sys,struct
B=0x18000;m=open(sys.argv[1],'rb').read();end=B+len(m)
w=lambda a:struct.unpack('>I',m[a-B:a-B+4])[0]
for a in range(0x39258,end-24,4):
    nx,nm,ad,sz,k,z=struct.unpack('>6I',m[a-B:a-B+24])
    if nm==a+24 and m[nm-B:nm-B+1]==b'.':
        n=m[nm-B:m.index(b'\0',nm-B)].decode()
        print('%08x +%-6x %-28s %s'%(ad,sz,n,'' if not sz else 'in file' if B<=ad<end else 'RAM' if ad>=0x40000000 else 'NOT IN FILE'))
