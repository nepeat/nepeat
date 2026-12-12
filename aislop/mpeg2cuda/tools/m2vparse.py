#!/usr/bin/env python3
"""Trace the macroblocks of one picture and slice row in mpeg2_cuda output."""
import argparse
from pathlib import Path

from m2vcheck import Bits, Checker


def parse(path, pic_index, row, quiet=False):
    class SliceTrace(Checker):
        found = False

        def slice(self, data, slice_row):
            if self.pic != pic_index or slice_row != row:
                return
            self.found = True
            print(f"picture {self.pic} type {'IPB'[self.ptype - 1]} fcode {self.fcode} "
                  f"fpfd {self.fpfd} slice {row} q {Bits(data).get(5)}")
            super().slice(data, row)

    trace = SliceTrace(verbose=not quiet)
    trace.run(Path(path).read_bytes(), max_pictures=pic_index + 1)
    if not trace.found:
        raise ValueError(f"no slice {row} in picture {pic_index}")
    if trace.errors:
        raise ValueError(trace.errors[0])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file")
    parser.add_argument("picture", type=int)
    parser.add_argument("row", type=int)
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()
    parse(args.file, args.picture, args.row, args.quiet)
