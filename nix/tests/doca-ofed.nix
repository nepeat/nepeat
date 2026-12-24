# Checks the kernel modules of the bf2 machine with hardware.docaOfed on:
# every mlx5 and RDMA module is NVIDIA's, nothing of the kernel's own that
# depends on them is left, and everything else is what the machine has with
# the option off. Loading them is tests/doca-ofed-vm.nix.
{ bf2 }:

let
  inherit (bf2) pkgs;

  systemWith =
    settings: (bf2.extendModules { modules = [ { hardware.docaOfed = settings; } ]; }).config;

  off = bf2.config;
  on = systemWith { enable = true; };
  mstOnly = systemWith {
    enable = true;
    components = [ "mst" ];
  };

  inherit (off.boot.kernelPackages) kernel;
in
assert !off.hardware.docaOfed.enable;
assert on.boot.kernelPackages.kernel.outPath == kernel.outPath;
pkgs.runCommand "doca-ofed-check" { nativeBuildInputs = [ pkgs.kmod ]; } ''
  fail() { echo "$1" >&2; exit 1; }
  # Prints "<path in the module tree> <file it really is>" for every module.
  modules() { (cd $1/lib/modules/${kernel.modDirVersion}; find -L . -name '*.ko.xz' -printf '%P ' -exec readlink -f {} \; | sort); }
  names() { sed 's/ .*//; s/.*\///; s/\.ko\.xz$//; s/-/_/g' "$@" | sort; }

  off=${off.system.modulesTree}
  on=${on.system.modulesTree}
  modules $off > off
  modules $on > on

  grep '^updates/mlnx-ofed/' on > ofed
  names ofed > ofed-names
  for module in mlx5_core mlx5_ib mlx5_dpll mlx5_fwctl mlx5_vfio_pci mlxdevm mlxfw mlx_compat \
    ib_core ib_cm ib_ipoib ib_umad ib_uverbs iw_cm rdma_cm rdma_ucm; do
    grep -qx $module ofed-names || fail "$module is not NVIDIA's"
  done

  # One build, for this kernel, without empty modules.
  while read -r path file; do
    case "$(modinfo -F description $file)" in *dummy*) fail "$path is empty" ;; esac
    [ "$(modinfo -F vermagic $file | cut -d' ' -f1)" = ${kernel.modDirVersion} ] || fail "$path is for another kernel"
  done < ofed
  [ "$(sed 's/.* //; s/\/lib\/modules\/.*//' ofed | sort -u | wc -l)" = 1 ] || fail "OFED modules come from several builds"

  # No name exists twice, and nothing in-tree depends on NVIDIA's modules.
  names on | uniq -d > twice
  [ ! -s twice ] || fail "modules with two candidates: $(cat twice)"
  awk '
    function name(path) { sub(/.*\//, "", path); sub(/\.ko.*/, "", path); gsub(/-/, "_", path); return path }
    NR == FNR { ofed[$1]; next }
    /^kernel\// { sub(/:/, ""); for (i = 1; i <= NF; i++) if (name($i) in ofed) print $1, "->", $i }
  ' ofed-names $on/lib/modules/*/modules.dep > mixed
  [ ! -s mixed ] || fail "in-tree modules mixed with NVIDIA's: $(cat mixed)"

  # Every symbol the modules use exists in the kernel or in a module.
  depmod -n -e -F ${kernel.dev}/lib/modules/${kernel.modDirVersion}/build/System.map \
    -b $on -C $on/etc/depmod.d ${kernel.modDirVersion} 2>&1 > /dev/null | grep -i "unknown symbol\|needs" > unresolved || true
  [ ! -s unresolved ] || fail "$(cat unresolved)"

  # What is left of the kernel's own modules is unchanged, and it has all of
  # the platform drivers that lead back into the card.
  grep '^kernel/' on > on-kernel
  names on-kernel > on-kernel-names
  comm -13 off on-kernel > changed
  [ ! -s changed ] || fail "in-tree modules changed: $(cat changed)"
  for module in dw_mmc_bluefield mmc_block mlxbf_gige gpio_mlxbf2 mlxbf_bootctl pwr_mlxbf i2c_mlxbf mlxbf_pmc bluefield_edac; do
    grep -qx $module on-kernel-names || fail "platform driver $module is missing"
  done
  cmp $off/lib/modules/*/modules.builtin $on/lib/modules/*/modules.builtin
  grep -q /mlxbf-tmfifo.ko $on/lib/modules/*/modules.builtin || fail "mlxbf-tmfifo is not built in"

  # With only the MST modules, everything else stays the kernel's.
  modules ${mstOnly.system.modulesTree} > mst-only
  comm -13 off mst-only | sed 's/ .*//' > added
  printf '%s\n' updates/kernel-mft/mst_pci.ko.xz updates/kernel-mft/mst_pciconf.ko.xz | cmp - added
  [ -z "$(comm -23 off mst-only)" ] || fail "the mst component removed modules"

  echo "in-tree modules removed:"
  comm -23 off on-kernel | sed 's/ .*//' | tee $out
''
