import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
public class Seed extends GhidraScript {
  public void run() throws Exception {
    var L=currentProgram.getListing(); int n=0;
    for(long a=0xf000;a<0x72000;a+=2){
      int h=getShort(toAddr(a))&0xffff, h2=getShort(toAddr(a+2))&0x1f;
      if((h&0xffc0)!=0x0780) continue;
      if(!(h2==1||h2==3||h2==0xb||h2==0x13||h2==0x1b)) continue;
      if(L.getInstructionContaining(toAddr(a))!=null) { if(L.getInstructionAt(toAddr(a))!=null && getFunctionAt(toAddr(a))==null && getFunctionContaining(toAddr(a))==null){createFunction(toAddr(a),null);} continue; }
      if(!L.isUndefined(toAddr(a),toAddr(a+1))) continue;
      if(disassemble(toAddr(a))){createFunction(toAddr(a),null);n++;}
    }
    analyzeChanges(currentProgram);
    long ins=0; for(var i:L.getInstructions(true)) ins+=i.getLength();
    println("seeded "+n+" funcs="+currentProgram.getFunctionManager().getFunctionCount()+" codebytes="+Long.toHexString(ins));
  }
}
