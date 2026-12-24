import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import java.io.*;
public class Dump extends GhidraScript {
  public void run() throws Exception {
    String out=getScriptArgs()[0];
    DecompInterface d=new DecompInterface(); d.openProgram(currentProgram);
    try(PrintWriter c=new PrintWriter(out+"/all.c"); PrintWriter s=new PrintWriter(out+"/all.asm")){
      for(Function f:currentProgram.getFunctionManager().getFunctions(true)){
        s.println("\n=== "+f.getName());
        for(Instruction i:currentProgram.getListing().getInstructions(f.getBody(),true)){ s.print(i.getAddress()+"  "+i); for(var r:i.getReferencesFrom()) s.print("   ; "+r.getReferenceType()+" "+r.getToAddress()); s.println(); }
        var r=d.decompileFunction(f,20,monitor);
        c.println("\n=== "+f.getEntryPoint()+" callers:"); for(var x:getReferencesTo(f.getEntryPoint())) c.print(" "+x.getFromAddress()+"/"+x.getReferenceType());
        c.println(); c.println(r.decompileCompleted()?r.getDecompiledFunction().getC():"FAILED "+r.getErrorMessage());
      }}
  }
}
