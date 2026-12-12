import re
import subprocess
import sys
from pathlib import Path

def run(*args):
    return subprocess.run(args, capture_output=True, text=True, check=True).stdout

def main():
    library, output = map(Path, sys.argv[1:])
    symbols = {}
    for line in run("nm", "-DS", "--defined-only", library).splitlines():
        fields = line.split()
        if len(fields) == 4:
            addr, size, _, name = fields
            symbols[name] = (int(addr, 16), int(size, 16))
    pointers = {}
    for line in run("readelf", "-rW", library).splitlines():
        fields = line.split()
        if len(fields) >= 4 and fields[2] == "R_X86_64_RELATIVE":
            pointers[int(fields[0],16)] = int(fields[3],16)
    ranges = []
    for line in run("readelf", "-lW", library).splitlines():
        cols = line.split()
        if cols and cols[0] == "LOAD":
            ranges.append(tuple(map(lambda text:int(text,16), (cols[1],cols[2],cols[4]))))
    raw = library.read_bytes()
    for name, matcher in (("routing-element", r"m_dev_element_enum_debug_string_tableE$"),):
        matches = [value for symbol,value in symbols.items() if re.search(matcher,symbol)]
        assert len(matches) == 1
        address, size = matches[0]
        with (output/f"enum-{name}.txt").open("w") as file:
            for number in range(size//8):
                pointer = pointers.get(address+number*8)
                if pointer is not None:
                    offset, start, count = next(row for row in ranges if row[1]<=pointer<row[1]+row[2])
                    i = offset + pointer - start
                    label = raw[i:raw.index(b"\0",i)].decode("ascii")
                    print(number,label,file=file)


if __name__ == "__main__":
    main()
