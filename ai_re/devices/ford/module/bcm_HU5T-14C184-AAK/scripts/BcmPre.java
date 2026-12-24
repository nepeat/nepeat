import ghidra.app.script.GhidraScript; import java.math.BigInteger;
public class BcmPre extends GhidraScript { public void run() throws Exception {
  var M=currentProgram.getMemory(); var ctx=currentProgram.getProgramContext(); var rom=M.getBlock(toAddr(0x10000));
  rom.setWrite(false); rom.setExecute(true);
  ctx.setValue(currentProgram.getRegister("vle"),rom.getStart(),rom.getEnd(),BigInteger.ONE);
  M.createUninitializedBlock("RAM",toAddr(0x40000000L),0x40000,false).setWrite(true);
  var io=M.createUninitializedBlock("IO",toAddr(0xc0000000L),0x3fff0000,false); io.setWrite(true); io.setVolatile(true);
  int n=0; for(long a=0x20000;a<0x17f000;a+=2) if((getInt(toAddr(a))>>>8)==0x182106){disassemble(toAddr(a)); if(createFunction(toAddr(a),null)!=null)n++;}
  println("seeded "+n);
}}
