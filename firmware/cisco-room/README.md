# cisco room kit and quad camera firmware

downloaded from cisco’s webex distribution server on 2026-11-26. the two room kit bars use the same endpoint image. the quad camera has its own image.

| device | build from package header | local file | original download |
| --- | --- | --- | --- |
| room kit, `CS-KIT-S-UNIT` | 11.27.1.8, `e4009530087` | [sunrise.pkg](11.27.1.8/sunrise.pkg) | [cisco webex](https://binaries.webex.com/collaboration-endpoint-ce-production-stable/20250428121143/sunrise.pkg) |
| quad camera, `CS-QUADCAM` | 11.27.1.8, `e4009530087` | [pyramid.pkg](11.27.1.8/pyramid.pkg) | [cisco webex](https://binaries.webex.com/collaboration-endpoint-ce-production-stable/20250428121143/pyramid.pkg) |
| quad camera, `CS-QUADCAM` | 27.0.1.3, `14d0cf82185` | [pyramid.pkg](27.0.1.3/pyramid.pkg) | [cisco webex](https://binaries.webex.com/collaboration-endpoint-ce-production-stable/20261102125103/pyramid.pkg) |

the newest on-premises release listed for the original room kit as of november 26 is **11.41.3.1**, published november 19, build `e023cda6551`. its full bundle is `cmterm-s53200ce11_41_3_1.k4.cop.sha512`. cisco software download returned HTTP 403 from this workspace. the local files are component packages. cisco documents the full COP for endpoint upgrades and a compatible host codec for quad camera updates. [dated release notes](https://github.com/cisco-ce/roomos.cisco.com/blob/7a820bf822a4eea394d11f8709f528bc88534568/doc/WhatsNew/ReleaseNotesRoomOS_11.md) · [room kit downloads](https://software.cisco.com/download/home/286314238/type/280886992) · [camera guide, p. 15](https://www.cisco.com/c/dam/en/us/td/docs/telepresence/endpoint/camera/precisionhd/user_guide/cisco-conferencing-camera-guide.pdf#page=15)

## hardware evidence

| device | cpu | ram | internal storage |
| --- | --- | --- | --- |
| room kit, cisco board name `Hopen` | nvidia tegra x1, four arm cortex-a57 cores | standard jetson tx1 module has 4 GB LPDDR4. the static hopen rev-g device tree describes a 2 GiB range. physical capacity on these bars remains unmeasured. | standard jetson tx1 module has 16 GB eMMC 5.1. physical capacity on these bars remains unmeasured. |
| quad camera, cisco board name `Pyramid` | altera arria 10 SoC FPGA, two arm cortex-a9 cores | 1 GiB of cpu-addressable ram declared in the camera device tree | eMMC. the firmware uses space through byte offset 2,418,016,256 (exclusive), about 2.25 GiB. exact chip capacity remains unknown. |

cisco identifies the room kit’s module as nvidia P2180. its software uses the board name Hopen. the downloaded endpoint package lists Hopen hardware targets and contains the tegra210 device tree inside `boot.pkg`. [cisco declaration](https://www.cisco.com/web/dofc/11580633.pdf) · [cisco board-name mapping](https://cidb.cisco.com/interop/d5/s1957) · [nvidia module specifications](https://images.nvidia.com/content/tegra/embedded-systems/pdf/JTX1-Module-Product-sheet.pdf)

both camera packages target boards `73-100746-0` through `73-100746-3`, consistent with cisco’s quad camera revision table. in the 27.0.1.3 package, `dtb.bin` identifies the SoC, lists two cortex-a9 nodes, and gives the memory length as `0x40000000`. the camera filesystem’s `/bin/disksetup` places partition 5 at byte 2,283,798,528 with length 134,217,728. that establishes a lower bound on storage. [cisco hardware revision table](https://roomos.cisco.com/docs/ReleaseNotes/RoomOS_10)

## file verification

[SHA256SUMS](SHA256SUMS) records locally computed whole-file hashes. run `sha256sum -c SHA256SUMS` from this folder to check the copies. all 23 entries in the endpoint’s embedded SHA-256 manifest matched. for each camera package, the kernel, device tree, and root filesystem hashes matched its embedded manifest. these checks establish file consistency. no hardware installation was performed.
