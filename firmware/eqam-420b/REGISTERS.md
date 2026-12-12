# EQAM-420B register control attachments

The derived register tables identify the terminals and inversion of CLK, ENA, local CLRN and SCLR for flip-flops with routed Q outputs. They use the programmed `LE_REG_OUT_YGR` selections in the net source for occupancy and the original LAB words in the residual frames for control decoding. There are 173,471 routed register outputs. The decode resolves 173,463 clock terminals, with eight host clock paths unresolved. The original and residual frames give identical results for all five bodies. [Vendor observations](evidence/vendor-register-controls.txt)

## Generate the control tables

Run in the ai_re devshell from `firmware/eqam-420b`. Set `work` to the scratch directory from the [net source recipe](NETLIST.md#rebuild). The original frame comparison is optional.

~~~sh
python cram_registers.py "$work/nets" "$work/registers" --compare-frames "$work/frames"
~~~

Each TSV row gives the FF site, control pin, physical upstream terminal, inversion bit and net group when a selected local route reaches the terminal. A question mark records an unresolved field. The TSV files are derived from the net source and CRAM. The register control bits still belong to the frame residual.

## Controlled fits

Nineteen Quartus II 13.1 Build 162 fits across the three dies verified 488 attachments against post-fit Verilog and RCF. They cover local and block clock buffers, local asynchronous clear, clock enable and synchronous clear. Positive and inverted variants establish the polarity of both clock paths and the local controls. [Reference transcript](evidence/quartus-register-controls.txt)

- `LE_CLOCK_SELECT` and `LE_CLEAR_SELECT` use raw 1 for group 0 and raw 0 for group 1.
- Clock input indices 0–3 are LAB control muxes. Indices 4–9 are block clock buffers. For polarity, the local clock path inverts the sense of the stored bit.
- Clock enable is active low in `LAB_ENABLE_CE`. The local ENA polarity is the complement of its stored inversion bit.
- Synchronous clear uses the shared LE sync control bit and LAB sync mode 0. The local SCLR polarity equals its stored inversion bit.
- The global-clear fixture programs a shared stage across both clear mux groups. It includes registers with CLRN tied high, so a selected global source alone leaves the FF attachment ambiguous. Register D selection, feedback, cascade, power-up state and additional synchronous modes remain open.

The six supported ASMDBs generate the same local map. Its 166 physical positions are disjoint from the earlier LAB features. Twenty-three positions are shared by register settings, including the global clear stage and the LE sync load/clear bit. [Field map](lab-register-bits.json) · [Map extractor](probes/register-bits.py)

### Reproduce the fits

Use the Quartus II 13.1 environment with the Quartus executables on PATH. Run each Python command in the ai_re devshell. Set `devinfo` to the Quartus `common/devinfo` directory and `ddb` to the [patched reader](CRAM-FEATURES.md#routing-databases).

~~~sh
python probes/make-register-probes.py "$work/ff-probes" basic async async-inverted async-single sync enable
python probes/make-register-probes.py "$work/ff-probes" --seed 36 \
  async-mixed clock-inverted sync-inverted enable-inverted global global-inverted global-clear
for part in EP4CE75F23C8 EP4CE115F29C7; do
  python probes/make-register-probes.py "$work/ff-probes" --part "$part" --seed 19 basic async sync
done
bash probes/run-register-probes.sh "$work"/ff-probes/*

for die in cuda3 cycloneive5 cycloneive6; do
  family=cycloneive
  if [ "$die" = cuda3 ]; then family=cycloneiii; fi
  python probes/derive-lab-grid.py "$ddb" "$devinfo/$family" "$die" > "$work/$die-grid.json"
  "$ddb" asmdb-v20-json "$devinfo/$family/ddb_${die}_asmdb.ddb" |
    python probes/register-bits.py /dev/stdin > "$work/$die-ff-map.json"
  cmp lab-register-bits.json "$work/$die-ff-map.json"
done
python probes/verify-register-probes.py lab-register-bits.json "$work/cuda3-grid.json" \
  "$work"/ff-probes/{basic,async-v2,async-inverted-v2,async-single-v2,async-mixed,sync,sync-inverted,enable,enable-inverted,clock-inverted,global,global-inverted,global-clear}
python probes/verify-register-probes.py lab-register-bits.json "$work/cycloneive5-grid.json" "$work"/ff-probes/EP4CE75F23C8-*
python probes/verify-register-probes.py lab-register-bits.json "$work/cycloneive6-grid.json" "$work"/ff-probes/EP4CE115F29C7-*
~~~
