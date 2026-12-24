# canids.py <image>: list the CAN message table (0x1818fc, 23-byte records).
import sys,struct
m=open(sys.argv[1],'rb').read(); o=0x1818fc-0x20000
while True:
    i,dlc,k,per=struct.unpack('>IBBB',m[o:o+7])
    if i>0x7ff or dlc!=8: break
    n,=struct.unpack('>B',m[o+10:o+11])
    print('%05x id %03x %s raw %s'%(o+0x20000,i,'TX' if k&8 else 'RX',m[o+5:o+23].hex(' '))); o+=23
