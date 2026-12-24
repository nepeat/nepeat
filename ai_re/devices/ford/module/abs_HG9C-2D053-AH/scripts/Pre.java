import ghidra.app.script.GhidraScript;
import java.math.BigInteger;
public class Pre extends GhidraScript {
  public void run() throws Exception {
    var ctx=currentProgram.getProgramContext(); var vle=currentProgram.getRegister("vle");
    var rom=currentProgram.getMemory().getBlock(toAddr(0x20000)); rom.setWrite(false); rom.setExecute(true);
    println("vle reg="+vle); ctx.setValue(vle,rom.getStart(),rom.getEnd(),BigInteger.ONE);
    var ram=currentProgram.getMemory().createUninitializedBlock("RAM",toAddr(0x40000000L),0x40000,false); ram.setWrite(true);
    var io=currentProgram.getMemory().createUninitializedBlock("IO",toAddr(0xc0000000L),0x3fff0000,false); io.setWrite(true); io.setVolatile(true);
    // small-data bases from the start-up code at 0x14a742
    for(var e:java.util.Map.of("r2",0x4000d488L,"r13",0x40016fb8L).entrySet()) ctx.setValue(currentProgram.getRegister(e.getKey()),rom.getStart(),rom.getEnd(),BigInteger.valueOf(e.getValue()));
    // functions that open with e_stwu r1,-n(r1)
    int n=0; for(long a=0x30000;a<0x150000;a+=2) if(getInt(toAddr(a))>>>8==0x182106){disassemble(toAddr(a)); if(createFunction(toAddr(a),null)!=null)n++;}
    println("seeded "+n);
  }
}
