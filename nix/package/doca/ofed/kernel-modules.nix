# The kernel's own modules without those that mlnx-ofed-kernel replaces and
# those that depend on them. An in-tree RDMA module running against OFED's
# ib_core would use structures with a different layout, and with
# CONFIG_MODVERSIONS off the kernel would not notice.
{
  lib,
  runCommand,
  kernel,
  mlnx-ofed-kernel,
}:

let
  dir = "lib/modules/${kernel.modDirVersion}";
in
runCommand "linux-${kernel.version}-modules-without-mlx5-rdma" { } ''
  mkdir -p $out/lib/modules
  cp -rs --no-preserve=mode ${lib.getOutput "modules" kernel}/${dir} $out/lib/modules/

  find ${mlnx-ofed-kernel} -name '*.ko.xz' -printf '%f\n' > replaced
  # modules.dep lists all dependencies, not only the direct ones.
  awk '
    function name(path) { sub(/.*\//, "", path); gsub(/-/, "_", path); return path }
    NR == FNR { replaced[name($1)]; next }
    {
      sub(/:/, "")
      for (i = 1; i <= NF; i++)
        if (name($i) in replaced) { print $1; next }
    }
  ' replaced $out/${dir}/modules.dep > $out/removed
  [ -s $out/removed ]

  cd $out/${dir}
  xargs rm < $out/removed
  sed 's/\.xz$//' $out/removed | grep -vxFf - modules.order > order
  mv order modules.order
''
