//! MC6800 replacement ROM for direct 80-dot graphics on the thermal head.
use crate::board::{printer_rom, Firmware};

pub const EMMA_PBM: &[u8] = include_bytes!("../examples/emma-dots.pbm");
const LOAD: u16 = 0x4000;
const DATA: u16 = 0x4200;
const HP_FONT: u16 = 0x5ec0;
const ROW_BYTES: usize = 17;

/// Each input scan contains 80 bits in paper order (leftmost dot in bit 7).
pub fn bitmap_rom(scans: &[[u8; 10]]) -> Result<Vec<u8>, String> {
    if scans.is_empty() || scans.len() > usize::from(HP_FONT - DATA) / ROW_BYTES {
        return Err("bitmap must fit between $4200 and the HP printer routines".into());
    }
    let mut image = vec![0xff; 0x4000];
    let offset = |addr: u16| usize::from(addr - LOAD);
    let hp = printer_rom();
    image[offset(HP_FONT)..offset(HP_FONT) + hp.len()].copy_from_slice(hp);
    // One arbitrary scan per call: leave IRQ masked and return immediately
    // after paper advance. All shift, density-split and heat-pulse code is HP's.
    image[offset(0x6106)] = 0x01; // NOP in place of CLI
    image[offset(0x610b)] = 0x39; // RTS in place of the font-row loop

    let mut code = vec![
        0x8e,
        0x02,
        0xff,
        0x0f, // LDS #$02ff; SEI
        0x86,
        0xff,
        0x97,
        0,
        0x97,
        2, // both PIA port directions = output
        0x86,
        4,
        0x97,
        1,
        0x86,
        0x3c,
        0x97,
        3,
        0xce,
        (DATA >> 8) as u8,
        DATA as u8,
        0xdf,
        0x30, // save source pointer
    ];
    let row_loop = LOAD + code.len() as u16;
    code.extend([
        0x86, 0x0c, 0x97, 0, 0xd6, 4, 0xc5, 0x42, // read printer and paper switches
        0x27, 1, 0x3e, // BEQ ready; WAI (masked)
        0x86, 0xf0, 0x97, 0, // release SWEN
        0xde, 0x30, 0xe6, 0, 0xd7, 0x2b, 0x08, // load density flags; INX
    ]);
    for slot in 0x68..0x78 {
        code.extend([0xe6, 0, 0xd7, slot, 0x08]); // LDAB 0,X; STAB slot; INX
    }
    code.extend([
        0xdf, 0x30, 0x4f, 0x97, 0x1a, 0x86, 0x78, 0x97, 0x1b, // end of dot buffer
        0x86, 1, 0x97, 0x2c, // start at strobe group 0
        0xce, 0xfc, 0x57, 0xbd, 0x61, 0x3b, // full HP 7.5 ms off-time delay
        0xbd, 0x60, 0xd1, 0xde, 0x30, 0x8c, // output scan; LDX source; CPX #end
    ]);
    let end = DATA + (scans.len() * ROW_BYTES) as u16;
    code.extend(end.to_be_bytes());
    code.extend([0x27, 3, 0x7e]); // BEQ done; JMP row_loop
    code.extend(row_loop.to_be_bytes());
    code.push(0x3e); // done: WAI
    image[..code.len()].copy_from_slice(&code);
    image[0x3ffe..].copy_from_slice(&LOAD.to_be_bytes());

    for (scan, record) in scans
        .iter()
        .zip(image[offset(DATA)..].chunks_exact_mut(ROW_BYTES))
    {
        record[0] = 0;
        for group in 0..4 {
            let mut hot = 0;
            for bank in 0..4 {
                let cell = group + 4 * bank;
                // HP LDCHAR consumes the stack backwards and shifts each byte LSB first.
                let slot = 16 - (4 * group + bank);
                record[slot] = 0;
                for col in 0..5 {
                    let x = 5 * cell + col;
                    let dot = (scan[x / 8] >> (7 - x % 8)) & 1;
                    record[slot] |= dot << col;
                    hot += dot;
                }
            }
            if hot > 10 {
                record[0] |= 0x80 >> group;
            }
        }
    }
    Ok(image)
}

pub fn emma() -> Result<Firmware, String> {
    let pixels = EMMA_PBM
        .strip_prefix(b"P4\n160 176\n")
        .ok_or("invalid Emma PBM header")?;
    if pixels.len() != 20 * 176 {
        return Err("invalid Emma bitmap dimensions".into());
    }
    let mut scans = Vec::with_capacity(362);
    for strip in 0..2 {
        if strip != 0 {
            scans.extend([[0; 10]; 10]);
        }
        for row in pixels.chunks_exact(20) {
            scans.push(row[strip * 10..strip * 10 + 10].try_into().unwrap());
        }
    }
    Firmware::load(&bitmap_rom(&scans)?, false)
}
