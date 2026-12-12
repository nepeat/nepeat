"""Decode confirmed register control attachments from LAB words.

Call for FF sites with selected register output routes. CRAM words stay in the
residual layer. The decoded links describe register control terminals.
"""

from dataclasses import dataclass
import json
import re


REGISTER_Q = re.compile(r"FF_X(\d+)_Y(\d+)_N(\d+)\.Q")


@dataclass(frozen=True)
class Link:
    wire: str
    index: int
    inverted: bool


@dataclass(frozen=True)
class RegisterControls:
    links: dict
    unresolved: frozenset


def load_fields(path):
    return {name: {int(group): entry for group, entry in groups.items()}
            for name, groups in json.loads(path.read_text("ascii")).items()}


def mux_codes(entry, source):
    """Compute ASMDB mux words, ignoring the documented unused (-5) stages."""
    primary = entry["values"][0]
    codes = []
    for stage, word in zip(("aux", "next_selection"), entry["sites"][0]):
        value = primary[stage][source]
        if value == -2:
            return ()
        if value == -5:
            codes.append(None)
        elif word["kind"] in ("Simple", "MappedSimple"):
            codes.append(1 << value)
        else:
            assert word["kind"] in ("Encoded", "MappedEncoded") and value >= 0
            codes.append(value)
    return tuple(codes)


def mux_source(entry, observed):
    """Match a unique known mux source, preferring a programmed secondary word."""
    sources = []
    for index in range(len(entry["values"][0]["aux"])):
        codes = mux_codes(entry, index)
        if not codes or not all(want is None or got == want
                                for got, want in zip(observed, codes, strict=True)):
            continue
        sources.append((sum(value is not None for value in codes), index))
    if not sources:
        return None
    best = max(count for count, _ in sources)
    match = [index for count, index in sources if count == best]
    return match[0] if len(match) == 1 else None


def decode_register(fields, read, slot):
    """Use a tile reader accepting (field name, group, LE slot) to decode one FF."""
    links = {}
    unresolved = set()

    def value(name, group=-1, le=0):
        return read(name, group, le)[0]

    def source(name, group):
        return mux_source(fields[name][group], read(name, group, 0))

    def local_link(control, inverted):
        line = source("LAB_PIA_TO_INPUT", control)
        if line is None or line >= 38:
            return None
        return Link("LOCAL_INTERCONNECT", line, inverted)

    def resolve(port, link):
        if link is None:
            unresolved.add(port)
        else:
            links[port] = link

    clock_group = 1 - value("LE_CLOCK_SELECT", le=slot)
    clock_source = source("LAB_CLOCK_FAST_MUX", clock_group)
    raw_clk_inv = bool(value("LAB_INVERT", 2 * clock_group))
    if clock_source is not None and clock_source >= 4:
        resolve("CLK", Link("BLK_CLK_BUF", clock_source - 4, raw_clk_inv))
    else:
        resolve("CLK", None if clock_source is None else local_link(clock_source, not raw_clk_inv))

    if value("LAB_ENABLE_CE", clock_group) == 0:
        enable = source("LAB_CE_FAST_MUX", clock_group)
        inverted = not bool(value("LAB_INVERT", 2 * clock_group + 1))
        resolve("ENA", None if enable is None else local_link(enable, inverted))

    clear_group = 1 - value("LE_CLEAR_SELECT", le=slot)
    if any(read("LAB_CLEAR_FAST_MUX", clear_group, 0)):
        clear = source("LAB_CLEAR_FAST_MUX", clear_group)
        inverted = bool(value("LAB_CLR_INVERT_PAIR", 6) & (1 << clear_group))
        # The shared global-clear stage requires separate validation.
        resolve("CLRN", local_link(clear, inverted) if clear is not None and clear < 4 else None)

    if value("LE_USE_SYNC_CLEAR", le=slot):
        mode = value("LAB_ENABLE_SYNC_SIGNALS")
        if mode == 0:
            clear = source("LAB_SYNC_CLR_FAST_MUX", 0)
            inverted = bool(value("LAB_INVERT", 5))
            resolve("SCLR", None if clear is None else local_link(clear, inverted))
        else:
            unresolved.add("SYNC")
    return RegisterControls(links, frozenset(unresolved))


def register_sites(drivers):
    """Map proven routed FF drivers to their LAB and LE site."""
    for driver in drivers:
        match = REGISTER_Q.fullmatch(driver)
        if match is not None:
            x, y, n = map(int, match.groups())
            if n not in range(1, 32, 2):
                raise ValueError(f"invalid FF site {driver}")
            yield driver, (x, y, n // 2)
