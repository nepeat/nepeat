use crate::{board, calc::Calculator, program::Program};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;

#[derive(Default)]
struct Session {
    input: Vec<u8>,
    result: Vec<u8>,
    calc: Option<Calculator>,
    rom: Option<board::Firmware>,
    sent: usize,
    cache: HashMap<String, board::PrintedRow>,
    target_cycles: u64,
    line_cycles: u64,
    scan: usize,
    printer_off: bool,
    paper_out: bool,
}
thread_local! { static SESSION:RefCell<Session>=RefCell::new(Session::default()); }

// The browser writes one bounded request into the module's own input buffer,
// then reads a UTF-8 JSON reply before the next call. No allocator ownership crosses the ABI.
#[no_mangle]
pub extern "C" fn prepare(n: usize) -> *mut u8 {
    if n > 262144 {
        return std::ptr::null_mut();
    }
    SESSION.with_borrow_mut(|s| {
        s.input.resize(n, 0);
        s.input.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn reply_len() -> usize {
    SESSION.with_borrow(|s| s.result.len())
}
#[no_mangle]
pub extern "C" fn dispatch(action: u32, arg: usize) -> *const u8 {
    SESSION.with_borrow_mut(|s| {
        let v = s
            .command(action, arg)
            .unwrap_or_else(|e| json!({"error":e}));
        s.result = serde_json::to_vec(&v).unwrap();
        s.result.as_ptr()
    })
}

impl Session {
    fn command(&mut self, action: u32, arg: usize) -> Result<Value, String> {
        let text =
            || std::str::from_utf8(&self.input).map_err(|_| "invalid text encoding".to_owned());
        let mut dots = vec![];
        let mut printed = vec![];
        match action {
            // Load or reload a program. Atomic parse keeps the running program on failure.
            0 => {
                let p = Program::parse(text()?, arg)?;
                self.calc = Some(Calculator::new(p));
                self.rom = None;
                self.sent = 0;
                self.scan = 0;
                self.target_cycles = 0;
                self.line_cycles = 0;
                self.cache.clear();
            }
            // Advance a running machine, or just finish a manual print (9).
            8 | 9 => {
                let mut elapsed = arg.min(100_000) as u64;
                if let Some(rom) = &mut self.rom {
                    self.target_cycles += elapsed;
                    rom.run_until(self.target_cycles, usize::MAX)?;
                    if rom.0.halt {
                        self.target_cycles = rom.0.cycles;
                    }
                } else {
                    let c = self.calc.as_mut().ok_or("load a program first")?;
                    // Bound compute-only keystroke programs per animation frame.
                    // Their original interpreter/math ROM timings are unavailable.
                    for _ in 0..1024 {
                        if let Some(line) = c.paper.rows.get(self.sent) {
                            if self.printer_off && self.line_cycles == 0 {
                                self.sent += 1;
                                continue;
                            }
                            if self.paper_out {
                                break;
                            }
                            if !self.cache.contains_key(line) {
                                if self.cache.len() >= 256 {
                                    self.cache.clear();
                                }
                                self.cache.insert(line.clone(), board::trace_row(line)?);
                            }
                            let row = &self.cache[line];
                            let advance = elapsed.min(row.cycles - self.line_cycles);
                            elapsed -= advance;
                            self.line_cycles += advance;
                            while self.scan < row.feeds.len()
                                && row.feeds[self.scan] <= self.line_cycles
                            {
                                dots.push(row.dots[self.scan]);
                                self.scan += 1;
                            }
                            if self.line_cycles < row.cycles {
                                break;
                            }
                            printed.push(line.clone());
                            self.scan = 0;
                            self.line_cycles = 0;
                            self.sent += 1;
                        } else if action == 8 && !c.ended && elapsed > 0 {
                            c.run(1)?;
                        } else {
                            break;
                        }
                    }
                }
            }
            1 => {
                if let Some(rom) = &mut self.rom {
                    rom.run(arg.min(100_000))?;
                    self.target_cycles = rom.0.cycles;
                } else {
                    self.calc
                        .as_mut()
                        .ok_or("load a program first")?
                        .run(arg.min(1024))?;
                }
            }
            2 => {
                let source = text()?;
                self.calc
                    .as_mut()
                    .ok_or("keys require keystroke mode")?
                    .manual(source)?;
            }
            3 => {
                let rom = board::Firmware::load(&self.input, arg == 2008)?;
                self.rom = Some(rom);
                self.calc = None;
                self.sent = 0;
                self.scan = 0;
                self.target_cycles = 0;
                self.line_cycles = 0;
                self.cache.clear();
            }
            4 => {
                return Ok(
                    json!({"source":match arg {0=>crate::FIZZBUZZ,1=>crate::EMMA,_=>include_str!("../examples/emma-expanded.txt")}}),
                )
            }
            5 | 10 | 11 => {
                let rom = self.rom.as_mut().ok_or("raw key codes require ROM mode")?;
                let key = u8::try_from(arg).map_err(|_| "bad key")?;
                match action {
                    5 => rom.0.memory.press(key)?,
                    10 => rom.0.memory.key_down(key)?,
                    _ => rom.0.memory.key_up(key)?,
                }
                if rom.0.memory.key_pending() {
                    rom.0.irq();
                }
            }
            6 => {
                self.printer_off = arg & 1 == 0;
                self.paper_out = arg & 4 != 0;
                if let Some(f) = &mut self.rom {
                    f.0.memory.paper_present = !self.paper_out;
                    f.0.memory.printer_on = arg & 1 != 0;
                    f.0.memory.program_mode = arg & 2 != 0;
                }
            }
            7 | 13 => {
                self.rom = Some(if action == 13 {
                    crate::bitmap::emma()?
                } else {
                    board::Firmware::diagnostic(arg == 2008)
                });
                self.calc = None;
                self.sent = 0;
                self.scan = 0;
                self.target_cycles = 0;
                self.line_cycles = 0;
                self.cache.clear();
            }
            12 => {
                if self.paper_out {
                    return Err("OUT OF PAPER".into());
                }
                if let Some(rom) = &mut self.rom {
                    rom.0.memory.manual_feed()?;
                } else {
                    dots.extend([[0; 16]; 10]);
                    printed.push(String::new());
                }
            }
            _ => return Err("unknown emulator operation".into()),
        }
        if let Some(f) = &self.rom {
            let cpu = &f.0;
            let dots = &cpu.memory.raster[self.sent..];
            self.sent += dots.len();
            return Ok(
                json!({"display":format!("{:04X}",cpu.reg.pc),"pc":cpu.reg.pc,"ended":cpu.halt,
                "cycles":cpu.cycles,"pending":false,"segments":cpu.memory.visible_segments(),"dots":dots,"rows":[],"mode":"MC6800","error":cpu.error}),
            );
        }
        let c = self.calc.as_ref().unwrap();
        let pending = self.sent < c.paper.rows.len();
        Ok(
            json!({"display":c.formatted(),"pc":c.program.lines.get(c.pc).map(|l|l.address).unwrap_or(c.program.size),
            "ended":c.ended && !pending,"pending":pending,"outOfPaper":pending && self.paper_out && !self.printer_off,"used":c.program.size,"rows":printed,"dots":dots,"mode":"keys"}),
        )
    }
}
