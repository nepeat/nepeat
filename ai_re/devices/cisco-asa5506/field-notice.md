# Published facts and the clock failure

Sources read on 2027-01-01.

## Published hardware

| Item | Value | Source |
|---|---|---|
| CPU | Atom C2508, 1.25 GHz, 4 cores | [community fact sheet][fact]; `show version` says only "Atom C2000 series 1250 MHz" |
| Memory | 4096 MB | [`show version` from a user's unit][sv] |
| Crypto processor | Cavium Octeon III CN7020, or CN7130 "possibly W model" | [community fact sheet][fact] |
| SSD | 50 GB mSATA | [Cisco data sheet][ds] |
| Internal flash | "embedded eUSB device", named disk0 | [Cisco hardware guide][hw] |
| Internal flash size | 8192 MB | [`show version` from a user's unit][sv] |
| BIOS flash | 16384 KB | [`show version` from a user's unit][sv] |

The fact sheet is a community post, not a Cisco specification.

## The clock failure

Cisco field notice [FN64228][fn] says ASA 5506, 5506H, 5508 and 5516 units may fail after about 18 months of operation, because a clock signal component degrades. A failed unit does not boot and cannot be recovered. Its power LED is green and its status LED blinks amber.

Cisco does not name the component. It is widely taken to be the Atom C2000 itself: Intel's erratum AVR54 describes the same failure, where the LPC clock outputs stop and the system no longer boots ([Intel specification update][spec]).

## Is this unit affected?

**The version ID settles it, by Cisco's own rule.**

| Product | Possibly affected | Fixed |
|---|---|---|
| ASA5506, ASA5506H | V03 or earlier | V04 or later |
| ASA5508, ASA5516 | V04 or earlier | V05 or later |

- The version ID is on the label under the chassis, and in `show inventory`.
- The same notice also lists "all revisions" of these products as affected. That contradicts its version table. The table is the specific instruction, so this page follows it.
- Cisco also offers a [serial number check](https://cs.co/FNSNV).

**The CPU stepping is supporting evidence.** Intel lists AVR54 as present in B0 and fixed in C0 ([Intel][spec]).

| Check | B0 (has the erratum) | C0 (fixed) |
|---|---|---|
| S-spec code on the CPU, for the C2508 ([Intel][sspec]) | SR1VV | SR3H4 |
| PCI revision ID at bus 0, device 0, function 0, offset 8 ([Intel][spec]) | 2 | 3 |

- CPUID reportedly cannot tell them apart: both return 406D8h ([secondary source][cpuid]).
- Finding C0 clears the CPU. Finding B0 does not prove the unit is affected, because Intel also describes a board-level workaround.

**This unit:** the date codes put it in spring 2019 or later. Intel added C0 to its documents in April 2017, and a [Cisco release note][rel] shows a V04 unit whose board serial number decodes to early 2017. A fixed unit is therefore likely, but neither the version ID nor the stepping has been read.

## Secure Boot flaw (CVE-2019-1649)

The ASA 5506-X is listed in [Cisco's advisory][adv] of May 2019. The flaw is in how the secure boot FPGA is updated, and ROMMON firmware 1.1.15 fixes it. Check the ROMMON version at first boot.

[fact]: https://community.cisco.com/t5/security-blogs/asa-and-firepower-hardware-fact-sheet/ba-p/3665136
[sv]: https://community.cisco.com/t5/network-security/high-memory-usage-cisco-asa-5506x/td-p/2939871
[ds]: https://www.cisco.com/c/en/us/products/collateral/security/asa-firepower-services/datasheet-c78-742475.html
[hw]: https://www.cisco.com/c/en/us/td/docs/security/asa/hw/maintenance/5506xguide/b_Install_Guide_5506/b_Install_Guide_5506_chapter_01.html
[fn]: https://www.cisco.com/c/en/us/support/docs/field-notices/642/fn64228.html
[spec]: https://www.intel.com/content/dam/www/public/us/en/documents/specification-updates/atom-c2000-family-spec-update.pdf
[sspec]: https://www.intel.com/content/www/us/en/products/sku/81270/intel-atom-processor-c2508-2m-cache-1-25-ghz/ordering.html
[cpuid]: https://www.2cpu.co.kr/bbs/board.php?bo_table=lec&wr_id=4063
[rel]: https://www.cisco.com/web/software/286287669/154313/Cisco-ASA-5500-release-notes-1-1-18.pdf
[adv]: https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/cisco-sa-20190513-secureboot
