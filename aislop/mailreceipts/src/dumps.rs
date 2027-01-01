//! Read mbox files inside Takeout archives or beside them, and never write to them.
//!
//! An archive can only be unpacked from its start on one core. So each mbox is unpacked once into a private copy beside
//! the ledger: messages packed in groups, with an index. Every later step reads from it on all cores, at any place.

use crate::{
    ledger::{self, Source},
    mail::hash,
    order::in_order,
};
use anyhow::{Context, Result, bail, ensure};
use memchr::memmem;
use regex::bytes::Regex;
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    os::unix::fs::{FileExt, MetadataExt},
    path::{Path, PathBuf},
    sync::LazyLock,
};

const ARCHIVES: [&str; 4] = [".zip", ".tgz", ".tar.gz", ".tar"];
const GROUP: usize = 4 << 20;
/// Mail servers refuse messages a third as large.
pub const LARGEST: usize = 160 << 20;
/// A separator line is decided within this many bytes.
const AHEAD: usize = 512;

/// Takeout does not quote "From " in bodies, but its own separators all carry "@xxx".
static TAKEOUT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^From \d+@xxx ").unwrap());
static PLAIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^From \S+ +(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} [ \d]\d ").unwrap());

fn find(paths: &[PathBuf]) -> Result<Vec<PathBuf>> {
    fn look(folder: &Path, found: &mut Vec<PathBuf>) -> Result<()> {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            let name = path.to_string_lossy().to_lowercase();
            if path.is_dir() {
                look(&path, found)?;
            } else if name.ends_with(".mbox") || ARCHIVES.iter().any(|end| name.ends_with(end)) {
                found.push(path);
            }
        }
        Ok(())
    }
    let mut all = Vec::new();
    for path in paths {
        if path.is_dir() {
            let mut found = Vec::new();
            look(path, &mut found)?;
            found.sort();
            all.extend(found);
        } else {
            ensure!(path.is_file(), "{} is not there", path.display());
            all.push(path.clone());
        }
    }
    all.iter().map(|path| Ok(path.canonicalize()?)).collect()
}

/// Hands over each mbox once: its archive, its name there, its size, the time of the archive and its bytes.
pub fn each(paths: &[PathBuf], mut see: impl FnMut(&Path, &str, u64, i64, &mut dyn Read) -> Result<()>) -> Result<()> {
    let is_mbox = |name: &str| name.to_lowercase().ends_with(".mbox");
    for path in find(paths)? {
        let mut file = File::open(&path)?;
        let about = file.metadata()?;
        let mtime = about.mtime() * 1_000_000_000 + about.mtime_nsec();
        let name = path.to_string_lossy().to_lowercase();
        if name.ends_with(".zip") {
            let mut archive = zip::ZipArchive::new(BufReader::new(file))?;
            for index in 0..archive.len() {
                let mut member = archive.by_index(index)?;
                let name = member.name()?.into_owned();
                if is_mbox(&name) {
                    let size = member.size();
                    see(&path, &name, size, mtime, &mut member)?;
                }
            }
        } else if ARCHIVES.iter().any(|end| name.ends_with(end)) {
            let mut start = [0; 2];
            let packed = file.read(&mut start)? == 2 && start == [0x1f, 0x8b];
            file.seek(SeekFrom::Start(0))?;
            let file = BufReader::with_capacity(1 << 20, file);
            let reader: Box<dyn Read> = if packed {
                Box::new(flate2::bufread::MultiGzDecoder::new(file))
            } else {
                Box::new(file)
            };
            let mut archive = tar::Archive::new(reader);
            for member in archive.entries()? {
                let mut member = member?;
                let name = String::from_utf8_lossy(&member.path_bytes()).into_owned();
                if member.header().entry_type().is_file() && is_mbox(&name) {
                    let size = member.size();
                    see(&path, &name, size, mtime, &mut member)?;
                }
            }
        } else {
            see(&path, "", about.len(), mtime, &mut file)?;
        }
    }
    Ok(())
}

/// Messages packed together.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Group {
    /// Its first byte and its length in the mbox.
    pub offset: u64,
    pub length: u64,
    at: u64,
    packed: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Index {
    size: u64,
    /// Bytes before the first message.
    pub stray: u64,
    /// Offset and length of each message. One that is much larger than [`LARGEST`] is in no group.
    pub messages: Vec<(u64, u64)>,
    pub groups: Vec<Group>,
}

/// Cuts a stream into groups of whole messages and notes where each message is.
struct Cutter<'a> {
    file: &'a mut dyn Read,
    index: Index,
    separator: Option<&'static Regex>,
    buffer: Vec<u8>,
    /// Where the buffer starts in the mbox.
    offset: u64,
    /// Up to where the buffer was searched, and where the open message starts in it.
    searched: usize,
    open: Option<usize>,
    /// Bytes of an open message that were dropped because it is too large.
    dropped: u64,
    over: bool,
}

impl Cutter<'_> {
    fn boundary(&mut self, at: usize) -> bool {
        let line = &self.buffer[at..];
        match self.separator {
            None => {
                self.separator = [&*TAKEOUT, &*PLAIN].into_iter().find(|kind| kind.is_match(line));
                self.separator.is_some()
            }
            Some(kind) => {
                let before = &self.buffer[..at];
                let blank = before.ends_with(b"\n\n") || before.ends_with(b"\n\r\n");
                (std::ptr::eq(kind, &*TAKEOUT) || blank) && kind.is_match(line)
            }
        }
    }

    /// Notes the open message, or the bytes before the first. Says whether what the buffer holds of it is of no use.
    fn close(&mut self, end: usize) -> bool {
        let Some(start) = self.open else {
            self.index.stray += end as u64;
            return false;
        };
        let length = (end - start) as u64 + self.dropped;
        self.index
            .messages
            .push((self.offset + start as u64 - self.dropped, length));
        std::mem::take(&mut self.dropped) > 0
    }

    /// The next group with its offset, or nothing at the end.
    fn group(&mut self) -> Result<Option<(u64, Vec<u8>)>> {
        loop {
            if !self.over {
                self.over = self.file.take(1 << 20).read_to_end(&mut self.buffer)? == 0;
            }
            let until = self.buffer.len() - if self.over { 0 } else { AHEAD.min(self.buffer.len()) };
            while self.searched < until {
                let next = if self.searched == 0 && self.offset == 0 && self.buffer.starts_with(b"From ") {
                    Some(0)
                } else {
                    let from = self.searched.saturating_sub(1);
                    memmem::find(&self.buffer[from..], b"\nFrom ").map(|at| from + at + 1)
                };
                let Some(at) = next.filter(|&at| at < until) else {
                    self.searched = until;
                    break;
                };
                self.searched = at + 5;
                if self.boundary(at) {
                    let useless = self.close(at);
                    self.open = Some(at);
                    if useless {
                        return Ok(Some(self.cut(at, true)));
                    }
                }
            }
            if self.over {
                if self.buffer.is_empty() {
                    return Ok(None);
                }
                let end = self.buffer.len();
                let useless = self.close(end) || self.open.is_none();
                self.open = None;
                return Ok(Some(self.cut(end, useless)));
            }
            let start = self.open.unwrap_or(self.buffer.len().saturating_sub(AHEAD));
            if start >= GROUP || self.open.is_none() && start > 0 {
                let stray = self.open.is_none();
                if stray {
                    self.index.stray += start as u64;
                }
                return Ok(Some(self.cut(start, stray)));
            }
            if self.buffer.len() - start > LARGEST {
                if start > 0 {
                    return Ok(Some(self.cut(start, false)));
                }
                let keep = self.buffer.len() - AHEAD;
                self.dropped += keep as u64;
                return Ok(Some(self.cut(keep, true)));
            }
        }
    }

    /// Takes the start of the buffer out, or drops it.
    fn cut(&mut self, end: usize, drop: bool) -> (u64, Vec<u8>) {
        let rest = self.buffer.split_off(end);
        let taken = std::mem::replace(&mut self.buffer, rest);
        let offset = self.offset;
        self.offset += end as u64;
        self.searched = self.searched.saturating_sub(end);
        self.open = self.open.map(|open| open.saturating_sub(end));
        (offset, if drop { Vec::new() } else { taken })
    }
}

pub struct Copy {
    pub index: Index,
    file: File,
}

impl Copy {
    fn paths(source: &Source) -> Result<(PathBuf, PathBuf)> {
        let folder = ledger::home()?.join("copies");
        ledger::private_folder(&folder)?;
        let about = format!(
            "{}\0{}\0{}\0{}",
            source.path.display(),
            source.member,
            source.size,
            source.mtime
        );
        let name = &hash(about.as_bytes())[..24];
        Ok((folder.join(format!("{name}.zst")), folder.join(format!("{name}.json"))))
    }

    pub fn open(source: &Source) -> Result<Option<Self>> {
        let (data, index) = Self::paths(source)?;
        if !index.exists() || !data.exists() {
            return Ok(None);
        }
        let index: Index = serde_json::from_reader(BufReader::new(File::open(index)?)).context("An index is broken")?;
        ensure!(index.size == source.size, "An index does not fit its dump");
        Ok(Some(Self {
            index,
            file: File::open(data)?,
        }))
    }

    /// Unpacks an mbox. The index comes last, so a copy that was interrupted is made again.
    fn make(source: &Source, file: &mut dyn Read, threads: usize) -> Result<()> {
        let (data, index) = Self::paths(source)?;
        let part = data.with_extension("part");
        let mut out = BufWriter::with_capacity(1 << 20, ledger::private_file(&part)?);
        let mut cutter = Cutter {
            file,
            index: Index {
                size: source.size,
                ..Index::default()
            },
            separator: None,
            buffer: Vec::with_capacity(2 * GROUP),
            offset: 0,
            searched: 0,
            open: None,
            dropped: 0,
            over: false,
        };
        let mut groups: Vec<Group> = Vec::new();
        let mut at = 0;
        in_order(
            threads,
            std::iter::from_fn(|| cutter.group().transpose()),
            |(offset, data): (u64, Vec<u8>)| {
                let packed = if data.is_empty() {
                    Ok(Vec::new())
                } else {
                    zstd::bulk::compress(&data, 1)
                };
                (offset, data.len() as u64, packed)
            },
            |(offset, length, packed)| {
                let packed = packed?;
                if length > 0 {
                    if groups.len().is_multiple_of(64) {
                        ledger::space()?;
                    }
                    out.write_all(&packed)?;
                    groups.push(Group {
                        offset,
                        length,
                        at,
                        packed: packed.len() as u64,
                    });
                    at += packed.len() as u64;
                }
                Ok(())
            },
        )?;
        let mut made = cutter.index;
        made.groups = groups;
        let total = made.stray + made.messages.iter().map(|(_, length)| length).sum::<u64>();
        ensure!(
            total == source.size,
            "The messages do not add up to the size of the mbox"
        );
        out.into_inner().map_err(|error| error.into_error())?.sync_all()?;
        std::fs::rename(&part, &data)?;
        let part = index.with_extension("part");
        serde_json::to_writer(BufWriter::new(ledger::private_file(&part)?), &made)?;
        std::fs::rename(&part, &index)?;
        Ok(())
    }

    pub fn read(&self, group: &Group) -> Result<Vec<u8>> {
        let mut packed = vec![0; group.packed as usize];
        self.file.read_exact_at(&mut packed, group.at)?;
        let data = zstd::bulk::decompress(&packed, group.length as usize).context("A copy is damaged. Delete it.")?;
        ensure!(data.len() as u64 == group.length, "A copy is damaged. Delete it.");
        Ok(data)
    }

    /// The messages of a group, as offset, length and bytes.
    pub fn messages<'a>(&'a self, group: &'a Group, data: &'a [u8]) -> impl Iterator<Item = (u64, u64, &'a [u8])> {
        let first = self
            .index
            .messages
            .partition_point(|(offset, _)| *offset < group.offset);
        self.index.messages[first..]
            .iter()
            .take_while(|(offset, _)| *offset < group.offset + group.length)
            .map(|&(offset, length)| {
                let at = (offset - group.offset) as usize;
                (offset, length, &data[at..at + length as usize])
            })
    }

    pub fn group_of(&self, offset: u64) -> Option<usize> {
        let index = self
            .index
            .groups
            .partition_point(|group| group.offset + group.length <= offset);
        self.index
            .groups
            .get(index)
            .filter(|group| group.offset <= offset)
            .map(|_| index)
    }
}

/// The ledger rows of the mboxes at some paths, each with a copy to read from.
pub fn copies(
    db: &rusqlite::Connection,
    dump: &str,
    paths: &[PathBuf],
    threads: usize,
    say: impl Fn(&str),
) -> Result<Vec<(Source, Copy)>> {
    let known = |path: &Path| -> Result<Option<Vec<(Source, Copy)>>> {
        let about = path.metadata()?;
        let mtime = about.mtime() * 1_000_000_000 + about.mtime_nsec();
        let mut query = db.prepare("SELECT id FROM sources WHERE path = ? AND counted IS NOT NULL ORDER BY id")?;
        let ids = query
            .query_map([path.to_str()], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        let mut found = Vec::new();
        for id in ids {
            let source = Source::get(db, id)?;
            ensure!(
                source.mtime == mtime && source.dump == dump,
                "A dump changed since it was first read. Start a new ledger for it."
            );
            match Copy::open(&source)? {
                Some(copy) => found.push((source, copy)),
                None => return Ok(None),
            }
        }
        Ok((!found.is_empty()).then_some(found))
    };
    let mut all = Vec::new();
    for path in find(paths)? {
        if let Some(found) = known(&path)? {
            all.extend(found);
            continue;
        }
        each(&[path], |path, member, size, mtime, file| {
            let source = Source::note(db, dump, path, member, size, mtime)?;
            if Copy::open(&source)?.is_none() {
                Copy::make(&source, file, threads)?;
            }
            let copy = Copy::open(&source)?.context("The copy is gone")?;
            let count = copy.index.messages.len() as u64;
            if let Some(before) = source.counted
                && before != count
            {
                bail!("{dump}: {before} messages were counted before, and now {count}");
            }
            db.execute(
                "UPDATE sources SET counted = ?, stray = ? WHERE id = ?",
                (count, copy.index.stray, source.id),
            )?;
            say(&format!("{dump}: counted one mbox"));
            all.push((Source::get(db, source.id)?, copy));
            Ok(())
        })?;
    }
    Ok(all)
}
