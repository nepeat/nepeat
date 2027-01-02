# How the page talks to the scanner

Sources: Zebra's DS2278 guide (management messages over SSI, setting barcodes, function table), and these open implementations: [scanners-and-such](https://github.com/Syfaro/scanners-and-such), [go-zebra-scanner](https://github.com/elemecca/go-zebra-scanner), [homeassistant-barcode-scanner](https://github.com/miguelangel-nubla/homeassistant-barcode-scanner). No code is copied from them. `test/recorded.ts` has reports of a real CR2278 with a DS2278; what only a real scanner can still settle is under "Open".

## Interfaces

A scanner in SNAPI mode is USB `05e0:1900`.

| Interface | Class | Carries | Browser |
| --- | --- | --- | --- |
| 0 | HID | scans, commands, management | WebHID. Chrome does not let WebUSB claim HID |
| 1, only "with imaging" | vendor, bulk in 2 (pictures) and 3 (video), bulk out 4 (unknown, never written to) | pictures | WebUSB, for one program at a time |

A new scanner is a keyboard. A setting barcode switches it to SNAPI.

## Reports

The ID comes first; the numbers count from the byte after it.

| Out | Data |
| --- | --- |
| 01 | acknowledge: report ID, 1, 0. For every report in except 21 |
| 02 | aim: 1 on, 0 off |
| 03 | mode: 0 barcodes, 1 image, 2 video. Nothing else: the one time a 3 was sent, the scanner was silent for a minute after it |
| 04 | beeper: the sound, with the values of attribute 6000 |
| 06 | reading: 1 on, 0 off |
| 0a | trigger: 1 pressed, 0 released |
| 0c | reads settings in the older way: 1, how many (2, little-endian), their numbers (2 each, little-endian). The answer is report 25. Only tried on a cradle, which had none of those asked for |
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

So the page asks a cradle for sounds with report 04. Of the reports for the scanner, the cradle passes on 03 and 0a, as the recording shows. For 04 that is a guess from the SSI side. The cradle says yes to all of them by itself, also when the scanner does not hear it. How Zebra's software reaches the attributes of the scanner itself is not known.

## Joining scans

The parts of a scan are taken in any order, twice, counted from 0 or 1, and in both byte orders. A signature says its own length, which counts for more than the counters. What does not complete within 1.5 seconds is reported with the number of parts that came; the trace keeps them.

## Pictures

Each picture on a bulk endpoint has 32 bytes ahead of it: length (4, little-endian), width (2), height (2), 31 02, a counter (2), two bytes that differ each time, zeros.

The guides of the DS2278 and the DS2208 list pictures as not available in every USB mode, also in "SNAPI with imaging". For the DS2278 behind a CR2278 that is wrong: in image mode it sends a grey JPEG of 640 × 480, 19 to 38 kB.

## Image mode

What a CR2278 (firmware PAADNS00-002-R02) with a DS2278 does. Lines with * were seen and are not in `test/recorded.ts`:

| Sent or done | What comes |
| --- | --- |
| 03 with another mode | status 1, the notice of the cradle, and 20 to 160 ms later the same notice from the scanner |
| 03 with the mode that the cradle has | status 1 and nothing else. It is not passed on and does not renew the time limit |
| 03 while the scanner does not hear the cradle | status 1 and one notice |
| Trigger pulled in image mode, by hand or with 0a | the picture on endpoint 2, after 0.7 seconds with 0a, then notice 10 twice: barcode mode. No scan, also with a barcode in view |
| Trigger let go in image mode | nothing * |
| Nothing for 30 seconds in image mode | notice 10 twice: barcode mode |
| Trigger held in video mode | nothing on either endpoint. Notice 10 twice at the release |
| Trigger pulled in barcode mode without a barcode in view | nothing * |
| Settings 93 and 138 with 0d, and 93, 138, 300, 323 and 324 with 0c, the older report for settings | not there: the cradle answers * |

So image mode lasts for one picture, and the page sets it again at each notice 10. It waits for the second notice before it says that the scanner is ready. Without one it goes by way of barcode mode, as the cradle would not pass the same mode on again, every 2.6 seconds until the scanner answers. It does the same when 32 seconds pass without a notice.

A page that is closed hard leaves the scanner in image mode until its next picture or for 30 seconds. The next connection begins with barcode mode.

Other models, from documents and other people's code only:

| Fact | Source |
| --- | --- |
| Video mode films while the trigger is held | Configuration Guide p. 2-5, Scanner SDK `DEVICE_CAPTURE_VIDEO` |
| The time limit is setting 323, the aim in image mode setting 300 | DS8178 guide p. 7-8 and 7-9 |
| SSI: f7 sets the mode. A picture comes in packets b1 behind size (4), width (2), height (2), format and bits per pixel. e4 in image mode needs trigger mode 138 at "host" | SSI Programmer's Guide p. 2-42, 2-47 to 2-49, 2-65 |
| The size ahead of an SSI picture can have either byte order; the last packet, which no other follows, ends the picture | assumed |

## Open

- Whether a trigger that is still held when image mode is set again takes another picture. The simulator takes none.
- Whether a cradle passes on the aim, report 02. It says yes to it, as to everything.
- Byte order of the counters in report 26. The sources disagree; the code tells them apart.
- Whether a set of type W or D has a zero byte ahead of the value.
- Whether the first two bytes of a list answer are an ID. One source skips them.
- Whether the answer to a get from offset has an element letter for lists.
- Whether a get may ask for several IDs at once.
- How the attributes of a scanner behind a cradle are reached, if at all. The probe page tries a few ways that only read.
