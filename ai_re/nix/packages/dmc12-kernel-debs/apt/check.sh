#!/usr/bin/env bash
set -euo pipefail
tests=$(realpath "$(dirname "$0")/..")
run=(podman run --rm --arch arm64 -v "$tests:/tests:ro")
trixie=localhost/dmc12-test-trixie
case "${1:-}" in
    prepare)
        for suite in bookworm trixie noble; do
            base=debian:$suite-slim
            if [[ $suite == noble ]]; then base=ubuntu:noble; fi
            podman build --platform linux/arm64 --build-arg "BASE=docker.io/library/$base" \
                -t "localhost/dmc12-test-$suite" "$tests/apt"
        done
        ;;
    kernel)
        candidate=$(realpath "$2")
        work=$(mktemp -d)
        trap 'rm -rf "$work"' EXIT
        cd "$work"
        "${run[@]}" --network none -v "$candidate:/candidate:ro" --user 1000:1000 \
            "$trixie" bash /tests/test-apt.sh /candidate
        "${run[@]}" -v "$work:/work" -w /work "$trixie" apt-get download \
            busybox-static iptables ufw libc6 libxtables12 libmnl0 libnftnl11
        for deb in ./*.deb; do dpkg-deb -x "$deb" guest; done
        check_suite() {
            local suite=$1
            mkdir "$work/$suite"
            "${run[@]}" --network none -v "$candidate:/candidate:ro" -v "$work/$suite:/work" \
                "localhost/dmc12-test-$suite" bash -euc '
                gcc --version | head -1
                dkms --version
                printf "MODULES=list\nCOMPRESS=gzip\n" >/etc/initramfs-tools/conf.d/test
                echo dummy >>/etc/initramfs-tools/modules
                bash /tests/test-dkms.sh /candidate
                release=$(dpkg-deb -f /candidate/linux-image-[0-9]*.deb Package)
                release=${release#linux-image-}
                test -s "/boot/initrd.img-$release"
                probe=$(modinfo -k "$release" -n dmc12_probe)
                case "$probe" in
                    *.xz) xz -dc "$probe";;
                    *.zst) zstd -dc "$probe";;
                    *.ko) cat "$probe";;
                    *) exit 1;;
                esac > /work/probe.ko'
            bash "$tests/test-boot.sh" "$candidate" guest/usr/bin/busybox guest "$suite/probe.ko"
            echo "$suite passed"
        }
        suites=(bookworm trixie noble)
        pids=()
        for suite in "${suites[@]}"; do
            check_suite "$suite" >"$suite.log" 2>&1 &
            pids+=("$!")
        done
        status=0
        for i in "${!suites[@]}"; do
            wait "${pids[i]}" || status=1
            cat "${suites[i]}.log"
        done
        exit "$status"
        ;;
    upgrade)
        for policy in automatic pinned; do
            "${run[@]}" --network none -v "$(realpath "$2"):/old:ro" -v "$(realpath "$3"):/new:ro" \
                "$trixie" bash /tests/apt/test-client.sh "$policy"
        done
        ;;
    public)
        "${run[@]}" -v "$(realpath "$2"):/public:ro" "$trixie" bash /tests/apt/test-client.sh
        ;;
    *) echo "usage: $0 prepare | kernel OUTPUT | upgrade OLD NEW | public RELEASE" >&2; exit 2;;
esac
