pub mod bitmap;
pub mod board;
pub mod calc;
pub mod cpu;
pub mod program;
#[cfg(target_arch = "wasm32")]
mod wasm;

pub const FIZZBUZZ: &str = include_str!("../examples/fizzbuzz.keys");
pub const EMMA: &str = include_str!("../examples/emma.txt");

/// One byte per character column group: bit 4 is its leftmost heated dot.
/// The spacing between character cells is included in the PBM/canvas presentation.
pub fn pbm(rows: &[[u8; 16]]) -> Vec<u8> {
    let mut output = format!("P4\n96 {}\n", rows.len()).into_bytes();
    for row in rows {
        let mut line = [0u8; 12];
        for (cell, &bits) in row.iter().enumerate() {
            for col in 0..5 {
                if bits & (16 >> col) != 0 {
                    let x = cell * 6 + col;
                    line[x / 8] |= 128 >> (x % 8);
                }
            }
        }
        output.extend(line);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cpu::MemoryBus;
    use crate::{calc::Calculator, program::Program};
    #[test]
    fn raw_rom_executes_from_reset_vector_and_mirrors_ram() {
        let mut rom = vec![0xff; 0x4000];
        rom[..9].copy_from_slice(&[0x86, 42, 0xb7, 0x80, 0x20, 0x96, 0x20, 0x20, 0xfe]);
        rom[0x3ffe..].copy_from_slice(&0x4000u16.to_be_bytes());
        let mut machine = board::Firmware::load(&rom, false).unwrap();
        machine.run(4).unwrap();
        assert_eq!(machine.0.memory.read(0x20), 42);
        assert_eq!(machine.0.reg.a, 42);
        assert_eq!(machine.0.reg.pc, 0x4007);
        machine.0.memory.write(0xc000, 0);
        assert_eq!(machine.0.memory.read(0x4000), 0x86);
    }
    #[test]
    fn fizzbuzz_all_100_paper_lines() {
        let mut c = Calculator::new(Program::parse(FIZZBUZZ, 472).unwrap());
        c.run(10_000).unwrap();
        assert!(c.ended);
        let expected: Vec<_> = (1..=100)
            .map(|i| match (i % 3, i % 5) {
                (0, 0) => "FIZZBUZZ".into(),
                (0, _) => "FIZZ".into(),
                (_, 0) => "BUZZ".into(),
                _ => format!("{i:>16}"),
            })
            .collect();
        assert_eq!(c.paper.rows, expected);
    }
    #[test]
    fn emma_budget_sheet_and_cut_line() {
        let mut c = Calculator::new(Program::parse(EMMA, 472).unwrap());
        assert_eq!(c.program.size, 472);
        c.run(512).unwrap();
        assert_eq!(c.paper.rows.len(), 37);
        assert!(c.paper.rows[18].is_empty());
        let expected: Vec<_> = EMMA
            .lines()
            .filter_map(|l| l.strip_prefix('|')?.split('|').next())
            .collect();
        assert!(c
            .paper
            .rows
            .iter()
            .filter(|l| !l.is_empty())
            .map(String::as_str)
            .eq(expected));
    }
    #[test]
    fn real_driver_renders_position_order_orientation_and_dense_rows() {
        let text = "B #3456789ABCDEF";
        let raster = board::print_row(text).unwrap();
        assert_eq!(raster.len(), 10);
        let a = [14, 17, 17, 31, 17, 17, 17];
        let b = [30, 17, 17, 30, 17, 17, 30];
        for y in 0..7 {
            assert_eq!(raster[y + 1][0], b[y], "B row {y}");
            assert_eq!(raster[y + 1][10], a[y], "A row {y}");
            assert_eq!(raster[y + 1][1], 0);
        }
        assert_eq!(raster[0], [0; 16]);
        assert_eq!(raster[9], [0; 16]);
        let heavy = board::print_row("################").unwrap();
        assert_eq!(heavy[3], [31; 16]);
    }
}
