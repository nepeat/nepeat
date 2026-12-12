# EQAM-420B 1.1.13 frame format

The codec reads the two vendor EPCS files, rebuilds all five outputs and compares each output byte for byte with its original. All five rebuilt files also pass the [SHA256SUMS](1.1.13/SHA256SUMS) recorded in this workspace. The reference RBFs are read for comparison only.

From the repo's ai_re devshell, change to firmware/eqam-420b and run:

~~~sh
python epcs_codec.py verify 1.1.13
~~~

The local artifacts are in [dumps/1.1.13/source](dumps/1.1.13/source/) and [dumps/1.1.13/rebuilt](dumps/1.1.13/rebuilt/). To regenerate them in fresh directories:

~~~sh
python epcs_codec.py decode 1.1.13 dumps/new/source
python epcs_codec.py encode dumps/new/source dumps/new/rebuilt
(cd dumps/new/rebuilt && sha256sum -c ../../../1.1.13/SHA256SUMS)
~~~

The source contains five `.frames` files, one per distinct body. Each text row gives the section (setup or fabric), a zero-based frame ordinal in hex, and the frame's payload bytes in wire order. Payload groups are eight bytes for easier counting and diffing. The ordinal is the order in which the device receives the frame. The physical CRAM coordinates remain unknown. The `.frames` files omit the two check bytes, which the encoder calculates.

`layout.json` lists each record's body name, original 40-byte header and erased-byte count after byte alignment. It also gives the Nios II boot-record destinations and entry point. The two boot payload files preserve the original software bytes in CPU order, including the compressed kernel. The encoder reverses the bits in each byte when writing those records to PROM1.

## Record structure

1. The marker consists of 32 bytes of FF followed by 6A. Next come 40 header bytes and a little-endian CRC. The CRC uses the reflected polynomial A001 with initial value FFFF. The first record of each image carries a 26-bit length at logical header bit 95. Logical bit b is bit b // 40 of header byte b % 40. The host FPGA region ends at the byte length rounded up to a 16-bit boundary. For PROM2, the declared length ends in erased bytes after the last RBF byte.
2. The header sits at the start of a frame-sized region. FF fills the remaining bytes up to the setup section at offset 32 + frame pitch. Each setup byte appears four times consecutively on disk. Keeping one copy gives five or six frames at the same pitch as the fabric frames. All four copies agree in every record.
3. Fabric starts on a byte boundary immediately after the setup section. Read low nibble before high nibble. Each mask contributes one 16-bit little-endian word. A set mask bit consumes one nonzero literal nibble in ascending slot order. A clear bit contributes a zero. Setup and fabric both use a little-endian CRC with reflected polynomial A001 and seed FE54 per frame.
4. Stop the codec after the geometry's frame count. When the final frame ends on an odd expanded byte, FF supplies the other byte of the last compressed word. When that word ends in a low nibble, F fills the high nibble. Decode against the containing PROM so the host and middle bodies can consume the low nibble of the first apparent FF byte. The remaining erased bytes are kept as counts. For the RBF extracts of PROM2 the encoder strips the final FF run from each 8 MiB bank.

| Bodies | Setup frames | Fabric start | Fabric frames × pitch | Compressed end (record-relative) |
|---|---:|---:|---:|---|
| host | 5 | 0x2cab | 4,575 × 543 bytes | 0x10b4e5 high nibble |
| chain-3-4 | 5 | 0x2cab | 4,575 × 543 bytes | 0x10bf32 high nibble |
| input-bank0 | 5 | 0x348b | 5,568 × 639 bytes | 0x1936e1 high nibble |
| input-bank1 | 5 | 0x348b | 5,568 × 639 bytes | 0x1a0156 high nibble |
| chain-5-8 | 6 | 0x1d3a | 2,386 × 298 bytes | 0x48986 low nibble |

Compressed end denotes the first nibble after the final word, before any high-nibble fill. The full paths through the codec verify 17 headers, 93 setup frames and 64,235 fabric frames across both PROMs, counting repeated records.

## Image layout

Offsets are relative to the named RBF. Positions are one-based. PROM2 bank 0 starts at 0x0 and bank 1 at 0x800000. The PROM1 extract ends at 0x10b52e, followed by two boot-record payloads and the entry record. The PROM1 vendor file ends at 0x463ba0, with 176 erased bytes after the entry record.

| Positions | Host or bank 0 offsets | Bank 1 offsets | Body |
|---|---|---|---|
| host | 0 | — | host |
| 1–2 | 0, 0x19372c | 0, 0x1a01a1 | input-bank0 or input-bank1 |
| 3–4 | 0x326e58, 0x432dd3 | 0x340342, 0x44c2bd | chain-3-4 |
| 5–8 | 0x53ed4e, 0x58771e, 0x5d00ee, 0x618abe | 0x558238, 0x5a0c08, 0x5e95d8, 0x631fa8 | chain-5-8 |

Quartus II 13.1 references for all six candidate parts have the measured frame counts, pitches and 59-byte uncompressed trailers. Each reference's compressed and uncompressed forms decode to the same setup and fabric frames, all frame CRCs pass, and the fabric encoder reproduces the compressed bytes. Each pair shares its uncompressed size and JTAG IDCODE. [Reference transcript](evidence/quartus-header-reference.txt) · [Altera Cyclone III size table](https://cdrdv2-public.intel.com/654965/cyc_c51014.pdf#page=5) · [Altera Cyclone IV size table](https://docs.altera.com/api/khub/documents/3srzmTgxxMHVsaxzQUGqXg/content#page=168) · [Cyclone III IDCODE table](https://cdrdv2-public.intel.com/655014/cyc3_ciii51014.pdf#page=2) · [Cyclone IV IDCODE table](https://cdrdv2-public.intel.com/654525/cyiv-51010.pdf#page=4)

| Geometry | Uncompressed bits | Cyclone III | Cyclone IV E | JTAG IDCODE |
|---|---:|---|---|---|
| 543-byte frames | 19,965,752 | EP3C80 | EP4CE75 | `0x020f60dd` |
| 639-byte frames | 28,571,696 | EP3C120 | EP4CE115 | `0x020f70dd` |
| 298-byte frames | 5,748,552 | EP3C25 | EP4CE22 | `0x020f30dd` |

## Part references

In the 40-byte header, assembling bit 1 of bytes 16 through 23 in order from least to most significant gives a tag that distinguishes all six controlled builds. The tag is identical in the compressed and uncompressed output from each build. The EQAM tags match the references below. Package and speed grade remain open.

| EQAM bodies | Chain position | Header tag | Matching Quartus device |
|---|---|---:|---|
| host, chain-3-4 | FPGA1 and PROM2 positions 3–4 | `0xb4` | EP4CE75 |
| input-bank0, input-bank1 | PROM2 positions 1–2 | `0xbc` | EP4CE115 |
| chain-5-8 | PROM2 positions 5–8 | `0x98` | EP3C25 |

The other controlled tags were `0xb0` for EP3C80, `0xb8` for EP3C120, and `0x9c` for EP4CE22. The EP3C25 and EP4CE22 tags also match those on the MiST and SiDi Minimig images, respectively. The same decoder reproduced the compressed fabric of the TOPPERS DE2-115 JIC from offset `0xae`; its 639-byte frames match the EP4CE115 geometry and its tag is `0xbc`. [MiST RBF](https://github.com/mist-devel/mist-binaries/blob/ec69b0836a45c257111b1b846c24e919b11e4620/cores/minimig-aga/minimig_mist_rtg_250324.rbf) · [SiDi RBF](https://github.com/ManuFerHi/SiDi-FPGA/blob/b2600a480ba35c88f5b1ca0e8ce1866682440592/Cores/Computer/Amiga/minimig_SiDi_240221.rbf) · [TOPPERS JIC](https://github.com/toppers/a-comstack/blob/e7d647d1c0c203aa3c737588265b25c6c207e329/app/sample_node1/hw_sw.jic)

Run the [build script](probes/build-header-references.sh) with the Quartus II 13.1 tools on `PATH` and a new output directory as its argument. Run the [audit script](probes/audit-header-references.py) on that output to verify the frames and report the tags.

