"""Measure installed Z extents in millimetres from the OpenSCAD model and rack gauge."""

import math
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
TRIANGLE = struct.Struct("<12fH")


def mesh_bounds(path):
    data = path.read_bytes()
    count = struct.unpack_from("<I", data, 80)[0]
    if not count or len(data) != 84 + count * TRIANGLE.size:
        raise ValueError(f"expected a nonempty binary STL at {path}")
    lower = [math.inf] * 3
    upper = [-math.inf] * 3
    for face in TRIANGLE.iter_unpack(memoryview(data)[84:]):
        for axis in range(3):
            coords = face[3 + axis : 12 : 3]
            lower[axis] = min(lower[axis], *coords)
            upper[axis] = max(upper[axis], *coords)
    return lower, upper


def export_bounds(part, temp):
    dest = temp / f"{part}.stl"
    subprocess.run(
        ["openscad", "--hardwarnings", "--export-format", "binstl", "-o", str(dest),
         "-D", f'part="{part}"', str(ROOT / "enclosure.scad")],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    return mesh_bounds(dest)


def main():
    with TemporaryDirectory() as work:
        temp = Path(work)
        base, top = export_bounds("host", temp)
        print(f"drive frame Z {base[2]:.3f} to {top[2]:.3f} mm")
        low, high = export_bounds("cable", temp)
        for label, observed, expected in (
            ("frame bottom",base[2],0), ("frame top",top[2],15),
            ("parked plug bottom",low[2],1.81), ("parked latch top",high[2],10.51),
        ):
            if not math.isclose(observed,expected,abs_tol=.01):
                raise ValueError(f"{label} measured {observed:.3f} mm, expected {expected:.3f}")
        assert base[2] <= low[2] < high[2] <= top[2]
        lower, upper = mesh_bounds(ROOT / "front-clearance-gauge.stl")
        depth = upper[1]-lower[1]
        assert math.isclose(depth,108.37,abs_tol=.02)
        assert math.isclose(lower[2],0,abs_tol=.01) and math.isclose(upper[2],15,abs_tol=.01)
        # The 7.50 mm housing can extend up from a mating axis inside the body.
        # Apply the lower-surface offset only to the lower bound.
        conservative = (2.22+2.19-.08-2.60, 2.22+2.19+.08+7.50)
        assert 1 < conservative[0] and conservative[1] < 13.50
        print(f"parked cable and latch Z {low[2]:.2f} to {high[2]:.2f} mm")
        print(f"housing bound at fixed board height {conservative[0]:.2f} to {conservative[1]:.2f} mm")
        print(f"drive-height fit passes in CAD; rack gauge depth {depth:.2f} mm")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
