use crate::cpu::{Cpu, MemoryBus};
use std::sync::OnceLock;

const BASE: usize = 0x4000;
const FONT: usize = 0x5ec0;
const DRIVER: usize = 0x6034;
const RETURN: u16 = 0x0080;

pub(crate) fn printer_rom() -> &'static [u8] {
    static ROM: OnceLock<Vec<u8>> = OnceLock::new();
    ROM.get_or_init(|| {
        let mut bytes = vec![];
        for line in include_str!("printer.hex").lines() {
            for word in line.split('#').next().unwrap().split_whitespace() {
                if let Some(addr) = word.strip_suffix(':') {
                    assert_eq!(usize::from_str_radix(addr, 16).unwrap(), FONT + bytes.len());
                } else {
                    assert_eq!(word.len() % 2, 0);
                    for i in (0..word.len()).step_by(2) {
                        bytes.push(u8::from_str_radix(&word[i..i + 2], 16).unwrap());
                    }
                }
            }
        }
        bytes
    })
}

pub struct Board {
    rom: Vec<u8>,
    ram: Vec<u8>,
    control: [u8; 2],
    direction: [u8; 2],
    port: [u8; 2],
    shift: u32,
    scan: [u8; 16],
    pub raster: Vec<[u8; 16]>,
    pub overflow: bool,
    pub display: [u16; 16],
    key: Option<u8>,
    held_keys: u64,
    wait_release: Option<u8>,
    display_idle: u64,
    pub printer_on: bool,
    pub program_mode: bool,
    pub paper_present: bool,
}

impl Board {
    pub fn new(expanded: bool) -> Self {
        Self {
            rom: vec![0xff; 0x4000],
            ram: vec![0; if expanded { 0x900 } else { 0x300 }],
            control: [0; 2],
            direction: [0; 2],
            port: [0; 2],
            shift: 0,
            scan: [0; 16],
            raster: vec![],
            overflow: false,
            display: [0; 16],
            key: None,
            held_keys: 0,
            wait_release: None,
            display_idle: 0,
            printer_on: true,
            program_mode: false,
            paper_present: true,
        }
    }

    /// Fig. 29 key position, latched until firmware deselects KCEN.
    pub fn press(&mut self, code: u8) -> Result<(), String> {
        if code >= 64 {
            return Err("key code must be six bits".into());
        }
        if self.key.is_some() || self.wait_release.is_some() {
            return Err("keyboard scanner is latched".into());
        }
        self.key_down(code)?;
        self.key_up(code)
    }

    pub fn key_down(&mut self, code: u8) -> Result<(), String> {
        if code >= 64 {
            return Err("key code must be six bits".into());
        }
        self.held_keys |= 1u64 << code;
        self.scan_keyboard();
        Ok(())
    }

    pub fn key_up(&mut self, code: u8) -> Result<(), String> {
        if code >= 64 {
            return Err("key code must be six bits".into());
        }
        self.held_keys &= !(1u64 << code);
        if self.wait_release == Some(code) {
            self.wait_release = None;
        }
        self.scan_keyboard();
        Ok(())
    }

    pub fn key_pending(&self) -> bool {
        self.key.is_some()
    }

    fn scan_keyboard(&mut self) {
        // Fig. 28: scan resumes after both KCEN acknowledgement and key release.
        if self.key.is_none() && self.wait_release.is_none() && self.held_keys != 0 {
            let next = self.held_keys.trailing_zeros() as u8;
            self.key = Some(next);
            self.wait_release = Some(next);
        }
    }

    pub fn manual_feed(&mut self) -> Result<(), String> {
        if !self.paper_present {
            return Err("OUT OF PAPER".into());
        }
        if self.raster.len() > 32768 - 10 {
            return Err("paper roll limit reached".into());
        }
        self.raster.extend([[0; 16]; 10]);
        Ok(())
    }

    pub fn visible_segments(&self) -> [u16; 16] {
        // Figs. 24–25: the multivibrator delays the all-minus busy display.
        if self.display_idle >= 140_000 {
            [2; 16]
        } else {
            self.display
        }
    }

    fn switches(&self) -> u8 {
        let mut value = 0xff;
        if self.printer_on {
            value &= !0x40;
        }
        if self.program_mode {
            value &= !0x80;
        }
        if self.paper_present {
            value &= !0x02;
        }
        value
    }

    fn latch_display(&mut self) {
        if self.port[0] & 15 == 14 {
            let pos = usize::from(self.port[0] >> 4);
            // Active-low A..G, decimal point, plus a CB2-controlled comma.
            self.display[pos] =
                u16::from(!self.port[1]) | (u16::from(self.control[1] & 0x38 == 0x30) << 8);
        }
    }

    fn port_a(&mut self, old: u8, new: u8) {
        if new & 15 == 14 {
            self.latch_display();
        }
        if old & 15 == 15 && new & 15 != 15 {
            self.key = None;
            self.scan_keyboard();
        }
        let selected = |v: u8| v & 15 == 13;
        if selected(old) && !selected(new) {
            if !self.paper_present {
                self.scan = [0; 16];
                return;
            }
            if self.raster.len() < 32768 {
                self.raster.push(self.scan);
            } else {
                self.overflow = true;
            }
            self.scan = [0; 16];
        }
        if selected(new) {
            for group in 0..4 {
                if new & (0x10 << group) == 0 {
                    for bank in 0..4 {
                        let bits = (self.shift >> (15 - bank * 5)) as u8 & 31;
                        self.scan[group + 4 * bank] |= bits;
                    }
                }
            }
        }
    }
}

impl MemoryBus for Board {
    // HP fig. 12 stretches phi2 from 0.5 to 1.5 us on a RAM select.
    fn wait_cycles(&self, address: u16) -> u64 {
        let a = usize::from(address & 0x7fff);
        // The address decoder stretches a selected RAM cycle even if the optional chips are absent.
        u64::from((6..0x900).contains(&a))
    }

    fn read(&self, address: u16) -> u8 {
        let a = usize::from(address & 0x7fff);
        match a {
            0..=3 if a % 2 == 1 => self.control[a / 2],
            0..=3 if self.control[a / 2] & 4 == 0 => self.direction[a / 2],
            0..=3 => self.port[a / 2],
            4 if self.port[0] & 15 == 12 => self.switches(),
            4 if self.port[0] & 15 == 15 => self.key.map_or(0xff, |key| !(key << 2)),
            4 | 5 => 0xff,
            BASE..=0x7fff => self.rom[a - BASE],
            _ => self.ram.get(a).copied().unwrap_or(0xff),
        }
    }
    fn write(&mut self, address: u16, val: u8) {
        let a = usize::from(address & 0x7fff);
        match a {
            0..=3 if a % 2 == 1 => {
                self.control[a / 2] = val & 0x3f;
                if a == 3 && self.port[1] != 0xff {
                    self.latch_display();
                }
            }
            0..=3 if self.control[a / 2] & 4 == 0 => self.direction[a / 2] = val,
            0 => {
                let prev = self.port[0];
                self.port[0] = val & self.direction[0];
                self.port_a(prev, self.port[0]);
            }
            2 => {
                self.port[1] = val & self.direction[1];
                if self.port[1] != 0xff {
                    self.latch_display();
                }
                if self.control[1] & 0x38 == 0x28 {
                    self.shift = ((self.shift << 1) | u32::from(self.port[1] & 1)) & 0xfffff;
                }
            }
            6..BASE => {
                if let Some(b) = self.ram.get_mut(a) {
                    *b = val;
                }
            }
            _ => {}
        }
    }
}

pub struct Firmware(pub Cpu<Board>);

impl Firmware {
    /// A flat address-ordered ROM window, with the reset vector in its last two bytes.
    pub fn load(image: &[u8], expanded: bool) -> Result<Self, String> {
        if image.len() != 0x4000 {
            return Err("expected 16384 bytes for the $4000–$7fff ROM window".into());
        }
        let mut bus = Board::new(expanded);
        bus.rom.copy_from_slice(image);
        Ok(Self(Cpu::new(bus)))
    }

    /// Original panel test ROM, assembled from the commented byte listing.
    /// Boots, prints a heading, waits, then prints each key's octal position.
    pub fn diagnostic(expanded: bool) -> Self {
        let mut image = vec![0xff; 0x4000];
        let printer = printer_rom();
        image[FONT - BASE..FONT - BASE + printer.len()].copy_from_slice(printer);
        let mut start = vec![
            0x8e, 0x02, 0xff, // LDS #$02ff
            0x86, 0xff, 0x97, 0x00, 0x97, 0x02, // both PIA data directions = output
            0x86, 0x04, 0x97, 0x01, 0x86, 0x3c, 0x97, 0x03, // select data registers
        ];
        for (i, ch) in b"HP 9815A        ".iter().enumerate() {
            start.extend([0x86, *ch, 0x97, 0x58 + i as u8]);
        }
        // Read switches and enter the public driver's "printer on?" entry.
        start.extend([
            0x86, 0x0c, 0x97, 0, 0x96, 4, 0x43, 0x97, 7, 0xbd, 0x60, 0x2d,
        ]);
        // Enable interrupts. WAI pre-stacks a frame; RTI returns to the BRA.
        start.extend([0x0e, 0x3e, 0x20, 0xfd]);
        image[0x800..0x800 + start.len()].copy_from_slice(&start);

        let mut irq = vec![
            0x86, 0x0f, 0x97, 0, 0x96, 4, 0x43, 0x44, 0x44, 0x97,
            0x30, // KCEN, read and decode
            0x7f, 0, 0, // release keyboard select to acknowledge the key
        ];
        for (i, ch) in b"KEY             ".iter().enumerate() {
            irq.extend([0x86, *ch, 0x97, 0x58 + i as u8]);
        }
        irq.extend([
            0x96, 0x30, 0x44, 0x44, 0x44, 0x8b, 0x30, 0x97, 0x5c, // high octal digit
            0x96, 0x30, 0x84, 7, 0x8b, 0x30, 0x97, 0x5d, // low octal digit
            0x86, 0x0c, 0x97, 0, 0x96, 4, 0x43, 0x97, 7, 0xbd, 0x60, 0x2d, // print
            0x86, 0xfe, 0x97, 0, // DEN, position 15
            0x96, 0x30, 0x84, 7, 0x97, 0x35, // store low digit as index low byte
            0x86, 0x4a, 0x97, 0x34, 0xde, 0x34, 0xa6, 0, 0x97, 2,
            0x3b, // load selected segment pattern, output, RTI
        ]);
        image[0x900..0x900 + irq.len()].copy_from_slice(&irq);
        image[0xa00..0xa08].copy_from_slice(&[0x03, 0x9f, 0x25, 0x0d, 0x99, 0x49, 0x41, 0x1f]);
        image[0x3ff8..0x3ffa].copy_from_slice(&0x4900u16.to_be_bytes());
        image[0x3ffe..].copy_from_slice(&0x4800u16.to_be_bytes());
        Self::load(&image, expanded).unwrap()
    }

    pub fn run(&mut self, limit: usize) -> Result<(), String> {
        self.run_until(u64::MAX, limit)
    }

    pub fn run_until(&mut self, cycle_target: u64, instruction_limit: usize) -> Result<(), String> {
        for _ in 0..instruction_limit {
            if self.0.cycles >= cycle_target {
                break;
            }
            let before = self.0.cycles;
            if self.0.memory.key.is_some() {
                self.0.irq();
            }
            if self.0.halt || self.0.cycles >= cycle_target {
                break;
            }
            self.0.step();
            let board = &mut self.0.memory;
            if board.port[0] & 15 == 14 {
                board.display_idle = 0;
            } else {
                board.display_idle += self.0.cycles - before;
            }
            if self.0.memory.overflow {
                return Err("firmware paper roll limit reached".into());
            }
        }
        Ok(())
    }
}

// Character bytes used internally by the patent printer routine (including
// several HP-specific replacements at otherwise ordinary ASCII positions).
pub(crate) fn printer_code(c: char) -> Result<u8, String> {
    match c {
        'A'..='Z'
        | '0'..='9'
        | ' '
        | '#'
        | '$'
        | '%'
        | '&'
        | '\''
        | '('
        | ')'
        | '*'
        | '+'
        | ','
        | '-'
        | '.'
        | '/'
        | ':'
        | '<'
        | '='
        | '>'
        | '?'
        | '@' => Ok(c as u8),
        '↔' => Ok(0x21),
        'e' => Ok(0x22),
        '≥' => Ok(0x3b),
        '÷' => Ok(0x5b),
        '→' => Ok(0x5c),
        'π' => Ok(0x5d),
        '↑' => Ok(0x5e),
        '↓' => Ok(0x5f),
        'Ö' => Ok(0x60),
        'Ü' => Ok(0x61),
        'Ä' => Ok(0x62),
        'Ñ' => Ok(0x67),
        'α' => Ok(0x68),
        _ => Err(format!("no verified printer encoding for {c}")),
    }
}

pub struct PrintedRow {
    pub dots: Vec<[u8; 16]>,
    pub feeds: Vec<u64>,
    pub cycles: u64,
}

pub fn print_row(text: &str) -> Result<Vec<[u8; 16]>, String> {
    Ok(trace_row(text)?.dots)
}

pub fn trace_row(text: &str) -> Result<PrintedRow, String> {
    if text.chars().count() > 16 {
        return Err("printer width exceeded".into());
    }
    let mut bus = Board::new(true);
    let data = printer_rom();
    bus.rom[FONT - BASE..FONT - BASE + data.len()].copy_from_slice(data);
    bus.ram[0x58..0x68].fill(b' ');
    for (i, c) in text.chars().enumerate() {
        bus.ram[0x58 + i] = printer_code(c)?;
    }
    // Call the driver with a configured PIA and a synthetic caller's RTS address.
    bus.direction = [255; 2];
    bus.control = [4, 0x3c];
    bus.ram[0x100..0x102].copy_from_slice(&RETURN.to_be_bytes());
    let mut cpu = Cpu::new(bus);
    cpu.reset = false;
    cpu.reg.pc = DRIVER as u16;
    cpu.reg.sp = 0xff;
    let mut feeds = Vec::new();
    for _ in 0..1_000_000 {
        cpu.step();
        if feeds.len() < cpu.memory.raster.len() {
            feeds.push(cpu.cycles);
        }
        if cpu.reg.pc == RETURN {
            return Ok(PrintedRow {
                dots: cpu.memory.raster,
                cycles: cpu.cycles,
                feeds,
            });
        }
        if cpu.halt {
            return Err(format!("printer CPU halted at ${:04X}", cpu.reg.pc));
        }
    }
    Err("printer firmware did not return".into())
}
