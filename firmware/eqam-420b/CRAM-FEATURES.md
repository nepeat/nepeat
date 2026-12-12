# EQAM-420B CRAM and feature layer

The CRAM address map connects the fabric payload to Quartus's flat configuration-memory addresses. The feature codec extracts 425,328 physical LUT masks and 703,781 nondefault LUT-input selections across all five distinct EQAM bodies. It also names asserted carry-bypass and output-source controls. The residual frame file carries the remaining configuration. Both EPCS images and all three RBFs rebuild byte for byte through this layer.

Run from `firmware/eqam-420b` in the ai_re devshell.

~~~sh
python cram_features.py verify 1.1.13
~~~

This decodes the vendor PROMs, splits and rejoins the feature source, compares the reconstructed frame file byte for byte, and rebuilds and compares both PROMs and all three RBFs.

To inspect the source and replay it through the original frame encoder, run the following.

~~~sh
python cram_features.py split dumps/1.1.13/source dumps/1.1.13/features
jq '.lut_masks["chain-5-8"]["LCCOMB_X10_Y10_N0.LUT_MASK"]' dumps/1.1.13/features/features.json
python cram_features.py join dumps/1.1.13/features dumps/1.1.13/joined-frames
python epcs_codec.py encode dumps/1.1.13/joined-frames dumps/1.1.13/rebuilt-from-features
~~~

## Address map

SOF section `0x11` holds the flat CRAM bits after a 12-byte prefix. The count at prefix byte 6 is a little-endian u32. Bits are stored least-significant first in each byte.

| Frame pitch | Rows | Columns |
|---|---:|---:|
| 298 bytes | 2,354 | 2,386 |
| 543 bytes | 4,314 | 4,575 |
| 639 bytes | 5,084 | 5,568 |

Divide a flat address by the column count to obtain its row and column. Fabric frames run through columns in reverse order. Divide the rows into eight contiguous groups with one extra row in each of the first groups, if needed, so their sizes differ by at most one. A row's group number is its wire bit within a byte. Count back from the last payload byte by that row's zero-based offset within the group. The remaining 14, 14 or 12 bits per frame, respectively, have no flat CRAM address and remain in the frame source.

The audit checked every mapped bit in 42 SOF and uncompressed RBF pairs. This includes the six header references and the two complete single-LUT sweeps. [Address codec](cram_address.py) · [Audit script](probes/audit-cram-addresses.py) · [Transcript](evidence/quartus-cram-addresses.txt)

## LUT masks

On both EP3C25 and EP4CE22, a parity LUT at `LCCOMB_X10_Y10_N0` was fit once. The locked baseline was compared with sixteen one-bit mask changes. Each changed one fabric payload bit, with identical setup and routing and valid frame CRCs. The fitter permutes the logical LUT inputs, so the table indexes minterms using physical ports DATAA through DATAD with DATAA as the least-significant bit. [Single-LUT build](probes/build-lut-reference.sh) · [Audit](probes/audit-lut-references.py) · [Transcript](evidence/quartus-lut-reference.txt)

A second probe fit all 16 LUTs at X10/Y10 simultaneously. Nine route-locked variants gave each source minterm a different nonzero change signature. All three dies matched the same 256-bit mask mapping. Held-out builds recovered 96 EP3C25, 84 EP4CE75 and 104 EP4CE115 RTL masks across the LAB columns after applying each fitted input permutation. The wider holdouts cycle through all 16 site indices. Setting `PDB_ASCII_DUMP=on` in the reference build's `quartus.ini` produces `db/top.asm_labs.ddb.dmp` during assembly. [Feature map](feature-bits.json) · [Probe generator](probes/lab-lut-probes.py) · [LAB audit](probes/audit-lab-geometry.py) · [EP3C25 mask transcript](evidence/quartus-lab-mask-reference.txt) · [Wider mask transcript](evidence/quartus-wide-lut-masks.txt)

## Logic element fields

`LE_LUT_INPUT` uses a one-hot word and a binary code for each physical DATA port. ASMDB source numbers 0–37 name local interconnect lines. The tested in-LAB feedback endpoints use source number 38 plus the local line index. The matcher agreed with 864 fitted input arcs and 1,995,936 default selectors across independent references. It names every nonzero selector in the EQAM bodies. The encoder preserves any unrecognized input pair in the residual frame. [Selector map](lut-input-bits.json) · [Map extractor](probes/extract-le-lut-input.py) · [Fixture evidence](evidence/quartus-le-inputs.txt)

`LE_REG_OUT_YGR` selects LUT output when set, for each even/odd routing buffer and same-LAB feedback wire. A clear bit selects the registered path when the output is in use. `LE_USE_CARRY` is active low for an occupied LUT. An unused site also carries a zero, so the feature source names the asserted carry bypass and leaves clear-state occupancy to netlist recovery. [Control map](lab-control-bits.json) · [Output and carry evidence](evidence/quartus-le-controls.txt) · [Register control attachments](REGISTERS.md)

The feature source keeps LUT masks, named inputs and asserted controls separate in `features.json`. The codec checks that they own distinct LAB positions. [Readback and routing transcript](evidence/readable-source-roundtrip.txt)

## Routing databases

The patch extends the Cyclone II database reader for the Quartus 13.1 container and its ASM, routing, interconnect-name and ASMDB tables. The parser consumes each full table body. Within each Cyclone III/IV E pair, the ASM, routing, interconnect-name and placement files match from the end of the 1,000-byte header through EOF. Use `cuda3` for EP3C25, `cycloneive5` for EP4CE75, and `cycloneive6` for EP4CE115. ASMDB also consumes the whole footer for each reference. Interpretation of its mux and setting values remains open. [Upstream reader and revision](https://github.com/cramt/cyclone2-re/tree/779f3aea8df99795307fe0d728b4974efda364e2) · [Port patch](probes/ddb-quartus-13.1.patch) · [Database transcript](evidence/quartus-device-databases.txt) · [ASMDB transcript](evidence/quartus-asmdb.txt)

Use `git apply` at the pinned upstream checkout and build with `cargo build --release --locked --manifest-path tools/ddb/Cargo.toml`. The extractor scripts read `ddb asmdb-v20-json` output. The programmable route source uses `ddb export`, with the graph streamed through the selector scanner. [Routing source and rebuild](ROUTING.md)

The LAB grid derives from routing element classes 43, 45 and 358, which agree on the LAB coordinate set, and ASMDB block type 18, which gives the ordered CRAM origins. The database yields 1,539, 5,079 and 7,443 LAB coordinates for EP3C25, EP4CE75 and EP4CE115 respectively. Every rectangle matches assembler settings from the corresponding reference SOF. [Grid derivation](probes/derive-lab-grid.py) · [Larger LAB transcript](evidence/quartus-lab-geometry-large.txt)

