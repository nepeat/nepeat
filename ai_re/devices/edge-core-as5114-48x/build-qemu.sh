#!/usr/bin/env bash
set -euo pipefail

device_dir=$(cd -- "$(dirname -- "$0")" && pwd)
source_dir="$device_dir/.build/qemu-src"
source_archive=$(nix eval --raw nixpkgs#qemu.src.outPath)

nix build --no-link nixpkgs#qemu.src
if [[ ! -f "$source_dir/meson.build" ]]; then
    mkdir -p "$source_dir"
    tar -xf "$source_archive" -C "$source_dir" --strip-components=1
fi

cp "$device_dir/as5114.c" "$source_dir/hw/arm/as5114.c"
python3 - "$source_dir" <<'PY'
from pathlib import Path
import sys

arm = Path(sys.argv[1]) / "hw/arm"
meson = arm / "meson.build"
line = "arm_common_ss.add(when: 'CONFIG_AS5114', if_true: files('as5114.c'))\n"
content = meson.read_text().replace(line, "")
meson.write_text(content.replace("arm_common_ss = ss.source_set()\n",
                                 "arm_common_ss = ss.source_set()\n" + line, 1))

kconfig = arm / "Kconfig"
block = ("config AS5114\n    bool\n    default y\n"
         "    depends on TCG && ARM\n    select SERIAL_MM\n"
         "    select ARM_GIC\n\n")
content = kconfig.read_text().replace(block, "")
content = content.replace(block.replace("    select ARM_GIC\n", ""), "")
kconfig.write_text(block + content)
PY

if [[ ! -f "$source_dir/build/build.ninja" ]]; then
    (
        cd "$source_dir"
        nix develop nixpkgs#qemu -c ./configure \
            --target-list=aarch64-softmmu --disable-docs --disable-werror \
            --disable-gtk --disable-sdl --disable-vnc --disable-slirp \
            --disable-user --disable-linux-user --disable-bsd-user
    )
fi

nix develop nixpkgs#qemu -c ninja -C "$source_dir/build" qemu-system-aarch64
