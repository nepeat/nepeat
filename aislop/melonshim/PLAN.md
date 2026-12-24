# melonshim plan (refined)

reviewed and refined from the GPT brief `melonshim-implementation-plan.md`
(2026-12-16). sources checked against: rshim-user-space
`a0e15b63c7529f292e4c6141445299763bade600`, MelonDMA
`9f4f475355022ca6a889acc87eca78c84b2f47db` (local fork `~/git/melondma`), the
DriverKit 27.3 SDK headers, Apple's IOPCIFamily source, and the real card on
this Mac ([hw/macos-2026-12-16.md](hw/macos-2026-12-16.md)).

goal unchanged: an interactive Arm console on a BlueField-2 behind a
Thunderbolt PCIe enclosure on an Apple silicon Mac, with no mlx5 driver, then
deliberate reset, BFB delivery and honest install reporting.

## verdict on the brief

the brief is sound. its register offsets, FIFO arithmetic, framing, golden
fixture, ordering at boot release and upstream line references all check out
against the pinned source. its safety posture (no forced takeover, no reset on
console open, no replay of ambiguous writes, unknown stays unknown) is right
and is kept. what follows is what it got wrong, what it missed, and what the
hardware and SDK answered.

### checked and correct

| claim | evidence |
|---|---|
| BF2 RShim is `15b3:c2d3`, match by ID | `BLUEFIELD2_DEVICE_ID` in `rshim_pcie.c`; seen on this Mac |
| BAR0 offset is `addr \| (chan << 16)` for BF1/2 | `rshim_pcie_read` / `rshim_pcie_write` |
| fabric_dim at BAR0 + 0x10110 | `RSH_FABRIC_DIM 0x0110`, channel 1 |
| TMFIFO data/status 0x10a40/48 (Arm to host), 0x10a20/28 (host to Arm) | `rshim_regs.h` |
| boot FIFO 0x10408/0x10488 | `rshim_regs.h` |
| credit = 256 or 512, minus masked count, minus 3 | `rshim_fifo_tx_avail`, `rshim_write_delayed` |
| header: type, BE length, 4 control bytes, checksum; little-endian words; frame padded to 8, padding not in length | `rshim_tmfifo_msg_hdr_t`, `rshim_fifo_output` |
| golden `A` = `03 00 01 00 00 00 00 fc 41 00…` | test `test_golden_tx`, through the engine too |
| no checksum check on console RX; control checksum may be legacy zero | `rshim_fifo_input`, `rshim_fifo_msg_verify_checksum` |
| access check writes scratchpad1 | `rshim_access_check` |
| opening boot resets | `rshim_boot_open` |
| release selects eMMC *before* flushing the padded tail, and does not restore the old mode | `rshim_boot_release` |
| upstream scripts do not include a full `bfb-install` | true of the pinned tree |
| upstream line references in the reading map | all land on the named functions |

### wrong

1. **"SoC function, typically function 2".** on this card function 2 is
   `15b3:c2d1`; the RShim is function 3. matching by ID (as the brief also
   says) is the only correct rule.
2. **"reject persistent zero" is stricter than upstream, unlabelled.**
   upstream's access check carries on if fabric_dim stays zero (it only fails
   on the reset sentinel values). keeping the stricter rule, but it is a
   departure and is now documented as one.
3. **"Then do not impose a checksum on console RX"** is right, but upstream also
   never checks it on *network* frames. stated for both now.

### missing

1. **scratchpad6 and the NIC firmware reset handshake.** upstream's
   `rshim_pcie_check` sets bit 63 of scratchpad6 every timer tick to tell NIC
   firmware "an RShim driver is on PCIe", and `rshim_pcie_intr` then has to
   ACK reset requests over INTx. a driver that sets the bit and then does not
   answer can stall `mlxfwreset`-style resets. melonshim never reads or
   writes scratchpad6 (enforced by a test), so firmware never waits for it. the
   cost: a NIC reset can arrive unannounced. the core treats every
   sentinel-valued read as "card in reset" and keeps going.
2. **we must also *yield*.** the brief covers refusing to take a card another
   backend owns, but not the reverse: upstream owners poll scratchpad1 for
   `OSP_REQ` every 100 ms and hand over (ACK ten times, wait, go quiet). a BMC
   rshim issuing `FORCE_CMD` would otherwise hang. implemented, with one fix
   over upstream: scratchpad1 is read right before every keepalive write, so a
   keepalive never overwrites a request that just arrived.
3. **secure NIC mode is checked too late upstream.** `rshim_access_check`
   writes 0 to scratchpad1 before anything looks for the `LOCK` word. melonshim
   reads first and never writes a locked card.
4. **bfdump borrows the scratchpads.** keepalive is skipped while
   scratchpad3.dbg_cmd is set (upstream does this too, the brief did not say).
5. **boot open also writes outside channel 1**: it stops the Arm watchdog at
   channel 0xf offset 0. listed so the register trace review expects it.
6. **upstream's `rshim_reset_control` returns success without resetting** if
   the read of RESET_CONTROL returns a sentinel. melonshim reports that as
   an I/O failure and, at boot open, puts the boot mode back to eMMC.
7. **the final boot word has no credit check upstream.** melonshim checks
   credit before *any* finish-time write, so the mode-then-tail order stays
   upstream's and the tail cannot land in a full FIFO.
8. **console writes during boot vanish silently upstream** (`return count`).
   melonshim returns busy.
9. **unknown or oversized frames.** upstream drops the rest of its read buffer
   for an unknown type, and for an oversized network frame skips only the
   header word and then parses payload as headers. melonshim treats both as
   lost framing and resynchronises when the FIFO is next seen empty. counted.
10. **memory decode only.** upstream turns on bus mastering too; the RShim
    path has no DMA and polls, so the DEXT sets the memory bit and nothing else.
    `IOPCIDevice::Close` clears both on the way out.

### what the SDK and hardware answered

- **64-bit access exists.** DriverKit 27.3 has `IOPCIDevice::MemoryRead64` /
  `MemoryWrite64`. IOPCIFamily implements them as one 8-byte access (on arm64,
  reads may go through the host bridge's offload engine, still 8 bytes). so the
  brief's hard gate ("never fake a FIFO word with two 32-bit reads") is met by
  the API. it still has to be shown on the wire: see PR 2.
- **both are `void`.** a failed read returns all-ones, which the core already
  treats as a card in reset for control registers. **a failed write is
  invisible**, so "uncertain" is the honest default for a reset outcome, and
  confirmation comes from re-probing (uptime going backwards), never from the
  write call.
- `_CopyDeviceMemoryWithIndex` is refused on arm64 while the offload engine is
  on, so there is no mapped-BAR path; every access is a method call. fine at
  console rates.
- **the enclosure exposes `c2d3`.** the brief's first open question is
  settled for the AKiTiO Node on this M4 MacBook Air.

## where melonshim departs from upstream

all deliberate, all commented in `core/melonshim.c`:

| upstream | melonshim | why |
|---|---|---|
| writes scratchpad1 before checking for `LOCK` | reads first, never writes a locked card | locked means hands off |
| carries on when fabric_dim stays 0 | fails with not-ready, no writes | do not arbitrate on a card that is not answering |
| keepalive may overwrite an `OSP_REQ` | reads scratchpad1 before each keepalive | never lose a handover request |
| sets scratchpad6 bit 63, answers reset IRQs | never touches scratchpad6 | no handshake we cannot honour |
| reset-control read sentinel then "success" | reported as I/O error | nothing was written |
| tail boot word with no credit check | credit checked before any finish write | no write into a full FIFO |
| console write during boot discarded | busy | callers deserve to know |
| unknown type: drop read buffer; oversize net: parse payload as headers | desync until FIFO idle | bounded, counted |
| sleeps and blocks inside reads and writes | no sleeping; every wait is a state advanced by `ms_tick` | one lock per call, none across delays |

## components

```
core/     portable C11: codec, credit, ownership/yield, reset, boot. no OS headers
include/  ms_ucio.h: versioned user-client ABI shared by DEXT and bfctl
dext/     MelonShim.dext: one instance per c2d3, BAR0 private, 10 ms timer
host/     bfctl: list, status, console, reset, log, boot, net; bfsession
loader/   activation app (OSSystemExtensionRequest)
tests/    fake RShim with op trace, core tests, upstream constant checks
hw/       hardware baselines and, later, transcripts
```

rules kept from the brief: no raw BAR access for clients, one owner per card,
fixed-width IPC with a generation, typed outcomes (would-block, busy, locked,
detached, timeout, stale, not-owner, uncertain, yielded), reset and boot as
separate operations.

## delivery sequence and status

### PR 0: baseline. **hardware half done on macOS; Linux half optional**

- [x] macOS enumeration with and without driver binding: [hw/macos-2026-12-16.md](hw/macos-2026-12-16.md)
- [x] RShim function visible through the enclosure; BAR0 1 MiB 32-bit
- [x] build toolchain: Xcode 27.3, DriverKit SDK 27.3, `iig`
- [ ] Linux reference host with stock rshim: PCI IDs, firmware, mode, a console
  transcript. **optional now**: useful as a recovery path for PR 5, not needed
  for console bring-up. (a transcript cannot validate framing; the fake can.)
- [ ] code-signing identity and system-extension developer mode: see
  "needs you" in the README

### PR 1: portable codec and fake device. **done**

- `core/` + `tests/`: 1984 checks pass plain, and under ASan + UBSan with
  `-fno-sanitize-recover=all` (Xcode clang; CLT clang's ASan hangs on this macOS).
- covered: golden fixture (codec and through the engine), lengths 0/1/7/8/9/16/17/1023,
  embedded NUL, network frame between console frames, control frames good /
  legacy / bad checksum, zero words, unknown type and oversized network desync
  and recovery, every two-way tick split of a mixed stream plus 300 random
  multi-way splits with identical output.
- `make check-upstream` asserts every offset, mask, magic number and the
  mirrored timings against the pinned commit.

### PR 2: probe without claiming. **done, on hardware**

- DEXT matches `0xc2d315b3` only, `IOPCITunnelCompatible`, checks ID and
  BAR0 size, sets memory decode if off, takes one read-only snapshot, idles.
  probe reads: fabric_dim, scratchpad1, boot control, reset control, uptime,
  uptime POR, both FIFO status registers. never a data register, never
  scratchpad6. `test_probe_is_read_only` proves zero writes and no access while idle.
- `bfctl list`, `bfctl status`.
- **exit gate (hardware):**
  1. `bfctl status` shows fabric_dim non-zero, stable over repeated reads, not a sentinel;
  2. uptime increases between reads (proves live 64-bit reads, not a stuck value);
  3. both 32-bit halves of fabric_dim and uptime make sense (high half of uptime
     non-zero once the card has been up for a while, proving the access was not
     split or truncated);
  4. load/unload and cable replug leave the three NIC functions' state unchanged
     in `ioreg`; the unified log shows no RShim write before a claim.
- if (1) to (3) fail, stop: the 64-bit primitive is not demonstrated on this path.

### PR 3: ownership and interactive console. **working on hardware**

- claim = upstream access check: ~1 s of fabric_dim readiness, scratchpad1 to 0,
  1 s listening for another backend's keepalive, then our keepalive every 300 ms.
  busy if anyone answers. locked refused before any write. yield on `OSP_REQ`.
  release clears scratchpad1 only if it still holds the keepalive.
- one sync burst (empty network headers) after claim and after every reset,
  as upstream does on every PCIe attach. RX is not discarded.
- RX keeps draining while TX is stalled; an open console applies backpressure
  (bytes wait in the Arm side FIFO) instead of dropping; a closed console drains
  and drops like upstream.
- the DEXT releases the card if the owning process dies (`ClientGone`).
- **exit gate (hardware):** `bfctl console` shows a prompt; a harmless command
  echoes; Ctrl-C reaches the card; idle 10 minutes; open/close 20 times; second
  `bfctl` gets "another bfctl"; kill -9 of the owner releases; sleep/wake;
  cable pull idle and under `yes` output; `bfctl status` shows no
  desyncs and no bad reads in steady state; no reset happened (uptime
  monotonic). transcripts opt-in, secrets redacted.
- **not yet done:** terminal resize (the RShim console has no size channel;
  document `stty rows/cols` on the Arm side), BMC contention (needs a card with
  a BMC), measured CPU and latency at 10 ms polling.

### PR 4: boot status and deliberate reset. **working on hardware**

- core: `ms_reset` keeps RESET_CONTROL's upper word and writes the key; no
  register access for 5 s; then polls readiness up to 30 s; reports
  done / observed (uptime went backwards) / uncertain; never repeats. tested
  incl. the card never coming back.
- to add: selectors behind a separate entitlement
  (`com.melondma.rshim.control`), `bfctl reset --confirm` with a fresh
  identity check (generation + subsystem + uptime captured first), pre-state
  saved, and the result printed as three facts, not one verdict.
- hardware test on a card with independent recovery (BMC or Linux rshim host).

### PR 5: stream one prebuilt BFB. **working on hardware (full install done)**

- core: begin (FIFO reset, boot mode 0, watchdog off, reset, 5.5 s wait with no
  access), write (credit-based, 0 to 7 byte carry, would-block, 300 s
  no-progress timeout, an ambiguous word marks the stream failed, never
  replayed), finish (credit, eMMC, padded tail, read back), abort (tail dropped,
  eMMC selected and verified, `needs_reset` reported). tested for every
  remainder 0 to 7, zero credit, timeout, ambiguous write, failed mode write,
  unplug mid-stream.
- to add: the four selectors (entitled as above), `bfctl boot --dry-run`
  (target identity, hash, length, provenance, power, recovery plan; opens
  nothing), file kept open and re-hashed at the end, explicit confirmation,
  progress, and the five-way result (transfer, Arm boot seen on console,
  installer completion, firmware versions, unknowns).
- the hardware run waits for a recovery path. **do not flash this card from a
  test.**

### PR 3b: `/dev/cu.*` serial device. **roadmap**

SerialDriverKit (`IOUserSerial`, in the DriverKit 27.3 SDK) so `screen`,
`tio`, `picocom` and `cu` work without bfctl. tty open (`HwActivate`) =
claim, close (`HwDeactivate`) = release; busy/locked as open errors; DCD up
while owned, dropped on yield (the terminal sees a hangup); baud, flow control
and modem lines accepted and ignored; break forwarded, **never** a reset.
needs `com.apple.developer.driverkit.family.serial` and a second service
sharing the card with the user client.

### PR 7: tmfifo network, for management. **working on hardware**

the RShim also carries the Arm's `tmfifo_net0` (type 1 frames). `bfctl net`
puts it on a macOS `utun`: no new entitlement, no second DEXT, root only to make
the interface. it is for ssh/scp, config, and whatever UEFI asks for, not for
traffic.

- **core:** one 64 KiB frame ring each way next to the console's. a received
  frame becomes visible whole or not at all; when nobody reads, whole frames are
  dropped and counted, so the network can't stall the console. on transmit the
  two take turns, frame by frame.
- **DEXT (0.0.8):** NetOpen / NetClose / NetRead / NetWrite. one net client per
  card, *beside* the console's owner. they share one claim, held while either is
  there. if only the net client is left the console output is drained and
  dropped. the 10 ms timer alone would cap the 2 KiB FIFO at 200 KB/s, so NetRead
  also pumps the FIFOs, and NetWrite starts a pump on its own queue that keeps
  the FIFO fed while bfctl gathers the next packets.
- **host/net.c:** utun is IP only, so bfctl adds and strips Ethernet headers,
  answers ARP for 192.168.100.1, learns the card's MAC from its frames, and
  answers its DHCP (always .2; `--bootfile` for UEFI PXE or HTTP boot; no router,
  no DNS). only packets from the card's own address reach the Mac. root is
  dropped once the utun is up. IPv4 only: the card's IPv6 is ignored.
- `bfctl net --ping N` runs the same path without the utun or root.
- `SIGUSR1` makes `bfctl net` start the rebuilt binary in place with the same
  utun: no root, ssh sessions survive. (a DEXT swap is survived as well.)
- **throughput, and why it stops there:** Mac to card 270 Mbit/s TCP, 281 UDP.
  that is the bus: one posted write per 8-byte word, 0.22 us each, and the Arm
  empties the FIFO faster than that. card to Mac 25 Mbit/s, the bus again: the Mac
  has to *read* each word, a read takes 2.1 to 2.4 us, and issuing 2, 4 or 8 at once
  doesn't help (`bfctl bench --threads`), so 30 Mbit/s is the ceiling. more than
  this needs DMA, i.e. the fiber driver below.
- **both ways at once:** 53 to the card next to 20 from it. together they fill the
  bus; reads take about 80 % of its time.
- **the utun queue:** a utun holds one packet for its reader unless
  `UTUN_OPT_MAX_PENDING_PACKETS` says otherwise. with the default, `bfctl net` got
  one packet per turn of its loop: 140 Mbit/s alone, and under 1 Mbit/s next to a
  receive stream, where a turn takes 4 ms. it now asks for a full NetWrite batch.
- a console client that stops reading still holds back the shared FIFO, and the
  network with it.
- not done: waking the reader (it polls at 1 ms while busy, 10 ms idle), NAT for
  the card, IPv6.

### Fiber: a network driver for the ConnectX side. **roadmap, in MelonDMA**

the SFP28 ports are not reachable through the RShim. real traffic goes through
the card's ConnectX-6 Dx host functions (`15b3:a2d6`, functions 0 and 1), which
need an mlx5 Ethernet driver on the Mac. that belongs in MelonDMA as an extension,
not here: it already has the mlx5 command queue, event queues and memory
registration, and it owns ConnectX functions.

```
Mac  en?  <- NetworkingDriverKit -> a2d6 PF0 == pf0hpf on the Arm -> OVS bridge -> p0 (SFP28)
```

- **driver:** a DEXT with an `IOUserNetworkEthernet` service (in the DriverKit
  27.3 SDK) over Melon's mlx5 core: NIC vport context, TIS/TIR/RQT, one SQ and one
  RQ to start, then checksum offload, RSS and TSO. "kernel module" here means a
  DEXT; a kext would need reduced security and buys nothing known yet.
- **matching:** Melon matches 1015/1017/1019 today. `a2d6` has to be added to the
  personality, the entitlement and the HCA table, and its capabilities checked
  rather than assumed from ConnectX-5.
- **card side:** in DPU mode the Arm owns the switch. pf0hpf/pf1hpf are up and
  bridging them to p0/p1 is OVS configuration, done over `bfctl net`.
- **needs:** Apple's networking-family entitlement (local builds get by with the
  current developer setup, as melonshim does), an SFP28 module with link, and an
  answer to who owns the function when RDMA and Ethernet are both wanted.
- **first steps:** (1) read-only probe of `a2d6` from the Mac: initialisation
  segment, firmware version, HCA capabilities; (2) bring up the command queue;
  (3) one queue pair of SQ/RQ and ARP to the Arm; (4) the bridge to p0.
- the enclosure is Thunderbolt 3, so its PCIe link is the ceiling, below 2x25G.

### PR 6: installer and firmware policy. **unchanged from the brief**

obtain the NVIDIA `bfb-install` matching the target BSP before composing
`bf.cfg`; compare streams offline with dummy credentials; keep NIC firmware
policy explicit (`WITH_NIC_FW_UPDATE=no` only for bundles that document it).
the brief's cautions stand.

## compatibility matrix

| Mac | macOS | enclosure | board | firmware | BMC | functions seen | RShim readable | console |
|---|---|---|---|---|---|---|---|---|
| Mac16,12 M4 Air | 27.2.1 (26B131) | AKiTiO Node TB3 fw 25.1 | 15b3:0129 rev 1 | ? | none seen (sp1 = 0) | a2d6, a2d6, c2d1, c2d3 | yes (fabric_dim 0x13922; uptime regs read 0 on BF2) | pending |
