//! CS8210 Credo slices served by the board's privileged phy_server client.
//! The board table names the client and maps each unbroken cage's first lane to a slice.
use sai_core::Error;
use sai_macsec::{An, Cipher, Dir, EngineAddr, Params, Results, SeqError, Table, param, seq};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub(crate) struct Credo {
    client: PathBuf,
    pub(crate) ports: BTreeMap<u32, u16>,
}

impl Credo {
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, Error> {
        let mut lines = std::str::from_utf8(bytes).map_err(|_| Error::InvalidParameter)?.lines();
        if lines.next() != Some("cs8210-credo 1") {
            return Err(Error::InvalidParameter);
        }
        let client = PathBuf::from(
            lines
                .next()
                .and_then(|l| l.strip_prefix("client "))
                .ok_or(Error::InvalidParameter)?,
        );
        if !client.is_absolute() || !client.is_file() {
            return Err(Error::InvalidParameter);
        }
        let mut ports = BTreeMap::new();
        let mut slices = BTreeSet::new();
        for line in lines {
            let words: Vec<_> = line.split_whitespace().collect();
            let ["port", lane, slice] = words.as_slice() else {
                return Err(Error::InvalidParameter);
            };
            let lane = lane.parse::<u32>().map_err(|_| Error::InvalidParameter)?;
            let slice = slice.parse::<u16>().map_err(|_| Error::InvalidParameter)?;
            if !(1..=16).contains(&slice) || !slices.insert(slice) || ports.insert(lane, slice).is_some() {
                return Err(Error::InvalidParameter);
            }
        }
        if ports.is_empty() {
            return Err(Error::InvalidParameter);
        }
        Ok(Self { client, ports })
    }

    pub(crate) fn table(&self) -> Table {
        Table {
            engines: self
                .ports
                .iter()
                .map(|(&lane, &slice)| EngineAddr {
                    lane,
                    phy: u32::from(slice),
                })
                .collect(),
            ..Table::default()
        }
    }

    pub(crate) fn names() -> Vec<String> {
        let mut names = Vec::new();
        for dir in Dir::BOTH {
            names.extend([
                seq::probe(dir),
                seq::reset(dir),
                seq::enable(dir),
                seq::disable(dir),
                seq::gate_open(dir),
                seq::gate_close(dir),
            ]);
            for an in An::ALL {
                names.extend([
                    seq::sa_del(dir, an),
                    seq::pn(dir, an),
                    format!("current-pn.{}.{}", dir.name(), an.get()),
                ]);
                if dir == Dir::Ingress {
                    names.push(format!("set-pn.ingress.{}", an.get()));
                }
                for cipher in [
                    Cipher::GcmAes128,
                    Cipher::GcmAes256,
                    Cipher::GcmAesXpn128,
                    Cipher::GcmAesXpn256,
                ] {
                    names.extend(seq::sa_add_candidates(dir, an, cipher, false, dir == Dir::Ingress));
                }
            }
        }
        names.sort();
        names
    }

    pub(crate) fn run(&self, slice: u16, name: &str, params: &Params) -> Result<Results, SeqError> {
        let fail = || SeqError {
            status: Error::Failure,
            why: format!("Credo slice {slice}: {name} failed"),
        };
        // Validate every field before starting the board client. Only public identifiers enter argv.
        let mut fields = Vec::new();
        if name.starts_with("sa-add.") {
            let xpn = name.contains("-xpn-");
            let key_len = if name.contains("-256") { 32 } else { 16 };
            for (field, len) in [
                (param::KEY, key_len),
                (param::HKEY, 16),
                (param::SCI, 8),
                (param::PN, 8),
                (param::WINDOW, 4),
                (param::SALT, if xpn { 12 } else { 0 }),
                (param::SSCI, if xpn { 4 } else { 0 }),
            ] {
                if len != 0 {
                    fields.push(params.get(field).filter(|v| v.len() == len).ok_or_else(|| SeqError {
                        status: Error::InvalidParameter,
                        why: format!("missing or invalid {field} for {name}"),
                    })?);
                }
            }
        }
        if name.starts_with("set-pn.") {
            fields.push(params.get(param::PN).filter(|v| v.len() == 8).ok_or_else(fail)?);
        }
        let mut child = Command::new(&self.client)
            .args(["sai", &slice.to_string(), name])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| fail())?;
        let written = child
            .stdin
            .take()
            .is_some_and(|mut pipe| fields.iter().all(|v| pipe.write_all(v).is_ok()));
        let out = child.wait_with_output().map_err(|_| fail())?;
        if !written || !out.status.success() {
            return Err(fail());
        }
        let mut result = Results::new();
        if let Some(field) = Self::result_name(name) {
            let value = std::str::from_utf8(&out.stdout)
                .ok()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .ok_or_else(fail)?;
            for (i, word) in value.to_le_bytes().chunks_exact(2).enumerate() {
                result.set_word(field, i, u16::from_le_bytes(word.try_into().map_err(|_| fail())?));
            }
        }
        Ok(result)
    }

    pub(crate) fn result_name(name: &str) -> Option<&'static str> {
        if name.starts_with("probe.") {
            Some("bypass")
        } else if name.starts_with("pn.") || name.starts_with("current-pn.") {
            Some("pn")
        } else {
            None
        }
    }
}
