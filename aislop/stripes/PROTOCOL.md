# How the page talks to the scanner

Sources: Zebra's DS2278 guide (management messages over SSI, setting barcodes, function table), and three open implementations: [scanners-and-such](https://github.com/Syfaro/scanners-and-such), [go-zebra-scanner](https://github.com/elemecca/go-zebra-scanner), [homeassistant-barcode-scanner](https://github.com/miguelangel-nubla/homeassistant-barcode-scanner). No code is copied from them. What only a real scanner can settle is under "Open".

## Interfaces

A scanner in SNAPI mode is USB `05e0:1900`.

| Interface | Class | Carries | Browser |
| --- | --- | --- | --- |
| 0 | HID | scans, commands, management | WebHID. Chrome does not let WebUSB claim HID |
| 1, only "with imaging" | vendor, bulk in 2 (pictures) and 3 (video) | pictures | WebUSB |

A new scanner is a keyboard. A setting barcode switches it to SNAPI.

## Reports

The ID comes first; the numbers count from the byte after it.

| Out | Data |
| --- | --- |
| 01 | acknowledge: report ID, 1, 0. For every report in except 21 |
| 02 | aim: 1 on, 0 off |
| 03 | mode: 0 barcodes, 1 image, 2 video |
| 04 | beeper: the sound, with the values of attribute 6000 |
| 06 | reading: 1 on, 0 off |
| 0a | trigger: 1 pressed, 0 released |
| 0d | management: flags (40 first, 80 more follow), length of the message (2), up to 28 bytes of it |

| In | Data |
| --- | --- |
| 21 | status: report ID, 1 done / 2 failed / 3 not supported / 4 not now, detail |
| 22 | scan: parts, part, length, code type (2, little-endian), text |
| 24 | notice: 08 setting stored, 0a defaults set, 10 / 11 / 12 mode changed, and others |
| 26 | long scan: parts (2), part (2), length, code type (2), text. Probably only above 255 parts |
| 27 | management: flags (10 more follow), length, up to 28 bytes |

## Management messages

Request: length (2), command, 0, payload. Response: length (2), command, status, payload. Big-endian.

| Command | Payload | Answer |
| --- | --- | --- |
| 20 packet size | what the host takes | what the scanner takes. Has to come first |
| 01 list | first ID | IDs, ffff at the end |
| 02 get | ID | ID, type letter, property, value |
| 04 get from offset | ID, offset | the rest of a long value |
| 05 set, 06 store | ID, type letter, value | |

Settings are attributes with the number that the guide calls "Parameter #". Types: F flag, B byte, W 16 bits, D 32 bits, C, I and L the same with a sign, S text, A list, X action.

An action carries one byte after the X: that is what Zebra's own software sends a DS9208, as homeassistant-barcode-scanner recorded.

## Behind a cradle

A real CR2278 answers attribute requests for itself: model, serial number, firmware and settings are the cradle's, and it takes attribute 6000 without a sound. That is the same with the scanner in the cradle and in the hand. [zebra-ds8178](https://github.com/AccelerationConsortium/zebra-ds8178) found the same on the hardware of a CR8178 over SSI, and that plain commands go on to the scanner: beeper, aim, trigger, reading on and off, and settings sent with the SSI commands for parameters (c6, c7). Lights are accepted and stay dark.

So the page asks a cradle for sounds with report 04. That SNAPI passes this report on is a guess from the SSI side. How Zebra's software reaches the attributes of the scanner itself is not known.

## Joining scans

The parts of a scan are taken in any order, twice, counted from 0 or 1, and in both byte orders. A signature says its own length, which counts for more than the counters. What does not complete within 1.5 seconds is reported with the number of parts that came; the trace keeps them.

## Pictures

Each picture on a bulk endpoint has 32 bytes ahead of it, which begin with its length (4, little-endian). The guides of the DS2278 and the DS2208 list pictures and video as not available in every USB mode, also in "SNAPI with imaging". Other models of the family send them.

## Open

- Byte order of the counters in report 26. The sources disagree; the code tells them apart.
- Whether a set of type W or D has a zero byte ahead of the value.
- Whether the first two bytes of a list answer are an ID. One source skips them.
- Whether the answer to a get from offset has an element letter for lists.
- Whether a get may ask for several IDs at once.
- How the attributes of a scanner behind a cradle are reached, if at all. The probe page tries a few ways that only read.
