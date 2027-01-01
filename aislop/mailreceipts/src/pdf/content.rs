//! The operators of a page. What is not understood is skipped, so that one odd byte does not hide the rest of a page.

#[derive(Clone, Debug, PartialEq)]
pub enum Operand {
    Number(f64),
    Name(Vec<u8>),
    Text(Vec<u8>),
    List(Vec<Operand>),
    Other,
}

impl Operand {
    pub fn number(&self) -> f64 {
        if let Self::Number(number) = self { *number } else { 0.0 }
    }

    pub fn name(&self) -> &[u8] {
        if let Self::Name(name) = self { name } else { b"" }
    }
}

pub struct Operators<'a> {
    data: &'a [u8],
    at: usize,
}

/// An operator does not take more than a few operands. More are left over from something broken.
const MOST: usize = 64;

fn blank(byte: u8) -> bool {
    matches!(byte, 0 | b'\t' | b'\n' | 0x0c | b'\r' | b' ')
}

fn special(byte: u8) -> bool {
    blank(byte) || b"()<>[]{}/%".contains(&byte)
}

impl<'a> Operators<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, at: 0 }
    }

    fn here(&self) -> Option<u8> {
        self.data.get(self.at).copied()
    }

    fn word(&mut self) -> &'a [u8] {
        let rest = &self.data[self.at..];
        let end = rest.iter().position(|&byte| special(byte)).unwrap_or(rest.len());
        self.at += end;
        &rest[..end]
    }

    /// A string in round brackets, with its escapes.
    fn text(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        let mut depth = 1;
        while let Some(byte) = self.here() {
            self.at += 1;
            match byte {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                b'\\' => {
                    let Some(next) = self.here() else { break };
                    self.at += 1;
                    match next {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'\n' => {}
                        b'\r' => self.at += usize::from(self.here() == Some(b'\n')),
                        b'0'..=b'7' => {
                            let mut code = (next - b'0') as u32;
                            for _ in 0..2 {
                                let Some(digit @ b'0'..=b'7') = self.here() else { break };
                                code = code * 8 + (digit - b'0') as u32;
                                self.at += 1;
                            }
                            out.push(code as u8);
                        }
                        other => out.push(other),
                    }
                    continue;
                }
                _ => {}
            }
            out.push(byte);
        }
        out
    }

    fn hex(&mut self) -> Vec<u8> {
        let mut digits = Vec::new();
        while let Some(byte) = self.here() {
            self.at += 1;
            if byte == b'>' {
                break;
            }
            digits.extend((byte as char).to_digit(16).map(|digit| digit as u8));
        }
        digits
            .chunks(2)
            .map(|pair| pair[0] << 4 | pair.get(1).copied().unwrap_or(0))
            .collect()
    }

    /// The next operand, or the name of an operator.
    fn token(&mut self, depth: usize) -> Option<Result<Operand, &'a [u8]>> {
        loop {
            let byte = self.here()?;
            self.at += 1;
            return Some(Ok(match byte {
                byte if blank(byte) => continue,
                b'%' => {
                    while self.here().is_some_and(|byte| !matches!(byte, b'\n' | b'\r')) {
                        self.at += 1;
                    }
                    continue;
                }
                b'(' => Operand::Text(self.text()),
                b'<' if self.here() == Some(b'<') => {
                    self.at += 1;
                    self.list(b'>', depth);
                    self.at += usize::from(self.here() == Some(b'>'));
                    Operand::Other
                }
                b'<' => Operand::Text(self.hex()),
                b'[' => Operand::List(self.list(b']', depth)),
                b'/' => Operand::Name(self.word().to_vec()),
                b')' | b'>' | b']' | b'{' | b'}' => continue,
                _ => {
                    self.at -= 1;
                    let word = self.word();
                    if !matches!(word[0], b'0'..=b'9' | b'+' | b'-' | b'.') {
                        return Some(Err(word));
                    }
                    // "--5" and "0.-5" come from programs that round badly.
                    let text = String::from_utf8_lossy(word);
                    let text = text.trim_start_matches(['-', '+']);
                    let sign = if word[0] == b'-' { -1.0 } else { 1.0 };
                    let end = text
                        .find(|c: char| !c.is_ascii_digit() && c != '.')
                        .unwrap_or(text.len());
                    Operand::Number(sign * text[..end].parse().unwrap_or(0.0))
                }
            }));
        }
    }

    fn list(&mut self, end: u8, depth: usize) -> Vec<Operand> {
        let mut out = Vec::new();
        loop {
            while self.here().is_some_and(blank) {
                self.at += 1;
            }
            if self.here().is_none_or(|byte| byte == end) {
                self.at += 1;
                return out;
            }
            if depth > 20 {
                self.at = self.data.len();
                return out;
            }
            if let Some(Ok(operand)) = self.token(depth + 1) {
                out.push(operand);
            }
        }
    }

    /// Goes to the end of a picture that stands between the operators.
    fn picture(&mut self) {
        let rest = &self.data[self.at..];
        let end = memchr::memmem::find_iter(rest, b"EI").find(|&at| {
            let open = at.checked_sub(1).is_some_and(|before| blank(rest[before]));
            open && rest.get(at + 2).is_none_or(|&after| blank(after))
        });
        self.at += end.map_or(rest.len(), |at| at + 2);
    }
}

impl<'a> Iterator for Operators<'a> {
    type Item = (&'a [u8], Vec<Operand>);

    fn next(&mut self) -> Option<Self::Item> {
        let mut operands = Vec::new();
        loop {
            match self.token(0)? {
                Ok(operand) => {
                    if operands.len() == MOST {
                        operands.clear();
                    }
                    operands.push(operand);
                }
                Err(b"ID") => {
                    self.picture();
                    operands.clear();
                }
                Err(operator) => return Some((operator, operands)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_bytes_do_not_hide_the_rest() {
        let page = b"BT /F1 12 Tf (a\\(b\\)\\101\\\nc(d)) Tj ET ) } BI /W 1 ID \x00EI\xff EI [(x) -12.5 <4 1>] TJ\n0.-5 --7 Td % (no) Tj\n<</A [1 2]>> BDC (e) '";
        let found: Vec<_> = Operators::new(page).collect();
        let names: Vec<_> = found.iter().map(|(name, _)| String::from_utf8_lossy(name)).collect();
        assert_eq!(names, ["BT", "Tf", "Tj", "ET", "BI", "TJ", "Td", "BDC", "'"]);
        assert_eq!(found[2].1, [Operand::Text(b"a(b)Ac(d)".to_vec())]);
        let list = vec![
            Operand::Text(b"x".to_vec()),
            Operand::Number(-12.5),
            Operand::Text(b"A".to_vec()),
        ];
        assert_eq!(found[5].1, [Operand::List(list)]);
        assert_eq!(found[6].1, [Operand::Number(0.0), Operand::Number(-7.0)]);
    }
}
