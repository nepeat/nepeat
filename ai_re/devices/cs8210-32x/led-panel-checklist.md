# Map the CS8210 port LEDs

At 400G, cages 3 and 17 showed one steady purple lamp at position 1. At 4×100G,
cage 31 showed one lamp per linked subport. Software colour control, the order
of the RGB bits and blink behaviour remain open. [Register evidence](evidence/rust-h2/01-led-walk.txt)

## Offline register map

The Briggs SDK's `configs/sku/innovium.77701_A` and the SONiC `innovium.77700_A`
have the same SHA-256, `d6d81358d99820d8f2e1ae497263baab025f0345261fc1036636ce84aecd09e9`.
Joining the six ordinary SerDes group ranges in that SKU with the board lane map
gives an IB and PIC index for 30 cages. All 90 corresponding register names and
offsets occur in H1. The archived vendor shell log independently names the same
IB and PIC for cages 1–12. [Board lane map](../../nix/modules/switch/sonic/port-maps/celestica-cs8210-32x.nix) · [H1 readbacks](evidence/rust-h1/13-led-r1-table.txt) · [Vendor trace](analysis/research/ifcs-log-20261110/CLS-SHELL-SERVER.nonspam.txt.gz)

The five PIC columns give the front-panel cage numbers.

| IB | SerDes groups | PIC 0 | PIC 1 | PIC 2 | PIC 3 | PIC 4 |
|---:|---|---:|---:|---:|---:|---:|
| 0 | 0–4 | 26 | 11 | 12 | 31 | 32 |
| 1 | 10–14 | 16 | 27 | 28 | 7 | 8 |
| 2 | 26–30 | 1 | 2 | 19 | 20 | 13 |
| 3 | 16–20 | 23 | 24 | 5 | 6 | 15 |
| 4 | 21–25 | 21 | 22 | 14 | 3 | 4 |
| 5 | 5–9 | 18 | 9 | 10 | 29 | 30 |

| Cage | SerDes group | IB / PIC | Shift mask | Colour mask | Software override |
|---|---:|---|---|---|---|
| 3 | 24 | 4 / 3 | `0x135cc` | `0x136ac` | `0x1378c` |
| 31 | 3 | 0 / 3 | `0x1354c` | `0x1362c` | `0x1370c` |
| 32 | 4 | 0 / 4 | `0x13550` | `0x13630` | `0x13710` |

Each column starts at `0x13540`, `0x13620` or `0x13700` and adds
`0x20 × IB + 4 × PIC`. Apply this only to the ordinary groups. Cage 17
(group 15) uses logical IB1/PIC5 and cage 25 (group 31) uses IB0/PIC5.
The ASIC LED table exposes PICs 0–4 under IB0–5 and three extra entries under
IB6. The LED indices for both shared groups and AUX remain unresolved. The
table above identifies register addresses. Their effects on individual lamps
still need evidence.

## Bench replay

Use the 3↔17 copper loop first. Cages 31 and 32 are also linked on a DAC.

1. On the workstation, preview the masks with
   `python3 scripts/led_panel.py --slot 0 1 2 3 4 5 6 7 --code 1`
   from this device directory. The default only prints the proposed writes.
2. During a maintenance window, place [led_panel.py](scripts/led_panel.py) on
   the switch. Confirm the front-panel cables are bench loops and have someone
   watch the cage. The command below **stops SONiC and interrupts forwarding**
   for the duration of the batch. Run it from a root terminal on the CS8210,
   in the directory containing the script. The running watchdog provides Python.

   ```sh
   watchdog=$(systemctl show -p MainPID --value sonic-cs8210-ifcs-watchdog.service)
   python=$(readlink -e "/proc/$watchdog/exe") || exit 1
   systemd-run --scope -p MemoryMax=2G "$python" led_panel.py --observe --slot 0 1 2 3 4 5 6 7 --code 1
   ```

3. Record the baseline. At each `LOOK NOW` prompt note link state, actual cage,
   LED position 1–4, colour and blink rate. A port event with `oper 1` means link up. Compare the 20 s test phase with
   the 10 s restore phase. If the link flaps, mark that observation inconclusive.
4. For a comparison on the same slot in one maintenance window, use `--slot 0 --code 2 3`. Each code gets its own test, restore and transcript. For cage 3, `--all-slots --code 1 2 3` tests each code across all eight slots together. On a slot with a visible response,
   compare the same code with `--colour-bit 0`, `1`, and `2` to identify RGB order.
   Try `--blink` with that slot and code to check timer-dependent behaviour.
   For `--cage 31`, watch adjacent cage 32 too and record which cage reacts.

For the outstanding cage 3 colour check, preview
`python3 scripts/led_panel.py --clear-colour-bit 0 1 2` on the workstation.
Each phase clears one bit of `0x136ac` and restores it before the next phase.
The tool accepts bits 0–23. The test compares all six watched words with the
expected single change. Bits 0–2 are a first sample. The output channel and
lamp for each bit are unknown. Adding `--observe` incurs the same forwarding
interruption as the other bench tests.

Workstation verification covered all 24 dry-run masks. The Rust SAI runner
with simulated registers passed the test/restore sequence for bits 0 and 23.
An injected step failure and an unexpected change in another watched word
each triggered restoration. An already-clear bit stopped at baseline. Panel
observations for this colour-mask-only mode are pending.

### Cage 3 observations, 2026-11-30

All entries used the 3↔17 DAC at 400G. The observer numbers the lamps 1–4.

| Register slot | Override code | Panel observation |
|---|---|---|
| 0 | 1 | Only LED 1 purple was reported during the walk. The observer did not distinguish the override from the restore. |
| 0 | 2 and 3, tested separately | Only LED 1 lit, steady purple, during each override. |
| All eight together | 1, 2 and 3, tested separately | Only LED 1 lit, steady purple, in all three windows. |

In the first 15-second blue test on cages 1–16, the observer saw blue across the bank and reported only LED 1 blue on cage 3. All three DAC loops passed routed pings after the controller returned to stream mode.

After the blue test, the observer checked cage 17 in normal stream mode. Only LED 1 was lit, steady purple. This matched cage 3 at the other end of the same 400G DAC, across the two panel controllers.

On the second pass, the observer watched cage 3 for each 20-second group colour. The controller for cages 1–16 read back test mode and the selected colour in every window. Cages 17–32 stayed in stream mode.

| Group colour | Register 0x0a | Cage 3, observed |
|---|---|---|
| White | 0x00 | All four white |
| Red | 0x06 | All four red |
| Green | 0x03 | All four green |
| Blue, repeat | 0x05 | All four blue |

All four lamps can show each tested colour together. The two blue observations differed at the same register setting. In normal stream mode the observer reported “purple still” during a 500-packet routed jumbo ping on 3↔17. All 500 replies arrived. The observer did not report a separate lamp count or blink rate during that burst. Individual lamp control in stream mode remains open.

The [live transcripts](evidence/panel-20261130.txt) include port events and the six watched register values for each phase.

### Cage 31 breakout in stream mode, 2026-11-30

On the existing Mellanox DAC, a temporary Rust SAI profile brought up four 100G links between cages 31 and 32. The SAI enumerated 38 front-panel devports and returned two hardware lanes per subport. Cage 31 used devports 31–34 (SerDes group 3), and cage 32 used 35–38 (group 4). Each linked at 100G with KP FEC. Both panel controllers were in normal ASIC stream mode.

| Cage 31 subport disabled | Devports reporting link down (31 end / 32 end) | Cage 31 lamps seen lit |
|---|---|---|
| 1 | 31 / 35 | 2, 3, 4 (steady yellow) |
| 2 | 32 / 36 | 1, 3, 4 |
| 3 | 33 / 37 | 1, 2, 4 |
| 4 | 34 / 38 | 1, 2, 3 |

The other three links stayed up at both ends in every window. All four recovered between windows. On cage 31, lamp N therefore follows subport N in 4×100G mode. The SDK verified the peer links on cage 32. The lamp observations were on cage 31.

The opening all-up prompt drew “2–3, yellow, solid”; the closing all-up prompt drew “all 4 solid yellow”. Both all-up holds expired before an acknowledgement reached the runner, so the exact viewing times are uncertain. All four single-subport observations were acknowledged inside their verified windows.

The temporary profile exited with zero failed SAI steps. After SONiC restarted on its original profile, the six ports linked at 400G with KP FEC and each routed loop returned three of three 9,000-byte IPv4 pings with DF set. Breakout verification covered link state and LEDs. The traffic check used the restored 400G profile. [Bench evidence](evidence/panel-20261130.txt)

The archived MACsec LED v1 and SW LED v1 images now have validated configuration frames. Tracing the ASIC stream through the controller still needs the MachXO3-4300 tile and routing data and a verified mapping from package pins to the panel. The installed SW LED controller reports v2. [Offline frame extraction](cpld-diff.md#led-controller-configuration-frames)

### Replay and recovery

The tool uses the running syncd profile and its installed Rust SAI, prints the
phase changes live, and saves the inputs and transcripts in the printed
`/run/cs8210-panel-*` directory. It checks the SAI step count, write readbacks
and six watched words against the baseline before proceeding. A failed step
triggers restoration and ends the batch. SONiC is restarted on exit. If
restoration fails, the override can persist across a syncd restart. Keep the
session directory. Its `restore.regs` holds the measured values to reapply
through `SAI_TERALYNX_POST_INIT_REGS` on a maintenance init. Compare the six
words with `baseline.txt` before another probe. The software override code
replay ran on cage 3. The relationship between those override slots and the
physical lamps remains open.
