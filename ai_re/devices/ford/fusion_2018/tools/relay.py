# holds the serial port open forever; relays bytes to one unix-socket client at a time
import os,termios,time,select,socket,sys
P='/dev/cu.OBDLinkMX72984'; S='relay.sock'
def op():
    fd=os.open(P,os.O_RDWR|os.O_NOCTTY|os.O_NONBLOCK)
    a=termios.tcgetattr(fd); a[0]=a[1]=a[3]=0; a[2]=termios.CS8|termios.CREAD|termios.CLOCAL; a[4]=a[5]=termios.B115200
    termios.tcsetattr(fd,termios.TCSANOW,a); return fd
def rd(fd,t):
    b=b'';end=time.time()+t
    while time.time()<end and b'>' not in b:
        if select.select([fd],[],[],.2)[0]:
            try: b+=os.read(fd,65536)
            except BlockingIOError: pass
    return b
import glob
P=(glob.glob('/dev/cu.OBD*')+[P])[0]
fd=op(); print(time.strftime('%T'),'opened once',P,flush=True); time.sleep(1.5); r=b''
for n in range(40):
    try: os.write(fd,b'\r'); r=rd(fd,3)
    except OSError as x: sys.exit(f'port error {x}')
    if b'>' in r: break
else: sys.exit('no answer in 2 min')
print(time.strftime('%T'),'ADAPTER UP',r,flush=True)
if os.path.exists(S): os.unlink(S)
s=socket.socket(socket.AF_UNIX); s.bind(S); s.listen(1); c=None
while True:
    rl=select.select([fd,s]+([c] if c else []),[],[],1)[0]
    if s in rl:
        if c: c.close()
        c,_=s.accept(); c.setblocking(True)
    if fd in rl:
        try: d=os.read(fd,65536)
        except BlockingIOError: d=None
        if d==b'': sys.exit('port closed')
        if d and c:
            try: c.sendall(d)
            except OSError: c=None
    if c and c in rl:
        try: d=c.recv(4096)
        except OSError: d=b''
        if d: os.write(fd,d)
        else: c.close(); c=None
