import ghidra.app.script.GhidraScript;
import ghidra.app.cmd.disassemble.DisassembleCommand;
/** Make functions from code pointers in the BCM's constant tables (diagnostic handlers have no direct callers). */
public class BcmSeed extends GhidraScript { public void run() throws Exception {
  int n=0;
  for(long a=0x2a000;a<0x2e680;a+=4){ long p=getInt(toAddr(a))&0xffffffffL; if(p<0x40000||p>0x17f000||(p&1)!=0) continue;
    if((getInt(toAddr(a-4))==0x07000000)||((getShort(toAddr(a-4))&0xffff)==0xf000)||((getInt(toAddr(a-4))&0xff00ffff)==0xf0000000)){ 
      if(getFunctionAt(toAddr(p))==null){ disassemble(toAddr(p)); if(createFunction(toAddr(p),null)!=null)n++; } } }
  // DTC monitor table: 404 entries of 0x1c bytes, function pointers at +8/+0xc/+0x10
  for(int i=0;i<404;i++) for(int k=8;k<=16;k+=4){ long p=getInt(toAddr(0x31488L+0x1c*i+k))&0xffffffffL; if(p<0x40000||p>0x17f000||(p&1)!=0) continue;
    if(getFunctionAt(toAddr(p))==null){ disassemble(toAddr(p)); if(createFunction(toAddr(p),null)!=null)n++; } }
  println("seeded handlers "+n); analyzeChanges(currentProgram);
}}
