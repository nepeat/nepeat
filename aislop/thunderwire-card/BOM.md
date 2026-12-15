# thunderwire card BOM

The card is [thunderwire](../thunderwire/) revision D behind a different connector, so the part choices,
the chipset survey, the sourcing notes and the list of things not yet confirmed are the parent's:
**[../thunderwire/BOM.md](../thunderwire/BOM.md)**. This page lists only what differs.

Full line-item list: [bom/bom-table.md](bom/bom-table.md) (generated) and
[bom/thunderwire-bom.csv](bom/thunderwire-bom.csv). 57 lines buy the 219 fitted parts; 5 more lines
describe 9 option footprints that stay empty. The house-value rules are unchanged: every passive comes
from [gen/catalog.py](gen/catalog.py), and a value that is not listed there stops the build.

## What changed against revision D

| | thunderwire D | thunderwire card A | Why |
|---|---|---|---|
| J1 | Molex 105450-0101, USB-C receptacle | **Molex 105444-0001**, USB-C plug, straddle mount | the card plugs straight into the laptop |
| U6, C99 | none: the marker is in the cable | **Hynetek HUSB332A_U31DA** (LCSC C7471912), DFN 2 x 2 mm, and 100 nF | a card without a cable answers for the cable itself |
| R52 | 0 ohm, socket shell to ground | **gone** | the shell's legs are on the ground planes |
| TP16, TP17 | none | test pads on CC and VCONN | for a USB-PD analyser: a fixed plug leaves no other place |
| U2 | Winbond W25Q32JVSSIQ, SOIC-8 208 mil, 2.16 mm high | **W25Q32JVSNIQ**, SOIC-8 150 mil, 1.75 mm high | 2.15 mm of room under the lid; still takes a clip |
| D21, D24 and their three 1 k resistors | fitted | **gone** | nothing of the card but the socket shows once it is in the laptop |
| PCB | 53 x 28.5 mm, 1.6 mm | 48.8 x 27.2 mm outline (1258 mm2), **0.8 mm** | the plug straddles a 0.8 mm board |

Everything else is part for part the same, down to the reference designators, with one net left open
that the receptacle used: the bridge's CC2 (a plug has one CC wire). One channel of the six-channel ESD
array U3 is spare for the same reason.

## The cable marker

Hynetek HUSB332A_U31DA is a marker chip of the kind built into the plugs of USB-C cables. It was chosen
because it is in stock at a parts vendor in single units (870 at LCSC on 2026-12-15, about 0.30 USD) and
because this ordering code needs no programming: it ships answering as a 1 m passive USB 3.2 Gen 2
cable. HUSB332B_U31DA (LCSC C7471910) has the same pins and ships as a USB4 Gen 3 cable. An Infineon
CMG2 marker would do the same job but has to be programmed with Infineon's kit first.

Hynetek publishes no land pattern. The footprint in [gen/mkfp.py](gen/mkfp.py) is drawn from the package
outline in the datasheet, with the centre pad kept small so that it stays 0.35 mm from the CC lead.
Not known: the vendor and current fields of the stock answer, and how to rewrite it.

## The plug

Molex 105444-0001 is the plug of Framework's own Expansion Card reference design: 22 contacts in two
rows that straddle the edge of a 0.8 mm board, two latch pads for its shell. Molex sells it as a USB 3.1
plug; its documents state no data rate, and nothing in them covers the 20 Gbit/s per lane of a
40 Gbit/s Thunderbolt link. The marker chip therefore announces a 10 Gbit/s per lane cable, and a link
of 20 Gbit/s in total is far more than the single PCIe lane at 2.5 GT/s behind the bridge can use.
Framework's drawing names 105444-0011; distributors list that as the same plug on a reel and -0001 as
the plug in a tray, which was not checked against Molex's own documents.
Other makers' "straddle 0.8 mm" Type-C plugs exist with the same land pattern claim; none was checked
against this footprint.

The footprint is in [gen/mkfp.py](gen/mkfp.py). Its pad positions are those of the stock KiCad footprint
`Connector_USB:USB_C_Plug_Molex_105444` and of the footprint in Framework's Expansion Card template
(Expansion Cards (c) 2021 Framework Computer Inc, CC BY 4.0); the slot it sits in is part of the board
outline. The four 1.5 mm lands beside the shell are Framework's too: they get no paste and are soldered
to the shell by hand.

## Not on the board

| Qty | Part | Note |
|---:|---|---|
| 1 | printed shell, two parts | [case/out/](case/out/), from `./run case` |
| 1 | M2 x 6 screw, button head (ISO 7380) | joins tray, board and lid, in the lump |
| 1 | M2 x 3 heat-set insert, 3.5 mm outside | in the lid's boss (`TW_SCREW=tap` draws a pilot for an M2 x 8 thread-forming screw instead) |
| 1 | alumina insulator plate, 25 x 20 x 1.0 mm (the size sold for TO-3P transistors) | glued from outside into the rebate in the card's floor; anodised or grounded aluminium also works |
| a little | dispensed, non-setting thermal gap filler (putty) | pressed through the window in the floor onto the back of the board, 2.05 mm deep, before the plate goes on |

## Not yet confirmed (in addition to the parent's list)

- The plug's speed rating against a 40 Gbit/s link (above).
- What the marker chip answers beyond its cable type, and whether every host's port controller accepts it.
- The marker's land pattern against a real part.
- Heights of the 22 uF 0603 capacitors (1.0 mm) and the crystals (0.9 mm): corrected by a review from
  0.95 and 0.8 mm, not re-read in the datasheets since.
- The height of the FW643E-2's package: 1.4 mm is assumed in [case/mech.json](case/mech.json); there is
  0.75 mm to spare.
- Heights of the other parts are datasheet maxima as remembered, not re-read for this fork:
  the list is in `case/mech.json` under `heights`, and `gen/check_pcb.py` holds every part to it.
