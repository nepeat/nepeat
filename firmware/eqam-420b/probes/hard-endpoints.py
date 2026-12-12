#!/usr/bin/env python3
"""Extract and validate Cyclone I/O and selected EP3C25 hard-block endpoints.

Provenance: Quartus II 13.1 ASMDB and PAD databases, decoded with
`ddb asmdb-v20-json` and `ddb unpack`. Flat CRAM addresses use the
least significant bit first in each byte.

Use `scan` on flat CRAM or `verify` on a Quartus top.sof/top.rcf/top.fit.rpt
probe. The verifier checks group-0 I/O on all supported dies, and M9K
port A 256x8 and DSP N0 8x8 on EP3C25.
The table addresses physical selectors. Assigning logical pin functions
requires the I/O or hard block mode.
"""

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import re
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cram_features import load_layouts
from cram_nets import LAB_LINE, grouped_arcs
from cram_routes import bit_conditions, kind, lab_fields
from epcs_codec import GEOMETRIES, require


@dataclass(frozen=True)
class Die:
    columns: int
    rows: int
    right: int
    top: int
    pad_counts: tuple[int, int]
    bodies: tuple[str, ...]

    @property
    def bits(self):
        return self.columns * self.rows

    @property
    def row_anchor(self):
        return 70 * (self.top - 1) + 22


DIES = {
    'cuda3': Die(2386, 2354, 53, 34, (84, 136), ('chain-5-8',)),
    'cycloneive5': Die(4575, 4314, 94, 62, (188, 226), ('host', 'chain-3-4')),
    'cycloneive6': Die(5568, 5084, 115, 73, (236, 280), ('input-bank0', 'input-bank1')),
}
CUDA3 = DIES['cuda3']
PAD_LOCATION = re.compile(rb'X(\d+)Y(\d+)SUB_LOC(\d+)')
RCF_WIRE = re.compile(r'([A-Z_0-9]+):X(\d+)Y(\d+)S(\d+)I(\d+)')
RCF_DEST = re.compile(r'dest\s*=\s*\(\s*(.+?)\s*,\s*(\w+(?:\[\d+\])?)\s*\)')
M9K_COLUMNS = {1334: 22, 691: 33}
DSP_COLUMNS = {1911: 13, 382: 42}
ARCH_NAMES = {
    573: 'WRITE_ADDRESS_INPUT',
    576: 'DATA_INPUT',
    650: 'LEFT_CONTROL_INPUT',
    2139: 'ROW_DATA_INPUT',
}


@dataclass(frozen=True)
class Selector:
    """One physical terminal plus its valid input lines and exact CRAM words."""

    x: int
    y: int
    endpoint: str
    parts: tuple
    codes: dict

    def wire(self, line):
        return f'LOCAL_INTERCONNECT:X{self.x}Y{self.y}S0I{line}'

    def requirements(self, values):
        return tuple(
            (address, value >> index & 1)
            for addresses, value in zip(self.parts, values, strict=True)
            for index, address in enumerate(addresses)
        )

    def selected(self, raw):
        values = tuple(
            sum(((raw[bit // 8] >> (bit % 8)) & 1) << index for index, bit in enumerate(addresses))
            for addresses in self.parts
        )
        return self.codes.get(values), values


def read_die_pads(path, die):
    data = path.read_bytes()
    tables = {5: [], 6: []}
    for pad, match in enumerate(PAD_LOCATION.finditer(data)):
        start = match.start()
        if int.from_bytes(data[start - 4:start], 'little') != len(match[0]):
            raise ValueError(f'unexpected pad location encoding at {start}')
        x, y, sub = map(int, match.groups())
        offset = match.end()
        for _ in range(2):  # Unnamed string slot, then I/O type
            length, = struct.unpack_from('<I', data, offset)
            offset += 4
            value = data[offset:offset + length]
            offset += length
        if value in (b'Row I/O', b'UDCLK'):
            tables[5].append((pad, x, y, sub))
        elif value == b'Column I/O':
            tables[6].append((pad, x, y, sub))
    if tuple(map(len, tables.values())) != die.pad_counts:
        raise ValueError('unexpected row/column I/O pad inventory')
    return tables


def invert_codes(selections):
    codes = {}
    for index, values in enumerate(selections):
        if min(values) < 0:
            continue
        if values in codes:
            raise ValueError(f'repeated selector word for inputs {codes[values]} and {index}')
        codes[values] = index
    return codes


def mapped_codes(db, group):
    a, b = (group['data'][0][key] for key in ('aux', 'next_selection'))
    one_hot = [1 << index if index >= 0 else index for index in db['muxes'][a]['bits']]
    return invert_codes(zip(one_hot, db['muxes'][b]['bits'], strict=True))


def selector_parts(db, path, base, die):
    parts = tuple(tuple(base + bit for bit in db['muxes'][slot]['bits']) for slot in path)
    if any(not 0 <= address < die.bits for part in parts for address in part):
        raise ValueError('terminal bit outside die CRAM')
    return parts


def io_sources(asmdb, pads, die):
    db = asmdb['base']
    die_blocks = dict(db['block_info_map'])
    for arch in db['arch_groups']:
        block = arch['block_type']
        if block not in pads or (arch['arch_type'], arch['group_index']) != (248, 0):
            continue
        group = arch['body']['Muxed']
        if group['block_info'] is not None:
            raise ValueError('expected absolute I/O mux bits')
        coords = db['block_infos'][die_blocks[block]]['block_lists']['1']
        for (pad, x, y, sub), path, packed in zip(pads[block], group['paths'], coords, strict=True):
            row, col = packed >> 16, packed & 65535
            if block == 5:
                if (x, y) != ((0 if col else die.right), (die.row_anchor - row) // 70):
                    raise ValueError(f'HIO block disagrees with pad {pad}')
                a, b = (asmdb['heterogeneous'][str(slot)] for slot in path)
                codes = invert_codes(zip(a, b, strict=True))
                route_x = x
            else:
                if y != (0 if row else die.top):
                    raise ValueError(f'VIO block disagrees with pad {pad}')
                codes = mapped_codes(db, group)
                route_x = x + (sub < 2)
            yield Selector(route_x, y, f'IOE_X{x}_Y{y}_N{sub}.DATA0', selector_parts(db, path, 0, die), codes)


def hard_sources(db):
    die_blocks = dict(db['block_info_map'])
    for arch in db['arch_groups']:
        arch_type, index = arch['arch_type'], arch['group_index']
        if not (
            (arch_type == 573 and index in (12, *range(7)))
            or (arch_type == 576 and index in range(8))
            or (arch_type == 650 and index == 11)
            or (arch_type == 2139 and index in (*range(1, 9), *range(19, 27)))
        ):
            continue
        block = arch['block_type']
        group = arch['body']['Muxed']
        expected = 41 if arch_type == 2139 else 39
        if block != expected or group['block_info'] != die_blocks[block] + 1:
            raise ValueError(f'unexpected CUDA3 block for selector {arch_type}/{index}')
        info = db['block_infos'][die_blocks[block]]
        if info['num_ram_cols'] != CUDA3.columns:
            raise ValueError('unexpected CUDA3 block CRAM stride')
        path, = group['paths']
        codes = mapped_codes(db, group)
        prefix, columns = ('DSP', DSP_COLUMNS) if block == 41 else ('M9K', M9K_COLUMNS)
        for packed in info['block_lists']['1']:
            row, col = packed >> 16, packed & 65535
            x, y = columns[col], (CUDA3.row_anchor - row) // 70
            endpoint = f'{prefix}_X{x}_Y{y}.{ARCH_NAMES[arch_type]}[{index}]'
            yield Selector(x, y, endpoint, selector_parts(db, path, row * CUDA3.columns + col, CUDA3), codes)


def read_selectors(asmdb_path, pad_path, die):
    asmdb = json.loads(asmdb_path.read_text(encoding='ascii'))
    io = tuple(io_sources(asmdb, read_die_pads(pad_path, die), die))
    require(len(io) == sum(die.pad_counts), 'missing I/O terminal groups')
    return (*io, *hard_sources(asmdb['base'])) if die == CUDA3 else io


def selected_endpoints(selectors, cram, die):
    if len(cram) != (die.bits + 7) // 8:
        raise ValueError(f'expected a raw CRAM body for the selected die, got {len(cram)} bytes')
    for selector in selectors:
        line, values = selector.selected(cram)
        if line is not None:
            yield selector.wire(line), selector.endpoint, selector.requirements(values)


def read_pin_tables(path):
    pins = {}
    pads = {}
    keys = ()
    for row in path.read_text(encoding='latin1').splitlines():
        if match := re.match(r';\s*([A-Z]+\d+)\s*;\s*(\d+)\s*;', row):
            pads[match[1]] = int(match[2])
        if row.startswith('; Name ') and 'X coordinate ' in row:
            keys = tuple(field.strip() for field in row.strip(';').split(';'))
        elif row.startswith(';') and keys:
            fields = tuple(field.strip() for field in row.strip(';').split(';'))
            if len(keys) != len(fields):
                continue
            record = dict(zip(keys, fields, strict=True))
            if all(record[f'{key} coordinate'].isdigit() for key in 'XYZ'):
                pins[record['Name']] = (
                    record['Pin #'],
                    *(int(record[f'{key} coordinate']) for key in 'XYZ'),
                )
        elif not row.startswith('+'):
            keys = ()
    return pins, pads


def fit_destinations(path):
    local, terminal = None, None
    labels = {}
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if line.startswith('signal_name = ') or line == '}':
            local, terminal = None, None
            labels.clear()
        elif line.startswith('branch_point = '):
            name = line.split('=', 1)[1].strip().rstrip(';')
            local, terminal = labels[name]
        elif match := RCF_DEST.fullmatch(line.rstrip(';')):
            if local is not None:
                yield local, terminal, *match.groups()
        elif matches := list(RCF_WIRE.finditer(line)):
            name, x, y, sub, index = matches[-1].groups()
            if name == 'LOCAL_INTERCONNECT':
                local, terminal = matches[-1][0], None
            if name in ('BLOCK_INPUT_MUX', 'M4K_LEFT_CONTROL_INPUT'):
                terminal = matches[-1][0]
            if line.startswith('label = '):
                label = line.split('=', 1)[1].split(',')[0].strip()
                labels[label] = local, terminal


def fitted_endpoint(pins, pad_numbers, die_pad_ids, local, terminal, cell, port, die):
    name = cell.removesuffix('~output').removesuffix('~reg0')
    if name in pins and terminal is not None and terminal.startswith('BLOCK_INPUT_MUX:') and port in ('I', 'D'):
        ball, x, y, z = pins[name]
        sub, remainder = divmod(z, 7)
        if remainder or pad_numbers[ball] != die_pad_ids[x, y, sub]:
            raise ValueError(f'{name}: fitter pad disagrees with die pad ID/geometry')
        horizontal = x in (0, die.right)
        route_x, mux = (x, 5 + 8 * sub) if horizontal else (x + (sub < 2), (0, 14, 5, 13)[sub])
        if terminal != f'BLOCK_INPUT_MUX:X{route_x}Y{y}S0I{mux}':
            raise ValueError(f'{name}: unexpected fitting terminal {terminal}')
        return f'IOE_X{x}_Y{y}_N{sub}.DATA0'
    if die != CUDA3:
        return None
    _, x, y, _, _ = RCF_WIRE.fullmatch(local).groups()
    if '|ram_block1a' in cell:
        if match := re.fullmatch(r'PORTAADDR\[([0-7])\]', port):
            address = (12, *range(7))[int(match[1])]
            return f'M9K_X{x}_Y{y}.WRITE_ADDRESS_INPUT[{address}]'
        if port == 'PORTADATAIN[0]':
            lane = int(cell.rsplit('ram_block1a', 1)[1])
            return f'M9K_X{x}_Y{y}.DATA_INPUT[{lane}]'
        if port == 'PORTAWE':
            if terminal != f'M4K_LEFT_CONTROL_INPUT:X{x}Y{y}S0I11':
                raise ValueError(f'{cell}: unexpected write-enable terminal {terminal}')
            return f'M9K_X{x}_Y{y}.LEFT_CONTROL_INPUT[11]'
    if cell.endswith('|mac_mult1') and (match := re.fullmatch(r'DATA([AB])\[([1-8])\]', port)):
        operand, bit = match.groups()
        index = int(bit) + (18 if operand == 'B' else 0)
        return f'DSP_X{x}_Y{y}.ROW_DATA_INPUT[{index}]'
    return None


def verify(selectors, pad_path, fit, die):
    from cram_address import read_sof_cram

    cram = read_sof_cram(fit / 'output_files/top.sof', die.bits)
    actual = {(wire, name) for wire, name, _ in selected_endpoints(selectors, cram, die)}
    pins, pad_numbers = read_pin_tables(fit / 'output_files/top.fit.rpt')
    die_pad_ids = {(x, y, sub): pad for pads in read_die_pads(pad_path, die).values() for pad, x, y, sub in pads}
    expected = set()
    for local, terminal, cell, port in fit_destinations(fit / 'top.rcf'):
        if endpoint := fitted_endpoint(pins, pad_numbers, die_pad_ids, local, terminal, cell, port, die):
            expected.add((local, endpoint))
    if actual != expected:
        raise ValueError(f'{fit} missing {sorted(expected-actual)}\nextra {sorted(actual-expected)}')
    print(f'{fit}: {len(actual)} exact endpoints')


def print_selection(wire, endpoint, bits):
    print(wire, endpoint, ','.join(f'{address}={state}' for address, state in bits), sep='\t')


def attach(selectors, cram, net_source, die, body):
    """Attach selected terminals to recovered net roots without changing their words."""
    geometry = GEOMETRIES[body]
    lab_owns = lab_fields(load_layouts()[body], geometry)
    selected = sorted(selected_endpoints(selectors, cram, die), key=lambda entry: entry[1])
    wanted = {wire for wire, _, _ in selected}
    drivers = {}
    claimed = set()
    for driver, _, dst, conditions in grouped_arcs(net_source):
        claimed.update(bit_conditions(conditions, " "))
        if kind(dst) == LAB_LINE:
            wire = "LOCAL_INTERCONNECT:" + dst.rsplit(":", 1)[1]
            if wire in wanted:
                require(wire not in drivers, f"{wire}: multiple net roots")
                drivers[wire] = driver
    require(set(drivers) == wanted, f"missing net roots for {sorted(wanted - drivers.keys())}")
    terminals = set()
    for _, endpoint, bits in selected:
        require(endpoint not in terminals, f"{endpoint}: multiple selected inputs")
        terminals.add(endpoint)
        for address, _ in bits:
            require(address not in claimed and not lab_owns(address),
                    f"{endpoint}: shared terminal configuration bit {address}")
            claimed.add(address)
    print("driver\twire\tterminal\tcram")
    for wire, endpoint, bits in selected:
        print(drivers[wire], end="\t")
        print_selection(wire, endpoint, bits)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--die', choices=DIES, default='cuda3')
    parser.add_argument('--asmdb', type=Path, required=True, help='asmdb-v20-json export for the selected die')
    parser.add_argument('--pads', type=Path, required=True, help='unpacked device pad database body')
    actions = parser.add_subparsers(dest='command', required=True)
    actions.add_parser('table', help='list all valid physical edge choices and bit requirements')
    scan = actions.add_parser('scan', help='list edges selected in a raw CRAM body')
    scan.add_argument('cram', type=Path)
    attach_command = actions.add_parser('attach', help='attach physical terminals to the net source')
    attach_command.add_argument('--body', choices=GEOMETRIES, help='EQAM body name, defaults to nets filename')
    attach_command.add_argument('cram', type=Path)
    attach_command.add_argument('nets', type=Path)
    check = actions.add_parser('verify', help='compare SOF against the fitted RCF and pad report')
    check.add_argument('fit', nargs='+', type=Path)
    args = parser.parse_args()
    die = DIES[args.die]
    selectors = read_selectors(args.asmdb, args.pads, die)
    if args.command == 'table':
        for selector in selectors:
            for values, line in selector.codes.items():
                print_selection(selector.wire(line), selector.endpoint, selector.requirements(values))
    elif args.command == 'scan':
        for entry in selected_endpoints(selectors, args.cram.read_bytes(), die):
            print_selection(*entry)
    elif args.command == 'attach':
        body = args.body or args.nets.stem
        if body not in die.bodies:
            parser.error(f'{body!r} does not identify a supported body on {args.die}')
        attach(selectors, args.cram.read_bytes(), args.nets, die, body)
    else:
        for fit in args.fit:
            verify(selectors, args.pads, fit, die)


if __name__ == '__main__':
    main()
