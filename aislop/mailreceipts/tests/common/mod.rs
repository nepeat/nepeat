//! Invented mail, and a ledger of its own for each test.
#![allow(dead_code)]

use rusqlite::Connection;
use serde_json::Value;
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

pub const PROGRAM: &str = env!("CARGO_BIN_EXE_mailreceipts");
pub const LINE: &str = "From 1000@xxx Tue Mar 05 10:00:00 +0000 2024\n";
pub const RECEIPT: &str = r#"<html><body><h1>Thanks for your order</h1><script>document.write("SCRIPTED")</script>
<img src="http://tracker.invalid/pixel.png"><table><tr><td>Blue lamp</td><td>$40.00</td></tr>
<tr><td>Subtotal</td><td>$40.00</td></tr><tr><td>Sales tax</td><td>$4.10</td></tr>
<tr><td>Order total:</td><td>$44.10</td></tr></table><p>Order number: LAMP-20441</p></body></html>"#;

/// A one-page PDF with a line of text.
pub fn pdf(text: &str) -> Vec<u8> {
    written(
        &format!("({text})"),
        &["<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>".into()],
    )
}

/// A PDF whose text is numbers of glyphs. Only the table in its font says which letters they are.
pub fn numbered_pdf(text: &str) -> Vec<u8> {
    let codes: String = (1..=text.chars().count()).map(|n| format!("{n:04X}")).collect();
    let letters: String = text
        .chars()
        .zip(1..)
        .map(|(c, n)| format!("<{n:04X}> <{:04X}>\n", c as u32))
        .collect();
    let table = format!(
        "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n{} beginbfchar\n{letters}endbfchar\n",
        text.chars().count()
    );
    written(
        &format!("<{codes}>"),
        &[
            "<</Type/Font/Subtype/Type0/BaseFont/Cut/Encoding/Identity-H/DescendantFonts[6 0 R]/ToUnicode 7 0 R>>".into(),
            "<</Type/Font/Subtype/CIDFontType2/BaseFont/Cut/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 500>>".into(),
            format!("<</Length {}>>stream\n{table}\nendstream", table.len()),
        ],
    )
}

fn written(text: &str, fonts: &[String]) -> Vec<u8> {
    let stream = format!("BT /F1 12 Tf 20 100 Td {text} Tj ET");
    let mut objects = vec![
        "<</Type/Catalog/Pages 2 0 R>>".to_owned(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>".into(),
        format!("<</Length {}>>stream\n{stream}\nendstream", stream.len()),
    ];
    objects.extend_from_slice(fonts);
    let size = objects.len() + 1;
    let mut out = String::from("%PDF-1.4\n");
    let mut table = String::new();
    for (index, body) in objects.iter().enumerate() {
        table += &format!("{:010} 00000 n \n", out.len());
        out += &format!("{} 0 obj{body}\nendobj\n", index + 1);
    }
    let end = format!(
        "xref\n0 {size}\n0000000000 65535 f \n{table}trailer<</Size {size}/Root 1 0 R/ID[(0123456789abcdef)(0123456789abcdef)]>>\n\
         startxref\n{}\n%%EOF",
        out.len()
    );
    (out + &end).into_bytes()
}

/// The same PDF behind a password.
pub fn locked(text: &str, user: &str) -> Vec<u8> {
    use lopdf::{Document, EncryptionState, EncryptionVersion, Permissions};
    let mut document = Document::load_mem(&pdf(text)).unwrap();
    let state = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &document,
        owner_password: "owner",
        user_password: user,
        key_length: 128,
        permissions: Permissions::all(),
    })
    .unwrap();
    document.encrypt(&state).unwrap();
    let mut out = Vec::new();
    document.save_to(&mut out).unwrap();
    out
}

#[derive(Clone)]
pub struct Letter {
    pub subject: String,
    pub html: String,
    pub text: String,
    pub sender: String,
    pub labels: String,
    pub id: String,
    pub date: String,
    pub files: Vec<(String, String, Vec<u8>)>,
    pub headers: String,
}

pub fn letter(subject: &str, html: &str) -> Letter {
    Letter {
        subject: subject.into(),
        html: html.into(),
        text: "See the HTML part.".into(),
        sender: "Lamp Shop <orders@lamps.example>".into(),
        labels: "Inbox".into(),
        id: String::new(),
        date: "Tue, 05 Mar 2024 10:00:00 +0000".into(),
        files: Vec::new(),
        headers: String::new(),
    }
}

impl Letter {
    pub fn text(mut self, text: &str) -> Self {
        self.text = text.into();
        self
    }
    pub fn from(mut self, sender: &str) -> Self {
        self.sender = sender.into();
        self
    }
    pub fn labels(mut self, labels: &str) -> Self {
        self.labels = labels.into();
        self
    }
    pub fn id(mut self, id: &str) -> Self {
        self.id = id.into();
        self
    }
    pub fn date(mut self, date: &str) -> Self {
        self.date = date.into();
        self
    }
    pub fn bulk(mut self) -> Self {
        self.headers += "List-Unsubscribe: <https://x.example>\n";
        self
    }
    pub fn file(mut self, name: &str, kind: &str, data: impl Into<Vec<u8>>) -> Self {
        self.files.push((name.into(), kind.into(), data.into()));
        self
    }

    pub fn bytes(&self) -> Vec<u8> {
        use base64::Engine;
        let mut out = format!(
            "X-Gmail-Labels: {}\nFrom: {}\nSubject: {}\nDate: {}\n{}",
            self.labels, self.sender, self.subject, self.date, self.headers
        );
        if !self.id.is_empty() {
            out += &format!("Message-ID: <{}@mail.example>\n", self.id);
        }
        out += "MIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=\"edge\"\n\n";
        out += &format!("--edge\nContent-Type: text/plain; charset=utf-8\n\n{}\n", self.text);
        if !self.html.is_empty() {
            out += &format!("--edge\nContent-Type: text/html; charset=utf-8\n\n{}\n", self.html);
        }
        for (name, kind, data) in &self.files {
            let data = base64::engine::general_purpose::STANDARD.encode(data);
            out += &format!(
                "--edge\nContent-Type: {kind}\nContent-Disposition: attachment; filename=\"{name}\"\n\
                 Content-Transfer-Encoding: base64\n\n{data}\n"
            );
        }
        (out + "--edge--\n").into_bytes()
    }

    pub fn mail(&self) -> mailreceipts::mail::Mail {
        parse(&self.bytes())
    }
}

pub fn parse(message: &[u8]) -> mailreceipts::mail::Mail {
    mailreceipts::mail::parse(&[LINE.as_bytes(), message].concat())
}

pub fn judge(mail: &mailreceipts::mail::Mail) -> mailreceipts::judge::Verdict {
    mailreceipts::pdf::PROGRAM.get_or_init(|| PROGRAM.into());
    mailreceipts::judge::judge(mail, &mailreceipts::judge::read_files(mail))
}

pub fn mbox(mails: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for (index, mail) in mails.iter().enumerate() {
        out.extend(format!("From {}@xxx Tue Mar 05 10:00:00 +0000 2024\n", 1000 + index).bytes());
        out.extend(mail.trim_ascii_end());
        out.extend(b"\n\n");
    }
    out
}

pub fn tgz(path: &Path, data: &[u8]) {
    let file = std::fs::File::create(path).unwrap();
    let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(file, flate2::Compression::fast()));
    let mut header = tar::Header::new_gnu();
    header.set_size(data.len() as u64);
    header.set_mode(0o600);
    archive
        .append_data(&mut header, "Takeout/Mail/All mail.mbox", data)
        .unwrap();
    archive.into_inner().unwrap().finish().unwrap();
}

/// A ledger folder with the program to work on it.
pub struct Desk {
    folder: tempfile::TempDir,
}

impl Desk {
    pub fn new() -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
        }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.folder.path().join(name)
    }

    pub fn command(&self, arguments: &[&str]) -> Command {
        let mut command = Command::new(PROGRAM);
        command.args(arguments).env("MAILRECEIPTS_HOME", self.path("home"));
        command
    }

    pub fn try_run(&self, arguments: &[&str], input: &str) -> Output {
        finish(self.command(arguments), input)
    }

    pub fn run(&self, arguments: &[&str]) -> Value {
        self.feed(arguments, "")
    }

    pub fn feed(&self, arguments: &[&str], input: &str) -> Value {
        answer(self.try_run(arguments, input))
    }

    /// Scan some messages as one dump, and decide.
    pub fn scan(&self, dump: &str, letters: &[Letter]) -> PathBuf {
        let mails: Vec<_> = letters.iter().map(Letter::bytes).collect();
        let path = self.path(&format!("{dump}.tgz"));
        tgz(&path, &mbox(&mails));
        self.run(&["scan", dump, path.to_str().unwrap()]);
        self.run(&["decide"]);
        path
    }

    pub fn db(&self) -> Connection {
        mailreceipts::ledger::connect_to(&self.path("home/ledger.sqlite")).unwrap()
    }

    pub fn column(&self, query: &str) -> Vec<String> {
        let db = self.db();
        let mut query = db.prepare(query).unwrap();
        let rows = query.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    pub fn outcomes(&self) -> Vec<String> {
        self.column("SELECT outcome FROM messages ORDER BY id")
    }
}

pub fn finish(mut command: Command, input: &str) -> Output {
    let pipes = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = pipes.spawn().unwrap();
    child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

pub fn answer(done: Output) -> Value {
    assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
    serde_json::from_slice(&done.stdout).unwrap()
}
