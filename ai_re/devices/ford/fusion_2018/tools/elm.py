import os,termios,time,select,sys,fcntl
class Elm:
    def __init__(s,log=None,port='/dev/cu.OBDLinkMX72984'):
        import socket; s.sk=socket.socket(socket.AF_UNIX); s.sk.connect('relay.sock'); s.fd=s.sk.fileno()
        s.log=open(log,'a') if log else None
    def raw(s,b): os.write(s.fd,b)
    def read(s,t,stop=b'>'):
        end=time.time()+t;buf=b''
        while time.time()<end:
            r,_,_=select.select([s.fd],[],[],max(0,min(.2,end-time.time())))
            if r:
                try: buf+=os.read(s.fd,65536)
                except BlockingIOError: pass
                if stop and stop in buf: break
        return buf
    def cmd(s,c,t=5):
        s.raw(c.encode()+b'\r'); r=s.read(t)
        o=r.decode('latin1').replace('\r','\n').replace('>','').strip()
        o='\n'.join(x for x in o.split('\n') if x.strip() and x.strip()!=c)
        if s.log: s.log.write(f'{time.time():.3f} {c} -> {o!r}\n');s.log.flush()
        return o
    def close(s): s.sk.close()
