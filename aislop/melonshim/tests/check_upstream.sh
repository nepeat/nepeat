#!/bin/sh
# Constants that live in rshim.h / rshim.c / rshim_pcie.c rather than in
# rshim_regs.h. Compares ms_regs.h with the pinned upstream sources.
set -eu
src=$1
here=$(dirname "$0")/../core/ms_regs.h
fail=0
up() { # file name -> value
  sed -n "s/^#define[[:space:]]\{1,\}$2[[:space:]]\{1,\}\([^[:space:]/]*\).*/\1/p" "$src/$1" | head -1
}
ours() {
  sed -n "s/^#define[[:space:]]\{1,\}$1[[:space:]]\{1,\}\([^[:space:]/]*\).*/\1/p" "$here" | head -1
}
cmp() { # ours upstream-file upstream-name
  a=$(ours "$1" | sed 's/u*ll*$//; s/u$//'); b=$(up "$2" "$3" | sed 's/ULL$//; s/ull$//')
  if [ "$(printf '%d' "$a")" != "$(printf '%d' "$b")" ]; then
    echo "MISMATCH $1=$a vs $3=$b ($2)"; fail=1
  else
    echo "ok $1 = $3 = $b"
  fi
}
cmp MS_PCI_VENDOR_MELLANOX rshim_pcie.c TILERA_VENDOR_ID
cmp MS_PCI_DEVICE_BF2_RSHIM rshim_pcie.c BLUEFIELD2_DEVICE_ID
cmp MS_BF2_BAR0_SIZE rshim_pcie.c PCI_RSHIM_WINDOW_SIZE
cmp MS_TM_FIFO_WORDS rshim.h RSH_TM_FIFO_SIZE
cmp MS_BOOT_FIFO_WORDS rshim.h RSH_BOOT_FIFO_SIZE
cmp MS_FIFO_SPACE_RESERVE rshim.c RSHIM_FIFO_SPACE_RESERV
cmp MS_SP1_KEEPALIVE rshim.c RSHIM_KEEPALIVE_MAGIC_NUM
cmp MS_SP1_OSP_REQ rshim.c RSHIM_OSP_REQ_MAGIC_NUM
cmp MS_SP1_OSP_ACK rshim.c RSHIM_OSP_ACK_MAGIC_NUM
# Timings the core mirrors.
grep -q 'define RSHIM_KEEPALIVE_PERIOD 300' "$src/rshim.c" || { echo "keepalive period changed"; fail=1; }
grep -q 'define RSHIM_OSP_MGT_INTERVAL_MS        100' "$src/rshim.c" || { echo "OSP interval changed"; fail=1; }
grep -q 'int rshim_pcie_reset_delay = 5;' "$src/rshim.c" || { echo "PCIe reset delay changed"; fail=1; }
grep -q 'int rshim_boot_timeout = 300;' "$src/rshim.c" || { echo "boot timeout changed"; fail=1; }
exit $fail
