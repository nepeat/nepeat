use std::collections::HashMap;

#[derive(Clone, Debug)]
pub enum Op {
    Value(f64),
    Key(Key),
    Store(usize),
    Recall(usize),
    Fix(u8),
    Compare(Test),
    Label,
    Jump(usize),
    Call(usize),
    For(usize),
    Next(usize),
    Alpha(String),
    Newline,
    Flush,
    End,
}

#[derive(Clone, Copy, Debug)]
pub enum Test {
    Less,
    Equal,
    GreaterEqual,
}

#[derive(Clone, Copy, Debug)]
pub enum Key {
    Enter,
    Add,
    Sub,
    Mul,
    Div,
    Int,
    Sign,
    ClearX,
    Clear,
    LastX,
    Swap,
    Down,
    Up,
    Print,
    Return,
    Sqrt,
    Square,
    Inv,
    Abs,
    Sin,
    Cos,
    Tan,
    Asin,
    Acos,
    Atan,
    Ln,
    Log,
    Pi,
    Pow,
    Exp,
    Pow10,
}

#[derive(Debug)]
pub struct Line {
    pub op: Op,
    pub address: usize,
}

#[derive(Debug)]
pub struct Program {
    pub lines: Vec<Line>,
    pub size: usize,
}

fn register(s: &str) -> Result<usize, String> {
    if let [b'A'..=b'J'] = s.as_bytes() {
        Ok((s.as_bytes()[0] - b'A') as usize)
    } else {
        Err(format!("expected register A–J, got {s}"))
    }
}

fn printable(s: &str) -> Result<(), String> {
    for c in s.chars() {
        crate::board::printer_code(c)?;
    }
    Ok(())
}

impl Program {
    fn push(&mut self, op: Op, cost: usize, budget: usize) -> Result<(), String> {
        if self.size + cost > budget {
            return Err(format!("program exceeds {budget} steps"));
        }
        self.lines.push(Line {
            op,
            address: self.size,
        });
        self.size += cost;
        Ok(())
    }

    pub fn parse(source: &str, budget: usize) -> Result<Self, String> {
        if !matches!(budget, 472 | 2008) {
            return Err("select 472 or 2008 steps".into());
        }
        if source.trim_start().starts_with("HP 9815A ") {
            return Self::portrait(source, budget);
        }
        let mut p = Self {
            lines: vec![],
            size: 0,
        };
        let mut labels = HashMap::new();
        let mut branches = vec![];
        for (i, text) in source.lines().enumerate() {
            let text = text.trim();
            if text.is_empty() || text.starts_with('#') {
                continue;
            }
            let result = (|| {
                if let Some(body) = text
                    .strip_prefix("ALPHA \"")
                    .and_then(|s| s.strip_suffix('"'))
                {
                    printable(body)?;
                    p.push(Op::Alpha(body.into()), 2 + body.chars().count(), budget)?;
                    return p.push(Op::Flush, 1, budget);
                }
                let mut words = text.split_whitespace();
                let cmd = words.next().unwrap();
                let arg = words.next();
                if words.next().is_some() {
                    return Err("too many operands".into());
                }
                use Key::*;
                let (op, cost) = match (cmd, arg) {
                    ("STO", Some(r)) => (Op::Store(register(r)?), 1),
                    ("RCL", Some(r)) => (Op::Recall(register(r)?), 1),
                    ("FOR" | "NEXT", Some(r @ ("A" | "B" | "C"))) => {
                        let r = register(r)?;
                        (
                            if cmd == "FOR" {
                                Op::For(r)
                            } else {
                                Op::Next(r)
                            },
                            1,
                        )
                    }
                    ("FIX", Some(n)) => (
                        Op::Fix(
                            n.parse::<u8>()
                                .ok()
                                .filter(|v| *v <= 9)
                                .ok_or("expected FIX 0–9")?,
                        ),
                        1,
                    ),
                    ("IF", Some(test)) => (
                        Op::Compare(match test {
                            "X=Y" => Test::Equal,
                            "X<Y" => Test::Less,
                            "X>=Y" => Test::GreaterEqual,
                            _ => return Err("expected X=Y, X<Y or X>=Y".into()),
                        }),
                        1,
                    ),
                    ("LBL", Some(name)) => {
                        if labels.insert(name, p.lines.len()).is_some() {
                            return Err(format!("duplicate label {name}"));
                        }
                        (Op::Label, 2)
                    }
                    ("GOTO" | "GOSUB", Some(name)) => {
                        branches.push((p.lines.len(), name, cmd == "GOSUB", i + 1));
                        (Op::Label, 2)
                    }
                    (_, None) => {
                        let key = match cmd {
                            "ENTER" => Enter,
                            "+" => Add,
                            "-" => Sub,
                            "*" => Mul,
                            "/" => Div,
                            "INT" => Int,
                            "CHS" => Sign,
                            "CLX" => ClearX,
                            "CLEAR" => Clear,
                            "LASTX" => LastX,
                            "X<>Y" => Swap,
                            "RDN" => Down,
                            "RUP" => Up,
                            "PRINT" => Print,
                            "RTN" => Return,
                            "SQRT" => Sqrt,
                            "X^2" => Square,
                            "1/X" => Inv,
                            "ABS" => Abs,
                            "SIN" => Sin,
                            "COS" => Cos,
                            "TAN" => Tan,
                            "LN" => Ln,
                            "LOG" => Log,
                            "PI" => Pi,
                            "Y^X" => Pow,
                            "EXP" => Exp,
                            "ASIN" => Asin,
                            "ACOS" => Acos,
                            "ATAN" => Atan,
                            "10^X" => Pow10,
                            "END" => return p.push(Op::End, 1, budget),
                            "SPACE" => return p.push(Op::Newline, 1, budget),
                            _ => {
                                if !cmd
                                    .bytes()
                                    .all(|c| c.is_ascii_digit() || b"-.E+".contains(&c))
                                {
                                    return Err(format!("unknown instruction {cmd}"));
                                }
                                let n = cmd
                                    .parse::<f64>()
                                    .map_err(|_| format!("invalid number {cmd}"))?;
                                if !n.is_finite() || n.abs() >= 1e100 {
                                    return Err("entry out of range".into());
                                }
                                return p.push(Op::Value(n), cmd.len(), budget);
                            }
                        };
                        (Op::Key(key), 1)
                    }
                    _ => return Err(format!("invalid instruction {text}")),
                };
                p.push(op, cost, budget)
            })();
            result.map_err(|e| format!("line {}: {e}", i + 1))?;
        }
        for (pos, name, call, line) in branches {
            let target = *labels
                .get(name)
                .ok_or_else(|| format!("line {line}: unknown label {name}"))?;
            p.lines[pos].op = if call {
                Op::Call(target)
            } else {
                Op::Jump(target)
            };
        }
        if !matches!(p.lines.last().map(|l| &l.op), Some(Op::End)) {
            return Err("program must finish with END".into());
        }
        Ok(p)
    }

    fn portrait(source: &str, budget: usize) -> Result<Self, String> {
        let mut p = Self {
            lines: vec![],
            size: 0,
        };
        let mut lines = source.lines();
        let declared: usize = lines
            .next()
            .and_then(|s| s.split_whitespace().nth(2))
            .and_then(|s| s.parse().ok())
            .ok_or("invalid portrait header")?;
        p.push(Op::Alpha(String::new()), 2, budget)?;
        let mut data = false;
        let mut closed = false;
        for line in lines {
            if let Some(rest) = line.strip_prefix('|') {
                if closed {
                    return Err("portrait data after END".into());
                }
                data = true;
                let (row, action) = rest
                    .split_once('|')
                    .ok_or("missing closing row delimiter")?;
                printable(row)?;
                if row.is_empty() || row.chars().count() > 16 {
                    return Err("invalid portrait row length".into());
                }
                p.push(Op::Alpha(row.into()), row.chars().count(), budget)?;
                match action.trim() {
                    "" => {}
                    "NEW LINE" => p.push(Op::Newline, 1, budget)?,
                    _ => return Err("invalid portrait row action".into()),
                }
            } else if line.starts_with("Press NEW LINE once") && data && !closed {
                p.push(Op::Newline, 1, budget)?;
            } else if line == "Press CALL/ALPHA once to close, then END." && data && !closed {
                p.push(Op::Flush, 1, budget)?;
                p.push(Op::End, 1, budget)?;
                closed = true;
            } else if data && !closed && !line.is_empty() {
                return Err(format!("unexpected portrait instruction: {line}"));
            }
        }
        if !closed || p.size != declared {
            return Err(format!(
                "incomplete portrait: decoded {} of {declared} steps",
                p.size
            ));
        }
        Ok(p)
    }
}
