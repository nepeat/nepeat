//! Conversion at the script / C-client boundary. The script grammar and output use sai-driver's values.
use sai_client::{self as c, Value as Wire};
use sai_core::{
    model::EntryKey,
    oid::RawOid,
    value::{self as v, Value},
};
use sai_driver::{
    text::{Parsed, fail},
    values::LIST_CAPACITY,
};
use sai_meta::ValueType as T;

pub(super) fn entry(key: EntryKey) -> c::Entry {
    match key {
        EntryKey::Fdb { bv_id, mac } => c::Entry::Fdb { bv: bv_id.0, mac },
        EntryKey::Neighbor { rif, ip } => c::Entry::Neighbor { rif: rif.0, ip },
        EntryKey::Route { vr, prefix } => {
            let bytes = |ip| match ip {
                std::net::IpAddr::V6(ip) => ip.octets(),
                std::net::IpAddr::V4(ip) => {
                    let mut b = [0; 16];
                    b[..4].copy_from_slice(&ip.octets());
                    b
                }
            };
            c::Entry::Route {
                vr: vr.0,
                prefix: c::Prefix {
                    v6: prefix.addr().is_ipv6(),
                    addr: bytes(prefix.addr()),
                    mask: bytes(prefix.mask()),
                },
            }
        }
    }
}

pub(super) fn empty(t: T) -> Parsed<Wire> {
    Ok(match t {
        T::Bool => Wire::Bool(false),
        T::U8 => Wire::U8(0),
        T::I8 => Wire::S8(0),
        T::U16 => Wire::U16(0),
        T::U32 => Wire::U32(0),
        T::I32 | T::Enum => Wire::S32(0),
        T::U64 => Wire::U64(0),
        T::Oid => Wire::Oid(0),
        T::Mac => Wire::Mac([0; 6]),
        T::CharData => Wire::Chardata(Vec::new()),
        T::OidList => Wire::OidList(vec![0; LIST_CAPACITY]),
        T::I32List => Wire::S32List(vec![0; LIST_CAPACITY]),
        T::U32List => Wire::U32List(vec![0; LIST_CAPACITY]),
        T::VlanList => Wire::VlanList(vec![0; LIST_CAPACITY]),
        T::QosMapList => Wire::QosMap(vec![c::QosMapEntry::default(); LIST_CAPACITY]),
        _ => return fail(format!("unsupported get member {t:?}")),
    })
}

pub(super) fn encode(value: Value) -> Parsed<Wire> {
    Ok(match value {
        Value::Bool(v) => Wire::Bool(v),
        Value::U8(v) => Wire::U8(v),
        Value::I8(v) => Wire::S8(v),
        Value::U16(v) => Wire::U16(v),
        Value::U32(v) => Wire::U32(v),
        Value::U64(v) => Wire::U64(v),
        Value::Enum(v) | Value::I32(v) => Wire::S32(v),
        Value::Mac(v) => Wire::Mac(v),
        Value::CharData(v) => Wire::Chardata(v.into_bytes()),
        Value::IpAddress(v) => Wire::Ip(v),
        Value::Oid(v) => Wire::Oid(v.0),
        Value::OidList(v) => Wire::OidList(v.into_iter().map(|o| o.0).collect()),
        Value::I32List(v) => Wire::S32List(v),
        Value::U32List(v) => Wire::U32List(v),
        Value::VlanList(v) => Wire::VlanList(v),
        Value::U32Range { min, max } => Wire::U32Range(min, max),
        Value::QosMapList(v) => Wire::QosMap(
            v.into_iter()
                .map(|m| c::QosMapEntry {
                    key: wire_params(m.key),
                    value: wire_params(m.value),
                })
                .collect(),
        ),
        Value::AclField(v::AclField::Enabled(v::AclFieldData::Ip4(m))) => Wire::AclField(c::AclField {
            enable: true,
            data: c::AclData::Ip4(m.data.octets()),
            mask: c::AclData::Ip4(m.mask.octets()),
        }),
        Value::AclAction(v::AclAction::Enabled(p)) => Wire::AclAction(c::AclAction {
            enable: true,
            parameter: match p {
                v::AclParam::Oid(o) => c::AclData::Oid(o.0),
                v::AclParam::Enum(e) => c::AclData::S32(e),
                other => return fail(format!("unsupported action {:?}", other.kind())),
            },
        }),
        other => return fail(format!("unsupported input member {:?}", other.value_type())),
    })
}

pub(super) fn decode(w: Wire, t: T) -> Parsed<Value> {
    Ok(match w {
        Wire::Bool(v) => Value::Bool(v),
        Wire::U8(v) => Value::U8(v),
        Wire::S8(v) => Value::I8(v),
        Wire::U16(v) => Value::U16(v),
        Wire::U32(v) => Value::U32(v),
        Wire::U64(v) => Value::U64(v),
        Wire::S32(v) if t == T::Enum => Value::Enum(v),
        Wire::S32(v) => Value::I32(v),
        Wire::Oid(v) => Value::Oid(RawOid(v)),
        Wire::Mac(v) => Value::Mac(v),
        Wire::Chardata(v) => Value::CharData(String::from_utf8_lossy(&v).into_owned()),
        Wire::OidList(v) => Value::OidList(v.into_iter().map(RawOid).collect()),
        Wire::U32List(v) => Value::U32List(v),
        Wire::S32List(v) => Value::I32List(v),
        Wire::VlanList(v) => Value::VlanList(v),
        Wire::QosMap(v) => Value::QosMapList(
            v.into_iter()
                .map(|m| v::QosMapEntry {
                    key: params(m.key),
                    value: params(m.value),
                })
                .collect(),
        ),
        _ => return fail(format!("unsupported output member {t:?}")),
    })
}

fn wire_params(p: v::QosParams) -> c::QosParams {
    c::QosParams {
        tc: p.tc,
        dscp: p.dscp,
        dot1p: p.dot1p,
        prio: p.prio,
        pg: p.pg,
        queue_index: p.queue_index,
        color: p.color.cast_unsigned(),
        mpls_exp: p.mpls_exp,
        fc: p.fc,
        dei: p.dei,
        vc: p.vc,
    }
}
fn params(p: c::QosParams) -> v::QosParams {
    v::QosParams {
        tc: p.tc,
        dscp: p.dscp,
        dot1p: p.dot1p,
        prio: p.prio,
        pg: p.pg,
        queue_index: p.queue_index,
        color: p.color.cast_signed(),
        mpls_exp: p.mpls_exp,
        fc: p.fc,
        dei: p.dei,
        vc: p.vc,
    }
}
