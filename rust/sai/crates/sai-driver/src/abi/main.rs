//! Run the Teralynx parity op scripts against the selected libsai and the harness's mock IFCS.
#![forbid(unsafe_code)]
mod value;

use sai_client::{Api, Attr, EntryOp, Event, Mock, Notify, Sai, Value, sys};
use sai_core::{backend::log::raw_status_name, oid::RawOid};
use sai_driver::{
    driver::{attr_of, default_profile, stat_of},
    text::{self, ParseError, Parsed, fail},
    types::{self, ObjType, Shape},
    values::{Names, is_list, value_out},
};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader},
    sync::mpsc::{self, Receiver},
    time::Duration,
};

struct Runner {
    sai: Sai,
    switch: u64,
    names: Names,
    profile: BTreeMap<String, String>,
    initialized: bool,
    mock_path: String,
    events: Receiver<Event>,
    lag_handles: Vec<u32>,
}

impl Runner {
    fn inputs(&self, ty: ObjType, words: &[String]) -> Parsed<Vec<Attr>> {
        self.names
            .attrs_in(ty, words, 0)?
            .into_iter()
            .map(|a| {
                let v = a
                    .value
                    .ok_or_else(|| ParseError(format!("unsupported input {}", a.meta.name)))?;
                Ok(Attr::new(a.meta.id, value::encode(v)?))
            })
            .collect()
    }

    fn bind_defaults(&mut self) {
        self.names.bind_switch(RawOid(self.switch), |ty, oid, id, capacity| {
            let (buffer, kind) = match capacity {
                Some(n) => (Value::OidList(vec![0; n]), sai_meta::ValueType::OidList),
                None => (Value::Oid(0), sai_meta::ValueType::Oid),
            };
            let mut attrs = [Attr::new(id, buffer)];
            if self.sai.get(ty, oid.0, &mut attrs) != 0 {
                return capacity.map(|_| sai_core::value::Value::OidList(Vec::new()));
            }
            let [attr] = attrs;
            value::decode(attr.value, kind).ok()
        });
    }

    fn object(&mut self, op: &str, ty: ObjType, name: &str, words: &[String], lines: &mut Vec<String>) -> Parsed<i32> {
        let entry = if ty.shape == Shape::Entry {
            Some(value::entry(self.names.key_of(ty, name)?))
        } else {
            None
        };
        if op == "create" && entry.is_none() {
            self.names.check_new_name(name)?;
        }
        let oid = if op == "create" || entry.is_some() {
            0
        } else {
            self.names.oid(name)?.0
        };
        if op == "get" {
            let meta = words.iter().map(|s| attr_of(ty, s)).collect::<Parsed<Vec<_>>>()?;
            let mut attrs = meta
                .iter()
                .map(|(m, _)| Ok(Attr::new(m.id, value::empty(m.value_type)?)))
                .collect::<Parsed<Vec<_>>>()?;
            let st = match entry {
                Some(k) => self.sai.get_entry(self.switch, &k, &mut attrs),
                None => self.sai.get(ty.ot, oid, &mut attrs),
            };
            for ((short, (m, kind)), a) in words.iter().zip(meta).zip(attrs) {
                if st == 0 {
                    lines.push(format!(
                        "{short}={}",
                        value_out(kind, &value::decode(a.value, m.value_type)?, &mut self.names)
                    ));
                } else if st == sys::SAI_STATUS_BUFFER_OVERFLOW && is_list(kind) {
                    lines.push(format!("{short} count={}", a.count));
                }
            }
            return Ok(st);
        }
        if matches!(op, "stats" | "clear") {
            let ids = words.iter().map(|s| stat_of(ty, s)).collect::<Parsed<Vec<_>>>()?;
            if op == "clear" {
                return Ok(self.sai.clear_stats(ty.ot, oid, &ids));
            }
            let (st, vals) = self.sai.stats(ty.ot, oid, &ids);
            if st == 0 {
                lines.extend(words.iter().zip(vals).map(|(k, v)| format!("{k}={v}")));
            }
            return Ok(st);
        }
        let attrs = self.inputs(ty, words)?;
        let method = match op {
            "create" => EntryOp::Create,
            "set" => EntryOp::Set,
            "remove" => EntryOp::Remove,
            _ => return fail(format!("unknown operation '{op}'")),
        };
        if let Some(k) = entry {
            return Ok(self.sai.entry(method, self.switch, &k, &attrs));
        }
        Ok(match method {
            EntryOp::Set => self.sai.set(ty.ot, oid, attrs.first()),
            EntryOp::Remove => self.sai.remove(ty.ot, oid),
            EntryOp::Create => {
                let (st, oid) = self.sai.create(ty.ot, self.switch, &attrs);
                if st == 0 {
                    self.names.bind(name, RawOid(oid));
                }
                st
            }
        })
    }

    fn inject(&self, words: &[String]) -> Parsed<bool> {
        let mock = Mock::attach(&self.mock_path).map_err(ParseError)?;
        let hw = |s: &str| {
            let oid = self.names.oid(s)?;
            u32::try_from(oid.0 & 0x0000_ffff_ffff_ffff).map_err(|_| ParseError("bad hardware id".into()))
        };
        let w: Vec<_> = words.iter().map(String::as_str).collect();
        match w.as_slice() {
            ["link", port, state @ ("up" | "down")] => Ok(mock.fire_link(hw(port)?, i32::from(*state == "up")) == 0),
            ["stat", port, stat, n] => {
                let counter = match *stat {
                    "IF_IN_OCTETS" => 47,      // IFCS_DEVPORT_STATS_ID_RX_BYTES_ALL
                    "IF_OUT_UCAST_PKTS" => 66, // IFCS_DEVPORT_STATS_ID_TX_FRAMES_UNICAST
                    _ => return fail(format!("unknown mock counter {stat}")),
                };
                mock.set_stat(
                    hw(port)?,
                    counter,
                    n.parse().map_err(|_| ParseError("bad counter value".into()))?,
                );
                Ok(false)
            }
            ["fdb", event @ ("learned" | "aged"), mac, vid, dest] => {
                let mac = text::parse_mac(mac)?;
                let vid = vid.parse().map_err(|_| ParseError("bad VLAN".into()))?;
                let event = i32::from(*event == "aged");
                let id = hw(dest)?;
                if self.sai.object_type(self.names.oid(dest)?.0) == sys::SAI_OBJECT_TYPE_LAG {
                    let handle = id
                        .checked_sub(1)
                        .and_then(|i| self.lag_handles.get(i as usize))
                        .ok_or_else(|| ParseError("missing mock LAG handle".into()))?;
                    Ok(mock.fire_l2_dest(event, &mac, vid, *handle) == 0)
                } else {
                    Ok(mock.fire_l2(event, &mac, vid, id) == 0)
                }
            }
            _ => fail("unsupported injection"),
        }
    }

    fn execute(&mut self, words: &[String], lines: &mut Vec<String>) -> Parsed<(i32, bool)> {
        let (command, args) = words
            .split_first()
            .ok_or_else(|| ParseError("empty operation".into()))?;
        let op = command.as_str();
        let mut wait = false;
        let st = match (op, args) {
            ("profile", [kv]) => {
                let (k, v) = kv
                    .split_once('=')
                    .ok_or_else(|| ParseError("expected <KEY>=<VALUE>".into()))?;
                self.profile.insert(k.into(), text::unquote(v).into());
                0
            }
            ("switch", attrs) => {
                sai_client::replace_profile(self.profile.clone().into_iter().collect());
                if !self.initialized {
                    let st = self.sai.initialize();
                    if st != 0 {
                        return Ok((st, false));
                    }
                    for api in Api::ALL.into_iter().chain([Api::Stp]) {
                        self.sai.query(api);
                    }
                    self.initialized = true;
                }
                let mut a = vec![
                    Attr::new(sys::SAI_SWITCH_ATTR_INIT_SWITCH, Value::Bool(true)),
                    Attr::new(
                        sys::SAI_SWITCH_ATTR_PORT_STATE_CHANGE_NOTIFY,
                        Value::Notify(Notify::PortState),
                    ),
                    Attr::new(sys::SAI_SWITCH_ATTR_FDB_EVENT_NOTIFY, Value::Notify(Notify::Fdb)),
                ];
                a.extend(self.inputs(
                    types::named("switch").ok_or_else(|| ParseError("missing switch type".into()))?,
                    attrs,
                )?);
                let st = self.sai.create_switch(&mut self.switch, &a);
                if st == 0 {
                    self.bind_defaults();
                }
                st
            }
            ("remove_switch", []) => {
                let st = self.sai.remove_switch(self.switch);
                self.names.forget();
                self.switch = 0;
                st
            }
            ("flush", w) => self.sai.flush_fdb(self.switch, &self.inputs(types::FDB_FLUSH, w)?),
            ("inject", w) => {
                wait = self.inject(w)?;
                0
            }
            // Teralynx always enables these areas and the mock delivers link events directly.
            ("feature", [group, state])
                if matches!(group.as_str(), "qos" | "mirror" | "l2") && matches!(state.as_str(), "on" | "off") =>
            {
                0
            }
            ("linkscan", []) => 0,
            ("create" | "remove" | "set" | "get" | "stats" | "clear", [ty, name, args @ ..]) => {
                if op == "set" && args.len() != 1 {
                    return fail("set takes one attribute");
                }
                let ty = types::named(ty).ok_or_else(|| ParseError(format!("unknown type '{ty}'")))?;
                self.object(op, ty, name, args, lines)?
            }
            _ => return fail(format!("invalid operation {op}")),
        };
        Ok((st, wait))
    }

    fn notify(&mut self, event: &Event) -> String {
        let name = |n: &mut Names, id| n.name(RawOid(id));
        match event {
            Event::PortState { port, state } => format!(
                "port {} {}",
                name(&mut self.names, *port),
                sai_driver::names::enum_name("sai_port_oper_status_t", i64::from(*state))
            ),
            Event::Fdb {
                event,
                mac,
                bv,
                bridge_port,
            } => format!(
                "fdb {} {}@{} bridge_port={}",
                sai_driver::names::enum_name("sai_fdb_event_t", i64::from(*event)),
                text::mac_str(mac),
                name(&mut self.names, *bv),
                name(&mut self.names, *bridge_port)
            ),
            Event::Shutdown => "shutdown".into(),
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let script = std::env::args_os().nth(1).ok_or("expected a driver script")?;
    let mock_path = std::env::var("PARITY_MOCK")?;
    let mut tap = BufReader::new(
        File::options()
            .read(true)
            .append(true)
            .create(true)
            .open(std::env::var_os("PARITY_TAP_FILE").ok_or("missing parity tap")?)?,
    );
    let (tx, events) = mpsc::channel();
    sai_client::set_event_sink(move |e| {
        let _ = tx.send(e.clone());
    });
    let mut r = Runner {
        sai: Sai::load("libsai.so.1")?,
        switch: 0,
        names: Names::default(),
        initialized: false,
        profile: default_profile(),
        mock_path,
        events,
        lag_handles: vec![],
    };
    for line in BufReader::new(File::open(script)?).lines() {
        let w = text::words(&line?);
        if w.first().is_none_or(|s| s.starts_with('#')) {
            continue;
        }
        println!("> {}", w.join(" "));
        let mut lines = vec![];
        let (st, wait) = match r.execute(&w, &mut lines) {
            Ok(result) => result,
            Err(e) => {
                println!("= PARSE_ERROR {e}");
                continue;
            }
        };
        let event = if wait {
            r.events.recv_timeout(Duration::from_secs(2)).ok()
        } else {
            None
        };
        println!("= {}", raw_status_name(st));
        for l in lines {
            println!("  {l}");
        }
        for l in (&mut tap).lines() {
            let l = l?;
            if let Some(h) = l
                .strip_prefix("ifcs_lag_create h=0x")
                .and_then(|s| s.split_whitespace().next())
            {
                r.lag_handles.push(u32::from_str_radix(h, 16)?);
            }
            println!("  be {l}");
        }
        let events: Vec<_> = event.into_iter().chain(r.events.try_iter()).collect();
        for e in events {
            println!("  notify {}", r.notify(&e));
        }
    }
    Ok(())
}
