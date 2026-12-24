import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.lang.*;
import java.math.BigInteger;
public class Pre extends GhidraScript {
  public void run() throws Exception {
    var mem=currentProgram.getMemory();
    var b=mem.createUninitializedBlock("RAM",toAddr(0xfedd0000L),0x30000,false); b.setWrite(true);
    var io=mem.createUninitializedBlock("IO",toAddr(0xff000000L),0x1000000,false); io.setWrite(true); io.setVolatile(true);
    var rom=mem.getBlock(toAddr(0xf000)); rom.setWrite(false); rom.setExecute(true);
    var ctx=currentProgram.getProgramContext();
    Register gp=currentProgram.getRegister("gp"), tp=currentProgram.getRegister("tp");
    println("gp="+gp+" tp="+tp);
    ctx.setValue(gp,rom.getStart(),rom.getEnd(),BigInteger.valueOf(0xfedff000L));
    ctx.setValue(tp,rom.getStart(),rom.getEnd(),BigInteger.valueOf(0x70300L));
    // seed: prepare instructions (0x0780..0x07bf | 2nd hw low 5 bits 1/3/b/13/1b) at even addresses
    int n=0;
    for(long a: new long[]{0x4b7ccL,0x3b0d0L}){ disassemble(toAddr(a)); createFunction(toAddr(a),null);} 
    println("seeded");
  }
}
