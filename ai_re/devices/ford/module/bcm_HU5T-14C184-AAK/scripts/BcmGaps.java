import ghidra.app.script.GhidraScript;
/** Turn undiscovered code between known functions into functions (task bodies are only reached through OS tables). */
public class BcmGaps extends GhidraScript { public void run() throws Exception {
  int n=0; var L=currentProgram.getListing(); long a=0x46000, end=0x167500;
  while(a<end){ var ad=toAddr(a); var ins=L.getInstructionContaining(ad);
    if(ins!=null){ if(getFunctionContaining(ins.getMinAddress())==null && createFunction(ins.getMinAddress(),null)!=null) n++;
      a=ins.getMaxAddress().getOffset()+1; continue; }
    if(L.getDefinedDataContaining(ad)!=null || (a&1)!=0 || getShort(ad)==0){ a+=1; continue; }
    if(disassemble(ad) && L.getInstructionAt(ad)!=null && getFunctionContaining(ad)==null){ if(createFunction(ad,null)!=null) n++; }
    a+=2; }
  println("gap functions "+n);
}}
