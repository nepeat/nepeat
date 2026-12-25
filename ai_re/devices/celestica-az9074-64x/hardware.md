# AZ9074-64X-DC-42: hardware

The switch is not owned and nothing here was measured. Each fact is marked:

- **Printed**: on a label or the chassis in the [listing photos](listing.md).
- **Visible**: seen in a photo.
- **Published**: stated by the linked source.
- **Inferred**: a reading of the evidence, which can be wrong.

## Identity

![Product label](photos/02-label.jpg)

| Item | Value | Basis |
|---|---|---|
| Model | AZ9074-64X-DC-42 (R01) | Printed |
| Celestica part | R3216-F9011-A1, rev 02 | Printed, "Vendor P/N" |
| APN | 301-000917-001 | Printed. Probably "Amazon part number" (inferred) |
| Chassis part | R3216-F0600-01, rev 03 | Printed inside the chassis |
| Revisions | HW R01, diag 19RC10, F/W 2017.11.20 | Printed |
| Built | Thailand, 2026-05-07 | Printed |
| MAC prefix | 64-F6-4D | Printed; [registered to Celestica](https://fccid.io/mac/64F64D) |

### R3216 and the DS5000

R3216 is Celestica's own number for this design. The public DS5000, also a 2U 64 x 800G switch, is [R4028](https://documentationportal.celestica.com/en/networking/ds5000/whats-in-the-box). They are different products, and no source says one derives from the other. **Do not carry DS5000 specifications over to this switch.**

| | AZ9074 | [DS5000](https://documentationportal.celestica.com/en/networking/ds5000/ds5000-system-overview) |
|---|---|---|
| Power | 52 V DC, one bus bar clip | [Four 2000 W supplies, 2+2](https://documentationportal.celestica.com/en/networking/ds5000/hardware-overview) |
| Width | 21-inch, [customs record](https://www.eximpedia.app/product-data-switch-import-data/hs-code-85176299/destination-country-indonesia) | 438.5 mm |
| Fan modules | Four visible | [Three](https://www.opencompute.org/documents/celestica-ds5000-64x800gb-switch-specification1-2-pdf/) |
| Timing ports | Two, marked 1PPS | None listed |
| Switch chip | Unknown | Broadcom Tomahawk 5 |

### Siblings

| Model | Relation | Source |
|---|---|---|
| AZ9075-64X-DC-42 | Registered as a variant of the AZ9074 | [Korea, 2025](https://fccid.io/R-R-ZZR-AZ907464XDC42) |
| AZ9274-64X-DC-42, AZ9275-64X-DC-42 | Registered as variants of NAF20_L1, "Switch (64x800G)", made in Taiwan, not of the AZ9074 | [Korea, 2026](https://fccid.io/R-R-amz-NAF20_L1), [Brazil, 2026](https://fccid.io/ANATEL/05834-26-15388) |

What separates the AZ9074 from the AZ9075 was not found. Celestica's part in the AZ927x pair, if any, was not found either.

### Certification records

| Date | Record | Named manufacturer |
|---|---|---|
| 2025-02-21 | [Korea R-R-ZZR-AZ907464XDC42](https://fccid.io/R-R-ZZR-AZ907464XDC42) | Celestica Technology Consultancy (Shanghai) |
| 2025-05-05 | [Brazil 01947-25-11923](https://www.radardatelecom.com/certificacoes/019472511923) | Celestica Technology Consultancy (Shanghai) |
| 2026-02-13 | [Korea R-R-amz-AZ907464XDC42](https://fccid.io/R-R-amz-AZ907464XDC42) | Amazon Data Services |
| 2026-04-22 | [Brazil 03120-26-15388](https://fccid.io/ANATEL/03120-26-15388) | Amazon Data Services |
| Undated | [UL E362364](https://productiq.ulprospector.com/en/profile/2858121/azot.e362364?page=379&term=switch), the file number on the label | Listing holder: Celestica |
| Undated | [UL E515139](https://productiq.ulprospector.com/en/profile/2859718/azot7.e515139?page=75&term=AZOT7) | Listing holder: Amazon Data Services |

Korea and Brazil first registered it under Celestica and again under Amazon a year later. The UL pages were read as search extracts, not opened. No FCC equipment record turned up. The label carries only the general FCC Part 15 statement.

### Is it an AWS switch?

**Made for Amazon: well supported.** Amazon Data Services is applicant and manufacturer in the 2026 Korean record.

**Used by AWS, and the switch AWS shows the press: inferred.**

- AWS says its current switch has [64 ports at 800G, 51.2 Tbps](https://www.theregister.com/on-prem/2026/05/04/aws-networking-lab-tour-making-networking-disappear/5228826).
- ServeTheHome was told that generation is [officially peach](https://www.servethehome.com/inside-the-secretive-aws-networking-lab/). This chassis is peach or pale orange.
- The same article describes a large heatsink, with the management processor, power distribution and fan control behind it. The inside photo shows that order.

A registration does not show where a unit ran. Neither article gives a model number, and the NAF20_L1 family is also an Amazon 64 x 800G switch.

## Outside

![Management ports](photos/03-management-ports.jpg)

| Item | Detail | Basis |
|---|---|---|
| Main ports | 64, in 32 stacked cages, two rows of 16. All have dust covers | Visible |
| Port type | OSFP, 800G | 800G from the listing and the customs record. OSFP inferred from the AWS articles; the covers hide the cages |
| Port 65 | SFP-size cage with LINK and ACT lights | Printed name; size visible |
| 1PPS_0, 1PPS_1 | Two stacked SFP-size cages with VALID and LINK lights | Printed names; size visible |
| MGMT, CONSOLE | Stacked RJ45, MGMT on top | Printed |
| Lights | SYS, FAN, PWR | Printed |
| Power button | Latching: in is on, out is off | Printed symbols |
| Metal module | Held by one thumbscrew. Has a slot the shape of USB-A and a smaller opening. No marking | Visible. Purpose unknown |
| Fans | Four red modules at the rear, two on each side of the power box | Visible |
| Weight class | 18-32 kg | Printed handling label |

1PPS is a one-pulse-per-second time signal. ServeTheHome reports that AWS distributes one over a [dedicated timing network](https://www.servethehome.com/inside-the-secretive-aws-networking-lab/), so these ports probably join that network (inferred).

Height, depth and exact width were not found. Airflow direction is not marked in any photo.

## Inside

![Inside, from above, front at the top](photos/05-inside-top.jpg)

From front to rear, all visible unless noted:

1. **Port cages**, 16 columns.
2. **One heatsink across almost the full width.** The switch chip is presumably under its centre. No chip marking can be seen.
3. **Main board**, green. It holds the M.2 SSD, a coin cell and a square chip near the centre that cannot be read.
4. **CPU card**, on the right, a separate board with its own heatsink. A row of what look like memory chips is soldered along its rear edge.
5. **Power and fan board**, across the full width in front of the fans, with one connector per fan module.

**Switch chip: unknown.** 64 x 800G is 51.2 Tbps. Broadcom's [Tomahawk 5](https://www.broadcom.com/products/ethernet-connectivity/switching/strataxgs/bcm78900-series) and Marvell's [Teralynx 10](https://www.marvell.com/blogs/51-2t-teralynx-10-industrys-lowest-latency-programmable-switch.html) both reach that. nepeat's [CS8210](../cs8210-32x/PROGRESS.md), an earlier Celestica switch, has a Teralynx 7, so Broadcom should not be assumed.

**CPU: unknown.** An [Amazon security policy filed with NIST](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5146.pdf) (table 3) lists the CPUs of four other switches that run its NetOS: NXP LX2080 in the CS8274 and AZ3324, Annapurna K2X-N in the CS8320, NXP T2080 in the AS7772. The AZ9074 is not listed.

### SSD

![SSD label](photos/07-ssd-label.jpg)

SSDSCKKB240GZ, 240 GB, firmware 7CV10130 (printed). That is a [Solidigm D3-S4520, SATA, M.2 2280](https://www.wiredzone.com/shop/product/10032152-solidigm-ssdsckkb240gz-240gb-sata-iii-6gb-s-solid-state-drive-m-2-d3-s4520-series-14849). The label shows the PSID, the code used to reset a locked drive. [That reset makes the data inaccessible](https://www.solidigm.com/support-page/trouble-error-msgs/ka-00062.html).

## Power

![Rear, with the bus bar clip](photos/04-rear-power-input.jpg)

"Input: 52V (52V +/- 5%); 65A" is printed on the power box, and the label adds "MAX". That allows 49.4 to 54.6 V. 65 A at 52 V is 3.38 kW, a limit and not a measured load.

```mermaid
flowchart LR
  A[Bus bar clip] -->|red and black cables| B[Power and fan board]
  B --> C[Finned module, probably the 52 V converter]
  C -->|four blue cables, two connectors| D[Main board]
  B --> E[Four fan modules]
  B -->|thin black harness| D
```

- **Visible:** the clip's cables run through a clamp in the power box to one black connector on the power board. A second black lead goes to a separate point nearby. The board has a ">240VA" energy warning.
- **Inferred:** the finned module at the left steps 52 V down, probably to about 12 V, and the blue cables carry the result. No voltage is marked. The parts between the input and that module are probably the hot-swap stage.
- **Not visible:** how the CPU card and the switch chip are fed, any fuse, and which side of the clip is positive.

### The clip

One slot with facing rows of contact fingers, a screw and large washer on each side, and metal springs on the outside faces. This looks like the [Open Rack v3 server connector](https://www.opencompute.org/documents/ocp-open-rack-v3-it-gear-input-connector-rev01-6-220929-pdf/), which also uses two 20 mm washers and is rated 100 A. In the photo, the washers are about half as wide as the screw spacing. If they are 20 mm, the screws are about 40 mm apart, as in that specification.

This is a visual match from one photo. No maker's mark is visible, and the black block beside the clip is not explained. What is public about AWS's wider 52 V system, and how it differs from the 12 V one, is in [AWS rack power](../aws-wmw-busbar/aws-rack-power.md).

## Firmware

**Nothing is confirmed.** Two leads:

- **ONIE, probably.** The label says "F/W: 2017.11.20". The CS8210 runs [ONIE 2017.11.015](../cs8210-32x/boot-chain.md), also from Celestica and in the same numbering. ONIE is the open installer that loads a switch operating system.
- **NetOS, if AWS had installed it.** AWS says its switches run [its own Linux, NetOS](https://www.theregister.com/on-prem/2026/05/04/aws-networking-lab-tour-making-networking-disappear/5228826). The listing calls this unit new, so it may hold only factory diagnostics (label: "Diag Rev: 19RC10").

Not found: any public image, source code, device tree or SONiC port for AZ9074 or R3216. Whether the boot chain checks signatures is also unknown.

## Bench notes

If one is ever bought:

- **Supply:** 52 V DC, kept within 49.4 to 54.6 V. Full load needs 65 A. Start with a current-limited supply. The current needed just to boot is unknown.
- **Connector:** an Open Rack v3 style blade, or cables fitted in place of the clip. Find the polarity with a meter first; the photos do not show it.
- **Safety:** this input can deliver enough energy to burn and to hold an arc. Fuse it for DC, cover bare metal, and never connect or disconnect it under load.
- **Cooling and noise:** keep all four fan modules in. The large heatsink depends on them.
- **First steps:** photograph the boards, read the chip markings, and connect to CONSOLE before first power. Its pinout and speed are unknown. Image the SSD before booting from it.
- **Rack:** it needs a 21-inch rack or a shelf. The King Slide rail kit is in the photos, but the listing text does not say it is included.

## Not found

- Switch chip, CPU, memory size, dimensions, airflow direction, typical power.
- A manual, datasheet or Celestica page for AZ9074 or R3216.
- The meaning of the "-42" ending.
