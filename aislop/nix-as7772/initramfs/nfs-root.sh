# Sourced by /init with the kernel command line on stdin.
IFS= read -r cmdline
NFSROOT=
NFSOPT=
set -f
for option in $cmdline; do
  case "$option" in
    nfsroot=*) NFSROOT=${option#nfsroot=} ;;
    nfsopts=*) NFSOPT=${option#nfsopts=} ;;
  esac
done
set +f
: "${NFSROOT:=192.168.1.99:/exports/as7772}"
: "${NFSOPT:=vers=3,tcp,nolock}"
