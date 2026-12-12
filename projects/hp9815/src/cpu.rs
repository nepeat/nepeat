//! Instruction-level MC6800. Reference: Motorola M6800 Programming Reference
//! Manual, M68PRM(D), appendix A. Bus accesses use 16-bit wrapping addresses.
pub const CLOCK_HZ: u64 = 1_000_000;

pub trait MemoryBus {
    fn wait_cycles(&self, _addr: u16) -> u64 {
        0
    }
    fn read(&self, addr: u16) -> u8;
    fn write(&mut self, addr: u16, value: u8);
}
const C: u8 = 1;
const V: u8 = 2;
const Z: u8 = 4;
const N: u8 = 8;
const I: u8 = 16;
const H: u8 = 32;

#[derive(Default)]
pub struct Registers {
    pub a: u8,
    pub b: u8,
    pub ix: u16,
    pub sp: u16,
    pub pc: u16,
}

pub struct Cpu<M> {
    pub reg: Registers,
    pub cc: u8,
    pub memory: M,
    pub reset: bool,
    pub halt: bool,
    pub error: Option<String>,
    pub instructions: u64,
    pub cycles: u64,
}

impl<M: MemoryBus> Cpu<M> {
    pub fn new(memory: M) -> Self {
        Self {
            reg: Default::default(),
            cc: 0xc0 | I,
            memory,
            reset: true,
            halt: false,
            error: None,
            instructions: 0,
            cycles: 0,
        }
    }
    fn read(&mut self, address: u16) -> u8 {
        self.cycles += self.memory.wait_cycles(address);
        self.memory.read(address)
    }
    fn write(&mut self, address: u16, value: u8) {
        self.cycles += self.memory.wait_cycles(address);
        self.memory.write(address, value);
    }
    fn word(&mut self, a: u16) -> u16 {
        u16::from_be_bytes([self.read(a), self.read(a.wrapping_add(1))])
    }
    fn byte(&mut self) -> u8 {
        let v = self.read(self.reg.pc);
        self.reg.pc = self.reg.pc.wrapping_add(1);
        v
    }
    fn fetch_word(&mut self) -> u16 {
        u16::from_be_bytes([self.byte(), self.byte()])
    }
    fn push(&mut self, v: u8) {
        self.write(self.reg.sp, v);
        self.reg.sp = self.reg.sp.wrapping_sub(1);
    }
    fn pop(&mut self) -> u8 {
        self.reg.sp = self.reg.sp.wrapping_add(1);
        self.read(self.reg.sp)
    }
    fn push_word(&mut self, v: u16) {
        self.push(v as u8);
        self.push((v >> 8) as u8);
    }
    fn pop_word(&mut self) -> u16 {
        u16::from_be_bytes([self.pop(), self.pop()])
    }
    fn set(&mut self, f: u8, on: bool) {
        if on {
            self.cc |= f
        } else {
            self.cc &= !f
        }
    }
    fn flag(&self, f: u8) -> bool {
        self.cc & f != 0
    }
    fn nz(&mut self, v: u8) {
        self.set(N, v & 128 != 0);
        self.set(Z, v == 0);
    }
    fn nz16(&mut self, v: u16) {
        self.set(N, v & 0x8000 != 0);
        self.set(Z, v == 0);
    }
    fn logic(&mut self, v: u8) -> u8 {
        self.nz(v);
        self.set(V, false);
        v
    }
    fn add(&mut self, a: u8, b: u8, carry: bool) -> u8 {
        let n = a as u16 + b as u16 + carry as u16;
        let v = n as u8;
        self.nz(v);
        self.set(H, (a & 15) + (b & 15) + carry as u8 > 15);
        self.set(C, n > 255);
        self.set(V, (!(a ^ b) & (a ^ v) & 128) != 0);
        v
    }
    fn sub(&mut self, a: u8, b: u8, carry: bool) -> u8 {
        let v = a.wrapping_sub(b).wrapping_sub(carry as u8);
        self.nz(v);
        self.set(C, (a as u16) < b as u16 + carry as u16);
        self.set(V, ((a ^ b) & (a ^ v) & 128) != 0);
        v
    }
    fn save(&mut self) {
        self.push_word(self.reg.pc);
        self.push_word(self.reg.ix);
        self.push(self.reg.a);
        self.push(self.reg.b);
        self.push(self.cc);
    }
    fn illegal(&mut self, op: u8) {
        self.halt = true;
        self.error = Some(format!(
            "illegal opcode ${op:02X} at ${:04X}",
            self.reg.pc.wrapping_sub(1)
        ));
    }
    fn branch(&mut self, take: bool) {
        let offset = self.byte() as i8;
        if take {
            self.reg.pc = self.reg.pc.wrapping_add_signed(i16::from(offset));
        }
    }
    fn address(&mut self, mode: u8) -> u16 {
        match mode {
            1 => self.byte() as u16,
            2 => self.reg.ix.wrapping_add(self.byte() as u16),
            3 => self.fetch_word(),
            _ => unreachable!(),
        }
    }
    fn unary(&mut self, op: u8, x: u8) -> Option<u8> {
        let f = op & 15;
        let v = match f {
            0 => return Some(self.sub(0, x, false)),
            3 => {
                self.set(C, true);
                return Some(self.logic(!x));
            }
            4 | 6 | 7 => {
                let top = match f {
                    6 if self.flag(C) => 128,
                    7 => x & 128,
                    _ => 0,
                };
                self.set(C, x & 1 != 0);
                (x >> 1) | top
            }
            8 | 9 => {
                let bottom = u8::from(f == 9 && self.flag(C));
                self.set(C, x & 128 != 0);
                (x << 1) | bottom
            }
            10 => {
                let v = x.wrapping_sub(1);
                self.nz(v);
                self.set(V, x == 128);
                return Some(v);
            }
            12 => {
                let v = x.wrapping_add(1);
                self.nz(v);
                self.set(V, x == 127);
                return Some(v);
            }
            13 => {
                self.logic(x);
                self.set(C, false);
                return None;
            }
            15 => {
                self.set(C, false);
                return Some(self.logic(0));
            }
            _ => {
                self.illegal(op);
                return None;
            }
        };
        self.nz(v);
        self.set(V, self.flag(N) != self.flag(C));
        Some(v)
    }
    fn alu(&mut self, op: u8) {
        let mode = (op >> 4) & 3;
        let f = op & 15;
        let b = op >= 0xc0;
        if f == 3 || (b && (f == 12 || f == 13)) || (mode == 0 && (f == 7 || f == 15)) {
            self.illegal(op);
            return;
        }
        if f == 13 {
            let target = if mode == 0 {
                let rel = self.byte() as i8;
                self.reg.pc.wrapping_add_signed(rel.into())
            } else {
                self.address(mode)
            };
            self.push_word(self.reg.pc);
            self.reg.pc = target;
            return;
        }
        let address = if mode == 0 { 0 } else { self.address(mode) };
        if f == 12 || f >= 14 {
            let reg = if b { self.reg.ix } else { self.reg.sp };
            let v = if f == 15 {
                let [hi, lo] = reg.to_be_bytes();
                self.write(address, hi);
                self.write(address.wrapping_add(1), lo);
                reg
            } else if mode == 0 {
                self.fetch_word()
            } else {
                self.word(address)
            };
            if f == 12 {
                // Original 6800 CPX uses the high-byte subtraction for N and V.
                let a = (self.reg.ix >> 8) as u8;
                let b = (v >> 8) as u8;
                let r = a.wrapping_sub(b);
                self.set(N, r & 128 != 0);
                self.set(V, (a ^ b) & (a ^ r) & 128 != 0);
                self.set(Z, self.reg.ix == v);
            } else {
                self.nz16(v);
                self.set(V, false);
                if b {
                    self.reg.ix = v
                } else {
                    self.reg.sp = v
                }
            }
            return;
        }
        let a = if b { self.reg.b } else { self.reg.a };
        if f == 7 {
            self.logic(a);
            self.write(address, a);
            return;
        }
        let m = if mode == 0 {
            self.byte()
        } else {
            self.read(address)
        };
        let v = match f {
            0 => self.sub(a, m, false),
            1 => {
                self.sub(a, m, false);
                return;
            }
            2 => self.sub(a, m, self.flag(C)),
            4 => self.logic(a & m),
            5 => {
                self.logic(a & m);
                return;
            }
            6 => self.logic(m),
            8 => self.logic(a ^ m),
            9 => self.add(a, m, self.flag(C)),
            10 => self.logic(a | m),
            11 => self.add(a, m, false),
            _ => unreachable!(),
        };
        if b {
            self.reg.b = v
        } else {
            self.reg.a = v
        }
    }
    pub fn irq(&mut self) {
        if self.reset || self.flag(I) || self.error.is_some() {
            return;
        }
        self.cycles += if self.halt { 4 } else { 12 };
        if !self.halt {
            self.save();
        } // WAI already stacked the interrupt frame.
        self.halt = false;
        self.cc |= I;
        self.reg.pc = self.word(0xfff8);
    }
    pub fn step(&mut self) {
        if self.halt {
            return;
        }
        if self.reset {
            self.reset = false;
            self.cc |= I;
            self.reg.pc = self.word(0xfffe);
        }
        let op = self.byte();
        self.instructions += 1;
        self.cycles += u64::from(opcode_cycles(op));
        match op {
            1 => {}
            6 => self.cc = self.reg.a | 0xc0,
            7 => self.reg.a = self.cc,
            8 | 9 => {
                self.reg.ix = self.reg.ix.wrapping_add(if op == 8 { 1 } else { u16::MAX });
                self.set(Z, self.reg.ix == 0);
            }
            10..=15 => self.set([V, C, I][((op - 10) / 2) as usize], op % 2 != 0),
            16 | 17 => {
                let v = self.sub(self.reg.a, self.reg.b, false);
                if op == 16 {
                    self.reg.a = v;
                }
            }
            0x16 => self.reg.b = self.logic(self.reg.a),
            0x17 => self.reg.a = self.logic(self.reg.b),
            0x19 => {
                let a = self.reg.a;
                let low = self.flag(H) || a & 15 > 9;
                let high = self.flag(C) || a > 0x99;
                self.reg.a = a
                    .wrapping_add(if low { 6 } else { 0 })
                    .wrapping_add(if high { 0x60 } else { 0 });
                self.nz(self.reg.a);
                self.set(C, high);
            }
            0x1b => self.reg.a = self.add(self.reg.a, self.reg.b, false),
            0x20 | 0x22..=0x2f => {
                let [c, z, v, n] = [C, Z, V, N].map(|f| self.flag(f));
                let cond = match op & 15 {
                    0 => true,
                    2 => !c && !z,
                    3 => c || z,
                    4 => !c,
                    5 => c,
                    6 => !z,
                    7 => z,
                    8 => !v,
                    9 => v,
                    10 => !n,
                    11 => n,
                    12 => n == v,
                    13 => n != v,
                    14 => !z && n == v,
                    15 => z || n != v,
                    _ => unreachable!(),
                };
                self.branch(cond);
            }
            0x30 => self.reg.ix = self.reg.sp.wrapping_add(1),
            0x31 => self.reg.sp = self.reg.sp.wrapping_add(1),
            0x32 => self.reg.a = self.pop(),
            0x33 => self.reg.b = self.pop(),
            0x34 => self.reg.sp = self.reg.sp.wrapping_sub(1),
            0x35 => self.reg.sp = self.reg.ix.wrapping_sub(1),
            0x36 => self.push(self.reg.a),
            0x37 => self.push(self.reg.b),
            0x39 => self.reg.pc = self.pop_word(),
            0x3b => {
                self.cc = self.pop() | 0xc0;
                self.reg.b = self.pop();
                self.reg.a = self.pop();
                self.reg.ix = self.pop_word();
                self.reg.pc = self.pop_word();
            }
            0x3e => {
                self.save();
                self.halt = true
            }
            0x3f => {
                self.save();
                self.cc |= I;
                self.reg.pc = self.word(0xfffa);
            }
            0x40..=0x5f => {
                let b = op >= 0x50;
                if let Some(v) = self.unary(op, if b { self.reg.b } else { self.reg.a }) {
                    if b {
                        self.reg.b = v
                    } else {
                        self.reg.a = v
                    }
                }
            }
            0x60..=0x7f => {
                let addr = self.address(if op < 0x70 { 2 } else { 3 });
                if op & 15 == 14 {
                    self.reg.pc = addr;
                } else {
                    let value = self.read(addr);
                    if let Some(v) = self.unary(op, value) {
                        self.write(addr, v);
                    }
                }
            }
            0x80..=0xff => self.alu(op),
            _ => self.illegal(op),
        }
    }
}

// Motorola MC6800 operation summary, indexed by addressing mode. Unsupported
// opcodes trap in step(). Taken and untaken conditional branches both cost four.
fn opcode_cycles(op: u8) -> u8 {
    match op {
        0x08 | 0x09 | 0x20..=0x37 => 4,
        0x39 => 5,
        0x3b => 10,
        0x3e => 9,
        0x3f => 12,
        0x00..=0x5f => 2,
        0x6e => 4,
        0x7e => 3,
        0x60..=0x6f => 7,
        0x70..=0x7f => 6,
        _ => {
            let mode = usize::from((op >> 4) & 3);
            match op & 15 {
                13 => [8, 6, 8, 9][mode],          // BSR, JSR
                7 | 12 | 14 => [3, 4, 6, 5][mode], // STA, CPX, LDS/LDX
                15 => [4, 5, 7, 6][mode],          // STS/STX
                _ => [2, 3, 5, 4][mode],
            }
        }
    }
}
