# How the page talks to the scanner

Sources: Zebra's DS2278 guide (management messages over SSI, setting barcodes, function table), and these open implementations: [scanners-and-such](https://github.com/Syfaro/scanners-and-such), [go-zebra-scanner](https://github.com/elemecca/go-zebra-scanner), [homeassistant-barcode-scanner](https://github.com/miguelangel-nubla/homeassistant-barcode-scanner). No code is copied from them. What only a real scanner can settle is under "Open".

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

## Photo mode

None of the guides below describes a scanner that aims while its trigger is held and takes the picture at the release. In image mode it takes the picture at the pull, no setting in them moves that, and nothing tells the host that the trigger went down or up by hand. In video mode it films while the trigger is held. So the page waits in video mode, sees the hold as frames and the release as their end, switches the aim on and off around it, and asks for one picture after the release: image mode, trigger pulled, trigger released, video mode again. A scanner that refuses video waits in image mode with the aim on, and the picture is taken at the pull.

Reading off while aiming, and image mode only at the release, does not work for the trigger on the scanner: nothing would report the release.

From Zebra's documents:

| Fact | Document |
| --- | --- |
| Image mode: the next pull takes one picture and sends it, up to 2 seconds later. Then the scanner reads barcodes again | DS8178 guide p. 7-4, Barcode Scanner Configuration Guide p. 2-5, Scanner SDK `DEVICE_CAPTURE_IMAGE` |
| Video mode: it films while the trigger is held. At the release it reads barcodes again | Configuration Guide p. 2-5, Scanner SDK `DEVICE_CAPTURE_VIDEO` |
| Image mode ends after a time limit, setting 323: 0 is 30 seconds, as from the factory, each step 30 more | DS8178 guide p. 7-8 |
| The aiming pattern is on in image mode with setting 300 at 1, as from the factory | DS8178 guide p. 7-9 |
| The host is told when the mode changes | Scanner SDK |
| SSI: f7 sets the mode. A picture comes in packets b1 behind size (4), width (2), height (2), format and bits per pixel. e4 in image mode needs trigger mode 138 at "host". There is an event for a pull and none for a release | SSI Programmer's Guide p. 2-42, 2-47 to 2-49, 2-65 |
| The DS2278 sends neither pictures nor video in any cable mode, and its list of SSI commands has neither f7 nor b1 | DS2278 guide appendix J, table 9-1 |

From other people's code:

| Fact | Code |
| --- | --- |
| Report 03 sets the mode; notices 10, 11 and 12 tell of it; pictures and video have an endpoint each | scanners-and-such |
| Report 0a goes to the scanner and pulls or releases its trigger. No report in tells of the trigger | scanners-and-such, [pas-libusb](https://github.com/Zaaphod/pas-libusb), branch `Test` |

go-zebra-scanner has the numbers of reports 02, 03 and 24 and uses none of them.

Assumed until a trace of a real scanner shows it:

- Notice 10 comes at the release in video mode. Without any notice, 0.6 seconds without a frame count as the release.
- Notice 10 without a frame within 0.4 seconds is the scanner leaving by itself and no pull. The page sets the mode again, and gives up when the scanner leaves within half a second three times in a row. A pull too short for one frame is lost that way.
- Setting a mode again while in it does no harm. Without notices the page does so every 25 seconds, ahead of the time limit.
- The aim can be lit while it films. A scanner that refuses it takes pictures all the same.
- The size ahead of an SSI picture can have either byte order; the last packet, which no other follows, ends the picture.
- A cradle passes reports 02, 03 and 0a on, and the notices back.
- A picture can come as a scan, as a captured box does (code type 105). The page takes it if it does.

The trace has every report, the start of each transfer on the picture interface, and a line for each hold, release and picture.

## Open

- Byte order of the counters in report 26. The sources disagree; the code tells them apart.
- Whether a set of type W or D has a zero byte ahead of the value.
- Whether the first two bytes of a list answer are an ID. One source skips them.
- Whether the answer to a get from offset has an element letter for lists.
- Whether a get may ask for several IDs at once.
- How the attributes of a scanner behind a cradle are reached, if at all. The probe page tries a few ways that only read.
