# Celestica AZ9074-64X-DC-42

64-port 800G switch made by Celestica for Amazon, with a 52 V bus bar input.

![Front of the switch, with its rail kit box behind it](photos/01-front-with-box.jpg)

## Status

- **Not owned, never touched, nothing tested.** Everything here comes from one public sale listing and public records, read on 2026-12-25.
- The unit is for sale: eBay item 336942567480, $39,999.99 or best offer. See [listing.md](listing.md).
- **It is probably AWS's current 51.2 Tbps switch** (inferred). Amazon Data Services is the registered applicant and manufacturer, and the port count and peach colour match the switch AWS showed the press. No source ties the model number to that switch.
- **Needs 52 V DC at up to 65 A, about 3.4 kW**, through a bus bar clip on the rear. There is no mains input.
- **Unknown:** switch chip, CPU, boot loader, operating system, whether the SSD holds anything, whether it powers on.

| File | Contents |
|---|---|
| [hardware.md](hardware.md) | Model numbers, certificates, boards, power path, bench notes |
| [listing.md](listing.md) | The sale listing and all seven photos |

## Identity

- Model: AZ9074-64X-DC-42 (R01). Celestica part: R3216-F9011-A1, rev 02. APN: 301-000917-001.
- Built in Thailand, label date 2026-05-07.
- Sibling: AZ9075-64X-DC-42, registered as a variant of this model.

## Open questions

1. Which switch chip is under the main heatsink? Neither the photos nor any source found says.
2. Which CPU is on the plug-in card?
3. Is "F/W: 2017.11.20" an ONIE version? If so, the unit ships with an open installer. See [hardware.md](hardware.md#firmware).
4. What is the black block beside the bus bar clip for?

## Log

- 2026-12-25: chapter written from the listing photos and public records.
