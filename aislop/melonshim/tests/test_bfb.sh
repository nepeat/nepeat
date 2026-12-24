#!/bin/sh
# bfctl bfb info against streams built by NVIDIA's mlx-mkbfb.
# usage: test_bfb.sh BFCTL MLX_MKBFB WORKDIR
set -eu
bfctl=$1; mkbfb=$2; w=$3
rm -rf "$w"; mkdir -p "$w"
head -c 1000 /dev/urandom > "$w/bl2"; head -c 4097 /dev/urandom > "$w/bl31"
head -c 333 /dev/urandom > "$w/uefi"; printf 'BlueField test info v1' > "$w/info"
head -c 70000 /dev/urandom > "$w/kernel"
python3 -I "$mkbfb" --bl2 "$w/bl2" --bl31 "$w/bl31" --bl33 "$w/uefi" --info "$w/info" \
  --image "$w/kernel" "$w/t.bfb"
python3 -I "$mkbfb" -c "$w/t.bfb" >/dev/null
"$bfctl" bfb info "$w/t.bfb" > "$w/out1"
grep -q "5 images" "$w/out1" && grep -q "all 5 image CRCs ok" "$w/out1" && grep -q "BlueField test info v1" "$w/out1"
! grep -q "trailing" "$w/out1"
printf 'ubuntu_PASSWORD=x\nWITH_NIC_FW_UPDATE=no\n' > "$w/bf.cfg"
cat "$w/t.bfb" "$w/bf.cfg" > "$w/tc.bfb"
"$bfctl" bfb info "$w/tc.bfb" > "$w/out2"
grep -q "trailing data after the image chain: 40 bytes (text" "$w/out2"
cp "$w/t.bfb" "$w/bad.bfb"
printf '\377' | dd of="$w/bad.bfb" bs=1 seek=2000 conv=notrunc 2>/dev/null
if "$bfctl" bfb info "$w/bad.bfb" > "$w/out3"; then echo "corrupt BFB accepted"; exit 1; fi
grep -q "BAD" "$w/out3"
head -c 5000 "$w/t.bfb" > "$w/short.bfb"
if "$bfctl" bfb info "$w/short.bfb" > "$w/out4"; then echo "truncated BFB accepted"; exit 1; fi
grep -q "truncated" "$w/out4"
echo "bfb info: 4 cases ok"
