use hp9815::{
    board::{print_row, Board, Firmware},
    calc::Calculator,
    cpu::MemoryBus,
    program::Program,
};

#[test]
fn ram_boundaries_and_a15_mirror_match_patent_figure_8() {
    for (expanded, end) in [(false, 0x300u16), (true, 0x900)] {
        let mut b = Board::new(expanded);
        b.write(end - 1, 0x5a);
        b.write(end, 0x77);
        assert_eq!(b.read(0x8000 + end - 1), 0x5a);
        assert_eq!(b.read(end), 0xff);
        b.write(0xc000, 0);
        assert_eq!(b.read(0x4000), 0xff);
    }
}

#[test]
fn pia_direction_switches_and_printer_inputs() {
    let mut b = Board::new(false);
    b.write(0, 255);
    assert_eq!(b.read(0), 255); // DDRA selected at reset
    b.write(1, 4);
    b.write(0, 12); // ORA selected, SWEN
    assert_eq!(b.read(4) & 0xe3, 0xa1);
    b.paper_present = false;
    b.program_mode = true;
    b.printer_on = false;
    assert_eq!(b.read(4) & 0xe3, 0x63);
    b.press(0o27).unwrap();
    b.write(0, 15);
    assert_eq!(!b.read(4) >> 2, 0o27);
    assert!(b.press(0o77).is_err());
    b.write(0, 0);
    assert!(b.press(0o77).is_ok());
}

#[test]
fn key_irq_wakes_wai_and_prints_the_physical_key_code() {
    // Fig. 29 places 5 at octal 27 and + at 77. Exercise the full six-bit scan-code space.
    let mut f = Firmware::diagnostic(false);
    f.run(1_000_000).unwrap();
    assert!(f.0.halt && f.0.error.is_none());
    assert_eq!(f.0.memory.raster, print_row("HP 9815A").unwrap());
    for k in 0..64 {
        f.0.memory.press(k).unwrap();
        f.run(1_000_000).unwrap();
        assert!(f.0.halt && f.0.error.is_none(), "{k:o}");
        let got = &f.0.memory.raster[f.0.memory.raster.len() - 10..];
        assert_eq!(got, print_row(&format!("KEY {k:02o}")).unwrap(), "{k:o}");
        let digit = [0xfc, 0x60, 0xda, 0xf2, 0x66, 0xb6, 0xbe, 0xe0][usize::from(k & 7)];
        assert_eq!(f.0.memory.display[15], digit);
    }
}

#[test]
fn every_bank_and_direction_on_the_print_head() {
    // Written as viewed on paper, independently of the driver's column encoding.
    let f = [31, 16, 16, 30, 16, 16, 16];
    for pos in 0..16 {
        let mut s = vec![b' '; 16];
        s[pos] = b'F';
        let dots = print_row(std::str::from_utf8(&s).unwrap()).unwrap();
        assert_eq!(dots.len(), 10);
        for (y, line) in dots.iter().enumerate() {
            let mut expected = [0; 16];
            if (1..=7).contains(&y) {
                expected[pos] = f[y - 1];
            }
            assert_eq!(*line, expected, "cell {pos}, row {y}");
        }
    }
}

#[test]
fn instruction_limits_negative_for_and_subroutines() {
    let src="FIX 0\n3\nSTO C\n1\nSTO H\n-1\nSTO D\nFOR C\nGOSUB OUT\nNEXT C\nGOTO DONE\nLBL OUT\nRCL C\nPRINT\nRTN\nLBL DONE\nEND";
    let mut c = Calculator::new(Program::parse(src, 472).unwrap());
    for _ in 0..80 {
        c.run(1).unwrap();
        if c.ended {
            break;
        }
    }
    assert!(c.ended);
    assert_eq!(
        c.paper.rows.iter().map(|s| s.trim()).collect::<Vec<_>>(),
        ["3", "2", "1"]
    );
    let bad = "ALPHA \"0123456789ABCDEF\"\n".repeat(26) + "END";
    assert!(Program::parse(&bad, 472).is_err());
    assert!(Program::parse("GOTO MISSING\nEND", 472).is_err());
}

#[test]
fn all_910_dot_sites_match_the_operating_manual_print_sample() {
    let mut calc =
        Calculator::new(Program::parse("ALPHA \"ABCDEFGHIJKLMNOPQRSTUVWXYZ\"\nEND", 472).unwrap());
    calc.run(10).unwrap();
    assert_eq!(calc.paper.rows, ["ABCDEFGHIJKLMNOP", "QRSTUVWXYZ"]);
    let scans: Vec<_> = calc
        .paper
        .rows
        .iter()
        .map(|line| print_row(line).unwrap())
        .collect();
    let fixture = include_str!("manual-alphabet.dots");
    assert_eq!(fixture.lines().count(), 26);
    for (i, line) in fixture.lines().enumerate() {
        assert_eq!(line.split_whitespace().count(), 8);
        let mut fields = line.split_whitespace();
        let letter = fields.next().unwrap();
        for (y, hex) in fields.enumerate() {
            assert_eq!(
                scans[i / 16][1 + y][i % 16],
                u8::from_str_radix(hex, 16).unwrap(),
                "{letter} row {y}"
            );
        }
    }
}

#[test]
fn rom_loop_runs_at_1mhz_and_ram_extends_only_selected_bus_accesses() {
    let mut image = vec![0xff; 16384];
    image[..10].copy_from_slice(&[
        0x86, 42, // LDAA #42       2
        0x97, 0x20, // STAA RAM       4 + 1
        0x96, 0x20, // LDAA RAM       3 + 1
        0x96, 0x04, // LDAA input     3
        0x20, 0xfe, // BRA to itself  4
    ]);
    image[16382..].copy_from_slice(&0x4000u16.to_be_bytes());
    let mut f = Firmware::load(&image, false).unwrap();
    for total in [2, 7, 11, 14] {
        f.run(1).unwrap();
        assert_eq!(f.0.cycles, total);
    }
    // Deadlines inside an instruction carry across slices.
    for deadline in (15..hp9815::cpu::CLOCK_HZ + 14).step_by(37) {
        f.run_until(deadline, usize::MAX).unwrap();
        assert!((deadline..deadline + 4).contains(&f.0.cycles));
    }
    f.run_until(1_000_014, usize::MAX).unwrap();
    assert_eq!(f.0.cycles, 1_000_014);
    assert_eq!(f.0.instructions, 250_004);
}

#[test]
fn firmware_print_timing_tracks_the_published_head_speed_and_density() {
    let sparse = hp9815::board::trace_row("FIZZBUZZ").unwrap();
    let dense = hp9815::board::trace_row("################").unwrap();
    for row in [&sparse, &dense] {
        // HP Journal, June 1976, p. 26: 2.8 lines/s, ten advances per line.
        let rate = hp9815::cpu::CLOCK_HZ as f64 / row.cycles as f64;
        assert!((2.5..3.1).contains(&rate));
        assert_eq!(row.feeds.len(), 10);
        assert!(row.feeds.windows(2).all(|pair| pair[1] > pair[0]));
        assert!(row.feeds[9] < row.cycles);
    }
    assert!(dense.cycles > sparse.cycles);
}

#[test]
fn wai_irq_entry_only_charges_the_vector_sequence_after_stacking() {
    let mut image = vec![0xff; 16384];
    image[..6].copy_from_slice(&[0x8e, 0x02, 0xff, 0x0e, 0x3e, 0x01]);
    image[0x20] = 0x3b; // RTI
    image[0x3ff8..0x3ffa].copy_from_slice(&0x4020u16.to_be_bytes());
    image[0x3ffe..].copy_from_slice(&0x4000u16.to_be_bytes());
    let mut f = Firmware::load(&image, false).unwrap();
    f.run(3).unwrap();
    assert!(f.0.halt);
    assert_eq!(f.0.cycles, 3 + 2 + 9 + 7); // seven frame bytes written to RAM
    f.run(20).unwrap();
    assert_eq!(f.0.cycles, 21);
    f.0.irq();
    assert_eq!(f.0.cycles, 25);
    f.run(1).unwrap();
    assert_eq!(f.0.reg.pc, 0x4005);
    assert_eq!(f.0.cycles, 25 + 10 + 7); // seven RAM reads on return
}

#[test]
fn held_key_requires_both_release_and_acknowledgement_to_resume_scanning() {
    let mut f = Firmware::diagnostic(false);
    f.run(1_000_000).unwrap();
    f.0.memory.key_down(0o27).unwrap();
    f.run(1_000_000).unwrap();
    assert_eq!(f.0.memory.raster.len(), 20);
    f.0.memory.key_down(0o27).unwrap();
    f.0.memory.key_down(0o77).unwrap();
    f.run(1_000_000).unwrap();
    assert_eq!(f.0.memory.raster.len(), 20);
    // The second contact is still down when the first finally opens.
    f.0.memory.key_up(0o27).unwrap();
    f.run(1_000_000).unwrap();
    assert_eq!(&f.0.memory.raster[20..], print_row("KEY 77").unwrap());
    f.0.memory.key_up(0o77).unwrap();
    // Conversely, releasing before firmware reads the latch preserves the key.
    f.0.memory.key_down(0o41).unwrap();
    f.0.memory.key_up(0o41).unwrap();
    f.run(1_000_000).unwrap();
    assert_eq!(&f.0.memory.raster[30..], print_row("KEY 41").unwrap());
}

#[test]
fn empty_roll_sets_the_hp_driver_error_and_wheel_is_mechanical() {
    let mut f = Firmware::diagnostic(false);
    f.0.memory.paper_present = false;
    f.run(1_000_000).unwrap();
    assert_eq!(f.0.memory.read(6), 0x17); // firmware's ERROR byte
    assert!(f.0.memory.raster.is_empty());
    assert!(f.0.memory.manual_feed().is_err());
    f.0.memory.paper_present = true;
    f.0.memory.printer_on = false;
    let before = f.0.cycles;
    f.0.memory.manual_feed().unwrap();
    assert_eq!(f.0.memory.raster, [[0; 16]; 10]);
    assert_eq!(f.0.cycles, before);
}

#[test]
fn busy_dashes_have_a_140ms_turn_on_delay_and_clear_on_display_select() {
    let mut f = Firmware::diagnostic(false);
    f.run_until(139_990, usize::MAX).unwrap();
    assert_ne!(f.0.memory.visible_segments(), [2; 16]);
    f.run_until(140_005, usize::MAX).unwrap();
    assert_eq!(f.0.memory.visible_segments(), [2; 16]);
    f.run(1_000_000).unwrap();
    f.0.memory.press(0o27).unwrap();
    f.run(1_000_000).unwrap();
    assert_eq!(f.0.memory.visible_segments(), f.0.memory.display);
    assert_eq!(f.0.memory.display[15], 0xe0);
}

#[test]
fn bitmap_rom_addresses_each_heater_and_handles_dense_passes() {
    let mut scans = vec![[0; 10]; 80];
    for (x, scan) in scans.iter_mut().enumerate() {
        scan[x / 8] = 0x80 >> (x % 8);
    }
    scans.extend([[0; 10], [0xff; 10], [0xaa; 10], [0x55; 10]]);
    let image = hp9815::bitmap::bitmap_rom(&scans).unwrap();
    let mut machine = Firmware::load(&image, false).unwrap();
    machine.run(2_000_000).unwrap();
    assert!(machine.0.halt && machine.0.error.is_none());
    assert_eq!(machine.0.memory.raster.len(), scans.len());
    for (scan, paper) in scans.iter().zip(&machine.0.memory.raster) {
        for x in 0..80 {
            let expected = (scan[x / 8] >> (7 - x % 8)) & 1;
            assert_eq!((paper[x / 5] >> (4 - x % 5)) & 1, expected, "heater {x}");
        }
    }
}

#[test]
fn every_addressable_dot_of_emma_matches_the_input_bitmap() {
    let mut machine = hp9815::bitmap::emma().unwrap();
    machine.run(5_000_000).unwrap();
    assert!(machine.0.halt && machine.0.error.is_none());
    let roll = &machine.0.memory.raster;
    let source = hp9815::bitmap::EMMA_PBM
        .strip_prefix(b"P4\n160 176\n")
        .unwrap();
    assert_eq!(roll.len(), 362);
    assert_eq!(&roll[176..186], &[[0; 16]; 10]);
    for y in 0..176 {
        for x in 0..160 {
            let dot = (source[20 * y + x / 8] >> (7 - x % 8)) & 1;
            let row = &roll[y + 186 * (x / 80)];
            assert_eq!((row[x % 80 / 5] >> (4 - x % 5)) & 1, dot, "x={x} y={y}");
        }
    }
}
