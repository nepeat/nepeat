"""Read mbox files as a stream, on disk or inside Takeout archives. Nothing here writes."""

import re
import tarfile
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

ARCHIVES = (".zip", ".tgz", ".tar.gz", ".tar")
LINE = 1 << 20
LARGEST = 160 << 20

# Takeout does not quote "From " in bodies, but its own separators all carry "@xxx".
TAKEOUT = re.compile(rb"From \d+@xxx ")
PLAIN = re.compile(rb"From \S+ +(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} [ \d]\d ")


@dataclass
class Source:
    path: Path
    member: str
    size: int
    mtime: int
    file: BinaryIO


@dataclass
class Raw:
    offset: int
    length: int
    data: bytes | None  # None when the message is larger than LARGEST


def find(paths: list[Path]) -> list[Path]:
    found = []
    for path in paths:
        if path.is_dir():
            found += sorted(
                p for p in path.rglob("*") if p.is_file() and p.name.lower().endswith((".mbox", *ARCHIVES))
            )
        elif path.is_file():
            found.append(path)
        else:
            raise FileNotFoundError(path)
    return [path.resolve() for path in found]


def sources(paths: list[Path]) -> Iterator[Source]:
    """Each mbox once. A source is only valid until the next one is asked for."""
    for path in find(paths):
        stat = path.stat()
        name = path.name.lower()
        if name.endswith(".zip"):
            with zipfile.ZipFile(path) as archive:
                for info in archive.infolist():
                    if info.filename.lower().endswith(".mbox"):
                        with archive.open(info) as file:
                            yield Source(path, info.filename, info.file_size, stat.st_mtime_ns, file)
        elif name.endswith(ARCHIVES):
            with tarfile.open(path, "r|*") as archive:
                for info in archive:
                    if info.isfile() and info.name.lower().endswith(".mbox"):
                        yield Source(path, info.name, info.size, stat.st_mtime_ns, archive.extractfile(info))
        else:
            with path.open("rb") as file:
                yield Source(path, "", stat.st_size, stat.st_mtime_ns, file)


def skip(file: BinaryIO, count: int) -> None:
    while count > 0:
        data = file.read(min(count, LINE))
        if not data:
            raise EOFError("The file is shorter than the ledger says")
        count -= len(data)


def messages(file: BinaryIO, start: int = 0) -> Iterator[Raw]:
    """Messages from an offset where a separator stands. Bytes before the first separator come as offset -1."""
    skip(file, start)
    offset = start
    begin = start
    lines: list[bytes] = []
    size = 0
    separator = None
    line_start = blank = True
    while True:
        line = file.readline(LINE)
        found = False
        if line and line_start and line.startswith(b"From "):
            if separator is None:
                separator = TAKEOUT if TAKEOUT.match(line) else PLAIN if PLAIN.match(line) else None
                found = separator is not None
            else:
                found = bool(separator.match(line)) and (blank or separator is TAKEOUT)
        if not line or found:
            if size and begin >= 0 and lines and lines[0].startswith(b"From "):
                yield Raw(begin, size, b"".join(lines) if size <= LARGEST else None)
            elif size:
                yield Raw(-1, size, None)
            begin, lines, size = offset, [], 0
        if not line:
            return
        size += len(line)
        if size <= LARGEST:
            lines.append(line)
        offset += len(line)
        line_start = line.endswith(b"\n")
        blank = line in (b"\n", b"\r\n")
