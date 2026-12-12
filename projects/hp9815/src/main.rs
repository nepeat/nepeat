use hp9815::cpu::CLOCK_HZ;
use hp9815::{
    board::{trace_row, Firmware},
    calc::Calculator,
    program::Program,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn pace(start: Instant, cycles: u64, fast: bool) {
    if !fast {
        let deadline = Duration::from_secs_f64(cycles as f64 / CLOCK_HZ as f64);
        std::thread::sleep(deadline.saturating_sub(start.elapsed()));
    }
}

fn run_firmware(machine: &mut Firmware, limit: usize, fast: bool) -> Result<(), String> {
    let start = Instant::now();
    let cycles = machine.0.cycles;
    let mut left = limit;
    while left > 0 {
        let slice = left.min(2048);
        machine.run(slice)?;
        pace(start, machine.0.cycles - cycles, fast);
        if machine.0.halt {
            break;
        }
        left -= slice;
    }
    Ok(())
}

use std::{
    env, fs,
    io::{self, Read, Write},
};

fn main() {
    if let Err(e) = run() {
        eprintln!("hp9815: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let Some(input) = args.next() else {
        return Err("use fizzbuzz, emma, FILE, - (stdin), or rom FILE; see --help".into());
    };
    if input == "--help" || input == "-h" {
        println!("hp9815 fizzbuzz|emma|emma-dots|FILE|- [--expanded] [--paper OUTPUT.pbm] [--fast] [--no-paper]\nhp9815 diagnostic [--key OCTAL] [--paper OUTPUT.pbm] [--fast] [--no-paper]\nhp9815 rom IMAGE [--steps N] [--expanded] [--paper OUTPUT.pbm] [--fast] [--no-paper]");
        return Ok(());
    }
    let rom = if input == "rom" {
        Some(args.next().ok_or("expected ROM filename")?)
    } else {
        None
    };
    let mut budget = 472;
    let mut output = None;
    let mut limit = if input == "emma-dots" {
        12_000_000
    } else {
        1_000_000
    };
    let mut key = None;
    let mut fast = false;
    let mut paper_present = true;
    while let Some(s) = args.next() {
        match s.as_str() {
            "--no-paper" => paper_present = false,
            "--fast" => fast = true,
            "--key" => {
                key = Some(
                    u8::from_str_radix(&args.next().ok_or("expected octal key code")?, 8)
                        .map_err(|_| "bad octal code")?,
                )
            }
            "--expanded" => budget = 2008,
            "--paper" => output = Some(args.next().ok_or("expected PBM filename")?),
            "--steps" => {
                limit = args
                    .next()
                    .ok_or("expected step limit")?
                    .parse()
                    .map_err(|_| "invalid step limit")?
            }
            _ => return Err(format!("unknown option {s}")),
        }
    }
    let raster = if matches!(input.as_str(), "diagnostic" | "emma-dots") || rom.is_some() {
        let mut cpu = if let Some(path) = rom {
            Firmware::load(&fs::read(path).map_err(|e| e.to_string())?, budget == 2008)?
        } else if input == "emma-dots" {
            hp9815::bitmap::emma()?
        } else {
            Firmware::diagnostic(budget == 2008)
        };
        cpu.0.memory.paper_present = paper_present;
        run_firmware(&mut cpu, limit, fast)?;
        if let Some(k) = key {
            cpu.0.memory.press(k)?;
            run_firmware(&mut cpu, limit, fast)?;
        }
        if let Some(err) = cpu.0.error {
            return Err(err);
        }
        let c = cpu.0;
        eprintln!(
            "PC={:04X} A={:02X} B={:02X} X={:04X} SP={:04X} instructions={} cycles={} halted={}",
            c.reg.pc, c.reg.a, c.reg.b, c.reg.ix, c.reg.sp, c.instructions, c.cycles, c.halt
        );
        c.memory.raster
    } else {
        if key.is_some() {
            return Err("--key requires ROM or diagnostic mode".into());
        }
        let source = match input.as_str() {
            "fizzbuzz" => hp9815::FIZZBUZZ.into(),
            "emma" => hp9815::EMMA.into(),
            "-" => {
                let mut s = String::new();
                io::stdin()
                    .read_to_string(&mut s)
                    .map_err(|e| e.to_string())?;
                s
            }
            path => fs::read_to_string(path).map_err(|e| e.to_string())?,
        };
        let mut c = Calculator::new(Program::parse(&source, budget)?);
        let mut paper = io::BufWriter::new(io::stdout().lock());
        let mut cache = HashMap::new();
        let mut raster = vec![];
        let mut printed = 0;
        let mut cycles = 0;
        let start = Instant::now();
        for _ in 0..limit {
            c.run(1)?;
            for line in &c.paper.rows[printed..] {
                if !paper_present {
                    return Err("OUT OF PAPER".into());
                }
                if !fast || output.is_some() {
                    if !cache.contains_key(line) {
                        if cache.len() >= 256 {
                            cache.clear();
                        }
                        cache.insert(line.clone(), trace_row(line)?);
                    }
                    let row = &cache[line];
                    cycles += row.cycles;
                    pace(start, cycles, fast);
                    if output.is_some() {
                        raster.extend_from_slice(&row.dots);
                    }
                }
                writeln!(paper, "{line}").map_err(|e| e.to_string())?;
                paper.flush().map_err(|e| e.to_string())?;
            }
            printed = c.paper.rows.len();
            if c.ended {
                break;
            }
        }
        if !c.ended {
            return Err("instruction budget exhausted before END".into());
        }
        raster
    };
    if let Some(path) = output {
        if raster.is_empty() {
            return Err("no printed rows to export".into());
        }
        fs::write(path, hp9815::pbm(&raster)).map_err(|e| e.to_string())?;
    }
    Ok(())
}
