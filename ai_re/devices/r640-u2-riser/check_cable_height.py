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
        passed = True
        upright_z = None
        for name, part in [("upright", "cable"), ("quarter-turn concept", "rolled_cable")]:
            low, high = export_bounds(part, temp)
            fits = low[2] >= base[2] and high[2] <= top[2]
            print(f"{name}: Z {low[2]:.3f} to {high[2]:.3f} mm · "
                  f'static cable envelope {"PASS" if fits else "FAIL"}')
            if part == "cable":
                passed = fits
                upright_z = (low[2], high[2])
        low, high = mesh_bounds(ROOT / "front-clearance-gauge.stl")
        # The gauge contains 15 mm datum faces as well as the outside of the plug.
        expected = (min(base[2], upright_z[0]), max(top[2], upright_z[1]))
        gauge_ok = all(math.isclose(a, b, abs_tol=0.01)
                       for a, b in zip(expected, (low[2], high[2])))
        print(f"exported gauge Z {low[2]:.3f} to {high[2]:.3f} mm · "
              f"depth {high[1] - low[1]:.2f} mm · "
              f'Z agrees with assembly {"YES" if gauge_ok else "NO"}')
        return 0 if passed and gauge_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
