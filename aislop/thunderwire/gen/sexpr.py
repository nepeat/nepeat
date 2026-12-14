"""Tiny KiCad S-expression reader/writer.

Atoms are kept as str (bare tokens) or Q (quoted strings) so a parse/dump
round trip preserves quoting. Numbers stay bare-token strings; use num().
"""
from __future__ import annotations


class Q(str):
    """A quoted string atom."""
    __slots__ = ()


def parse(text: str):
    i, n = 0, len(text)
    stack = [[]]
    while i < n:
        c = text[i]
        if c in " \t\r\n":
            i += 1
        elif c == "(":
            new = []
            stack[-1].append(new)
            stack.append(new)
            i += 1
        elif c == ")":
            stack.pop()
            i += 1
        elif c == '"':
            j = i + 1
            buf = []
            while text[j] != '"':
                if text[j] == "\\":
                    j += 1
                    buf.append({"n": "\n", "t": "\t", "r": "\r"}.get(text[j], text[j]))
                else:
                    buf.append(text[j])
                j += 1
            stack[-1].append(Q("".join(buf)))
            i = j + 1
        else:
            j = i
            while j < n and text[j] not in " \t\r\n()":
                j += 1
            stack[-1].append(text[i:j])
            i = j
    assert len(stack) == 1, "unbalanced parens"
    return stack[0][0]


def _atom(a) -> str:
    if isinstance(a, Q):
        return '"' + a.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'
    if isinstance(a, bool):
        return "yes" if a else "no"
    if isinstance(a, float):
        s = f"{a:.6f}".rstrip("0").rstrip(".")
        return "0" if s in ("-0", "") else s
    return str(a)


def dump(node, indent: int = 0) -> str:
    if not isinstance(node, list):
        return _atom(node)
    flat = "(" + " ".join(dump(x) for x in node) + ")"
    if len(flat) <= 100 and not any(isinstance(x, list) and any(isinstance(y, list) for y in x) for x in node):
        return flat
    pad = "\t" * (indent + 1)
    out = ["(" + _atom(node[0])]
    k = 1
    while k < len(node) and not isinstance(node[k], list):
        out[0] += " " + _atom(node[k])
        k += 1
    for x in node[k:]:
        out.append(pad + dump(x, indent + 1))
    out.append("\t" * indent + ")")
    return "\n".join(out)


def find(node, tag):
    """First child list whose head is tag, or None."""
    for x in node:
        if isinstance(x, list) and x and x[0] == tag:
            return x
    return None


def find_all(node, tag):
    return [x for x in node if isinstance(x, list) and x and x[0] == tag]


def num(a) -> float:
    return float(a)
