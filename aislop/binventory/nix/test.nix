{ pkgs }:
let
  probe = (pkgs.callPackage ./package.nix { }).overrideAttrs {
    postPatch = "cp ${./probe.mjs} src/daemon/main.ts";
  };
in
pkgs.testers.runNixOSTest {
  name = "binventory-printer";
  requiredFeatures.kvm = false;
  nodes.machine = { lib, ... }: {
    imports = [ ./module.nix ];
    system.stateVersion = "26.11";
    services.binventory-printer = {
      enable = true;
      package = probe;
      appUrl = "https://inventory.example.org";
      keyFile = "/run/test-key";
      zebraProfilesFile = "/run/test-profiles";
      printerNetworks = [ "127.0.0.1/32" ];
      usbBindings."5" = {
        kind = "zebra";
        vid = "face";
        pid = "0101";
        serial = "TEST-5";
      };
    };
    systemd.services.binventory-printer.wantedBy = lib.mkForce [ ];
  };
  testScript = ''
    from datetime import timedelta

    machine.start()
    machine.wait_for_unit("multi-user.target")
    machine.succeed(
        "install -d /run/systemd/timesync && touch /run/systemd/timesync/synchronized",
        "umask 077; printf test-only >/run/test-key; printf '{}' >/run/test-profiles",
        "modprobe dummy_hcd",
        "modprobe g_printer idVendor=0xface idProduct=0x0101 iSerialNum=TEST-5",
    )
    machine.wait_for_file("/dev/usb/lp0")
    machine.wait_until_succeeds("test $(stat -c %G /dev/usb/lp0) = binventory-usb", timeout=timedelta(minutes=3))
    machine.succeed("systemctl start binventory-printer.service")
    machine.wait_for_unit("binventory-printer.service")
    machine.succeed("timeout 90 sh -c 'exec 3<>/dev/g_printer0; test $(head -c 4 <&3) = ping && printf pong >&3'")
    machine.wait_until_succeeds("test -e /var/lib/binventory-printer/ok", timeout=timedelta(seconds=30))
    machine.succeed("test $(stat -Lc %a /var/lib/binventory-printer) = 700")
    machine.succeed("systemctl is-active binventory-printer.service")
  '';
}
