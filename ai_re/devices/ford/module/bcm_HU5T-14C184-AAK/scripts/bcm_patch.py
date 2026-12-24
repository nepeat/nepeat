"""Analysis-only copy: nop out calls to the outlined prologue helpers (stwu; stmw; mflr rX; blrl),
which Ghidra mistakes for no-return calls. Addresses are unchanged. Usage: in out"""
import sys,struct
d=bytearray(open(sys.argv[1],'rb').read());B=0x10000
H=set();o=0x167000-B
while o<0x167800-B:
    if d[o:o+3]==b'\x18\x21\x06' and b'\x00\x05' in d[o+4:o+0x20]: H.add(o+B)
    o+=2
n=0
for o in range(0x20000-B,0x167000-B,2):
    w=struct.unpack_from('>I',d,o)[0]
    if w>>25==0x78>>1 and w&1:           # e_bl (BD24)
        t=w&0x1fffffe; t-=(t&0x1000000)<<1
        if o+B+t in H: struct.pack_into('>I',d,o,0x1800D000); n+=1
print('helpers',[hex(h) for h in sorted(H)],'calls patched',n)
open(sys.argv[2],'wb').write(d)
