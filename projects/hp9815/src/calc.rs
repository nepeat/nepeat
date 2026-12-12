use crate::program::{Key, Op, Program, Test};

const PAPER_LIMIT: usize = 16384;

#[derive(Default)]
pub struct Paper {
    pub rows: Vec<String>,
    buffer: String,
}

impl Paper {
    fn newline(&mut self) -> Result<(), String> {
        if self.rows.len() >= PAPER_LIMIT {
            return Err("paper roll limit reached".into());
        }
        self.rows.push(std::mem::take(&mut self.buffer));
        Ok(())
    }

    fn text(&mut self, s: &str) -> Result<(), String> {
        for c in s.chars() {
            self.buffer.push(c);
            if self.buffer.chars().count() == 16 {
                self.newline()?;
            }
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<(), String> {
        if !self.buffer.is_empty() {
            self.newline()?;
        }
        Ok(())
    }
}

pub struct Calculator {
    pub program: Program,
    pub pc: usize,
    pub stack: [f64; 4],
    registers: [f64; 10],
    last_x: f64,
    lift: bool,
    pub decimals: u8,
    calls: Vec<usize>,
    loops: Vec<(usize, usize)>,
    pub paper: Paper,
    pub ended: bool,
    pub fault: Option<String>,
}

impl Calculator {
    pub fn new(program: Program) -> Self {
        Self {
            program,
            pc: 0,
            stack: [0.; 4],
            registers: [0.; 10],
            last_x: 0.,
            lift: false,
            decimals: 2,
            calls: vec![],
            loops: vec![],
            paper: Paper::default(),
            ended: false,
            fault: None,
        }
    }

    fn lift(&mut self) {
        self.stack.copy_within(0..3, 1);
    }

    fn enter_value(&mut self, n: f64) {
        if self.lift {
            self.lift();
        }
        self.stack[0] = n;
        self.lift = true;
    }

    pub fn formatted(&self) -> String {
        let x = self.stack[0];
        let s = format!("{:.*}", self.decimals as usize, x);
        if s.len() > 16 {
            format!("{:.8E}", x)
        } else {
            s
        }
    }

    fn key(&mut self, key: Key) -> Result<(), String> {
        use Key::*;
        let [x, y, z, t] = self.stack;
        match key {
            Add | Sub | Mul | Div | Int | Sqrt | Inv | Square | Abs | Sin | Cos | Tan | Ln
            | Log | Pow | Exp | Asin | Acos | Atan | Pow10 => {
                let result = match key {
                    Add => y + x,
                    Sub => y - x,
                    Mul => y * x,
                    Div => y / x,
                    Int => x.trunc(),
                    Sqrt => x.sqrt(),
                    Inv => 1. / x,
                    Square => x * x,
                    Abs => x.abs(),
                    Sin => x.to_radians().sin(),
                    Cos => x.to_radians().cos(),
                    Tan => x.to_radians().tan(),
                    Asin => x.asin().to_degrees(),
                    Acos => x.acos().to_degrees(),
                    Atan => x.atan().to_degrees(),
                    Pow10 => 10f64.powf(x),
                    Ln => x.ln(),
                    Log => x.log10(),
                    Pow => y.powf(x),
                    Exp => x.exp(),
                    _ => unreachable!(),
                };
                if !result.is_finite() || result.abs() >= 1e100 {
                    return Err("arithmetic domain or range error".into());
                }
                self.last_x = x;
                if matches!(key, Add | Sub | Mul | Div | Pow) {
                    self.stack = [result, z, t, t];
                } else {
                    self.stack[0] = result;
                }
            }
            Enter => {
                self.lift();
                self.lift = false;
                return Ok(());
            }
            ClearX | Clear => {
                if matches!(key, Clear) {
                    self.stack = [0.; 4]
                } else {
                    self.stack[0] = 0.;
                }
                self.lift = false;
                return Ok(());
            }
            Sign => self.stack[0] = -x,
            LastX => self.enter_value(self.last_x),
            Pi => self.enter_value(std::f64::consts::PI),
            Swap => self.stack.swap(0, 1),
            Down => self.stack.rotate_left(1),
            Up => self.stack.rotate_right(1),
            Print => {
                let s = self.formatted();
                self.paper.text(&format!("{s:>16}"))?;
                self.paper.flush()?;
            }
            Return => self.pc = self.calls.pop().ok_or("RETURN without GOSUB")?,
        }
        self.lift = true;
        Ok(())
    }

    fn execute(&mut self, op: Op) -> Result<(), String> {
        match op {
            Op::Value(n) => self.enter_value(n),
            Op::Key(k) => self.key(k)?,
            Op::Store(r) => {
                self.registers[r] = self.stack[0];
                self.lift = true;
            }
            Op::Recall(r) => self.enter_value(self.registers[r]),
            Op::Fix(n) => self.decimals = n,
            Op::Compare(t) => {
                let [x, y, _, _] = self.stack;
                if !match t {
                    Test::Equal => x == y,
                    Test::Less => x < y,
                    Test::GreaterEqual => x >= y,
                } {
                    // A complete ALPHA message is a single logical instruction.
                    if matches!(
                        self.program.lines.get(self.pc).map(|l| &l.op),
                        Some(Op::Alpha(_))
                    ) {
                        while self.pc < self.program.lines.len() {
                            self.pc += 1;
                            if matches!(self.program.lines[self.pc - 1].op, Op::Flush) {
                                break;
                            }
                        }
                    } else {
                        self.pc += 1;
                    }
                }
            }
            Op::Label => {}
            Op::Jump(p) => self.pc = p,
            Op::Call(p) => {
                if self.calls.len() >= 7 {
                    return Err("subroutine nesting limit".into());
                }
                self.calls.push(self.pc);
                self.pc = p;
            }
            Op::For(r) => {
                if self.loops.len() >= 3 || self.loops.iter().any(|(v, _)| *v == r) {
                    return Err("invalid FOR nesting".into());
                }
                self.loops.push((r, self.pc));
            }
            Op::Next(r) => {
                let &(active, start) = self.loops.last().ok_or("NEXT without FOR")?;
                if active != r {
                    return Err("NEXT register does not match FOR".into());
                }
                let delta = if r == 2 { self.registers[3] } else { 1. };
                self.registers[r] += delta;
                let now = self.registers[r];
                let end = self.registers[r + 5];
                if delta == 0. || (delta > 0. && now <= end) || (delta < 0. && now >= end) {
                    self.pc = start;
                } else {
                    self.loops.pop();
                }
            }
            Op::Alpha(text) => self.paper.text(&text)?,
            Op::Newline => self.paper.newline()?,
            Op::Flush => self.paper.flush()?,
            Op::End => {
                self.paper.flush()?;
                self.ended = true;
                self.calls.clear();
                self.loops.clear();
            }
        }
        Ok(())
    }

    pub fn manual(&mut self, source: &str) -> Result<(), String> {
        let program = Program::parse(&format!("{source}\nEND"), 2008)?;
        for line in &program.lines[..program.lines.len() - 1] {
            match &line.op {
                Op::Value(_)
                | Op::Key(_)
                | Op::Fix(_)
                | Op::Recall(_)
                | Op::Store(_)
                | Op::Alpha(_)
                | Op::Newline
                | Op::Flush => self.execute(line.op.clone())?,
                _ => return Err("program control requires RUN mode".into()),
            }
        }
        Ok(())
    }

    pub fn run(&mut self, limit: usize) -> Result<(), String> {
        if let Some(error) = &self.fault {
            return Err(error.clone());
        }
        for _ in 0..limit {
            if self.ended {
                break;
            }
            let Some(line) = self.program.lines.get(self.pc) else {
                let e = "execution past end of program".to_owned();
                self.fault = Some(e.clone());
                return Err(e);
            };
            let addr = line.address;
            let op = line.op.clone();
            self.pc += 1;
            if let Err(e) = self.execute(op) {
                self.pc -= 1;
                let msg = format!("step {addr:04}: {e}");
                self.fault = Some(msg.clone());
                return Err(msg);
            }
        }
        Ok(())
    }
}
