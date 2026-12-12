# EQAM-420B I/O and hard-block input endpoints

The endpoint table maps physical `LOCAL_INTERCONNECT` lines to IOE DATA0 on all three dies. On EP3C25 it also maps the tested M9K data/address/write-enable terminals and DSP operand groups. Quartus ASMDB describes their selector words. The PAD table gives die locations and the fitted report independently checks pad IDs and package balls. Terminal labels use die locations, which lets the vendor listing stay usable while its physical package markings are unknown.

Eight independent fits matched 139 terminals end to end. They include 106 IOE DATA0 paths, 17 terminals on a 256×8 single-port M9K and 16 operand terminals on an 8×8 multiplier. The vendor bodies yield 1,171 attachments to recovered nets, with 412 IOE DATA0 terminals and 759 EP3C25 M9K terminals. All their configuration addresses are disjoint from the selected route and LAB feature bits. [Fixture and ownership audit](evidence/quartus-endpoints.txt)

Terminal names describe physical selectors. IOE mode determines whether DATA0 feeds a register or the output directly. M9K and DSP mode determine logical port and lane assignments. RAM initialization, modes and register settings require additional probes.

## Generate the endpoint table

From the ai_re devshell in `firmware/eqam-420b`, use the scratch directory from the [net source recipe](NETLIST.md#rebuild). Set `ddb` to the patched executable and `devinfo` to the Quartus II 13.1.0 Build 162 `common/devinfo` directory.

~~~sh
mkdir -p "$work/endpoints"
for die in cuda3 cycloneive5 cycloneive6; do
  case "$die" in
    cuda3) family=cycloneiii; bodies=(chain-5-8) ;;
    cycloneive5) family=cycloneive; bodies=(host chain-3-4) ;;
    cycloneive6) family=cycloneive; bodies=(input-bank0 input-bank1) ;;
  esac
  "$ddb" asmdb-v20-json "$devinfo/$family/ddb_${die}_asmdb.ddb" > "$work/$die-asmdb.json"
  mkdir -p "$work/pads-$die"
  "$ddb" unpack "$devinfo/$family/ddb_${die}_pad.ddb" "$work/pads-$die"
  for body in "${bodies[@]}"; do
    python probes/hard-endpoints.py --die "$die" \
      --asmdb "$work/$die-asmdb.json" --pads "$work/pads-$die/ddb_${die}_pad.body.bin" \
      attach "$work/flat/$body.cram" "$work/nets/$body.nets" > "$work/endpoints/$body.endpoints.tsv"
  done
done
~~~

Rows name the net root, local wire, physical terminal and each flat address/value pair. The reader checks bit ownership and leaves the endpoint settings in the residual frames.

## Rebuild the M9K and DSP fixture

Use the provided Quartus project in a new scratch directory. [Fixture](probes/endpoints-fixture/)

~~~sh
cp -R probes/endpoints-fixture "$work/memory"
(
  cd "$work/memory"
  quartus_map top
  quartus_fit top
  quartus_asm top
  quartus_cdb top --back_annotate=routing
)
python probes/hard-endpoints.py --die cuda3 \
  --asmdb "$work/cuda3-asmdb.json" --pads "$work/pads-cuda3/ddb_cuda3_pad.body.bin" \
  verify "$work/memory"
~~~
