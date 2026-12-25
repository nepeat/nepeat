# Cooling estimate

Source: `cooling.py`. Full output: [cooling.txt](cooling.txt). All chip temperatures are for 25 C air at the intake. Add or subtract any difference one for one.

## What is known

| Fact | Value | Source |
|---|---|---|
| Idle, no airflow | 94 C | nepeat's card |
| Idle, free-standing 120 x 38 mm, 5300 rpm fan | 44 C | nepeat's card; room temperature not recorded |
| Power, idle and loaded | about 24 W and 42 W | measured by others [1][2] |
| NVIDIA's maximum for a similar card | 63 W | quoted second hand [3] |
| Warning, firmware shutdown, hardware shutdown | 105, 115 and 130 C | NVIDIA [4] |
| Air direction | heatsink to ports; the reverse is prohibited | NVIDIA [5] |
| Fan pressure and flow | `fans.json` | makers' charts [6][7] |

NVIDIA publishes no fin count, pressure drop or heatsink resistance for this card.

## Method

1. Fin spacing, fin height, chip-to-heatsink resistance, leakage and the air speed during the 44 C reading are drawn at random from plausible ranges.
2. Only combinations that reproduce the 44 C reading are kept: 22% of 80,000. The first 1,500 are used.
3. For each one, the fan curve is reduced by 0 to 25% for being built in, then matched to the duct, the leaks and the openings measured by `check.py`. That gives the flow through the fins, then the chip temperature.

So the result is tied to one real reading. It is not a flow simulation.

## Fans

| Six fans, two rows of three | Speed, rpm | Noise, dB(A) | Idle, 24 W | Loaded, 42 W |
|---|---|---|---|---|
| **Noctua NF-A4x20 PWM** | 5000 | 23 | 48 C (44-52) | 65 C (59-72) |
| Same | 4400 | 20 | 50 C (46-54) | 69 C (62-76) |
| Same | 3500 | 15 | 55 C (50-60) | 77 C (68-87) |
| Arctic S4028-6K | 5000 | not published | 47 C (43-50) | 63 C (56-69) |
| Arctic S4028-6K | 6000 | not published | 45 C (41-48) | 60 C (54-66) |

- The Arctics are 28 mm thick. They need a newly printed tray and lid (`FAN_T` in `params.py`), and I have not checked that version.
- Two flat 76 mm blowers gave the same temperatures but need a case about 85 mm wider, and a stopped blower is far worse. Flat 120 mm fans did badly: air reaches them only through gaps of about 5 mm.
- The noise figures are the makers', for a fan in free air. These fans work against a load, where fans are often louder.

| Stopped fans, all in one row | Idle | Loaded |
|---|---|---|
| one | 50 C | 68 C |
| two | 53 C | 74 C |
| three | 54 C | 76 C |
| no inner row at all | 53 C | 74 C |

## Reaching 40-50 C

At idle 72% of the samples are at or below 50 C. Under load none are. With unlimited air the loaded chip would still sit at about 38 C (31-43), so a better heatsink, fresh thermal paste or cooler intake air would do more than louder fans.

| Air at the rear | Idle | Loaded |
|---|---|---|
| 20 C | 43 C | 60 C |
| 30 C | 53 C | 70 C |
| 35 C | 58 C | 75 C |

## The other warm parts

About 6.3 CFM enters. About 3.0 passes the fins, 0.5 goes through the slots over the port cages, 1.0 goes to our board, and the rest leaks around the heatsink. About 2.8 leaves by the grille above the OCuLink port: our board's air and some of what comes out of the fins.

| Part | Estimate | Limit |
|---|---|---|
| Port cages | air of 38 C idle, 47 C loaded, mixed with fresh air | check the data sheet of the modules used |
| Our board, 1.7 W with 7 A at 12 V | air of about 28 C | 85 C around the parts |
| Tail regulators | in the full stream before the fins | |

Our board gets about 150 mm2 of holes, as in revision A. Revision B had 200 for its USB4 controller. Together with the larger grille, that makes the card 1 to 2 C cooler than in revision B.

## Fans stopped

| Card held at | Lid above it | Floor below it | Edge of the gate at the heatsink | Air around the card |
|---|---|---|---|---|
| 99 C | 54 C (49-60) | 55 C (50-61) | 84 C (80-88) | 39 C (35-44) |
| 115 C | 60 C (53-67) | 61 C (55-68) | 97 C (92-102) | 42 C (37-47) |

- **The card will not hold at 99 C.** Flat in a closed case it can shed about 16 W at that temperature, and it draws 24 W idle. It should climb until its firmware shuts it down at 115 C.
- **The printed parts hold on paper, with a margin of 6 to 16 C.** PC FR deflects at 108 to 113 C under 1.8 and 0.45 MPa [8]. Bambu measured that on annealed bars, so a normal print may give way earlier. The hottest printed edge I modelled is the gate over the heatsink, at 97 C and up to 102 C. It carries only soft foam.
- **The rests that carry the card's tail** see about 0.02 MPa. They need their 3 mm silicone pads:

| Card at 115 C | Pads 1 mm, as first drawn | Pads 3 mm, as drawn now |
|---|---|---|
| tail as hot as the chip, the worst case | 106 C (103-107) | 93 C (89-96) |
| tail at 102 C (96-106), cooled as a plain board | 94 C (89-98) | 84 C (80-89) |

- The regulators on the card's tail add heat, so the truth lies between the two rows.
- The sill under the card's bracket touches bare steel. I estimate about 98 C (90-103) for the board edge behind it, so the bracket should be cooler than that. Its load is small, but nothing insulates it.
- These figures are not tied to any reading.

## Biggest unknowns

Air speed during the 44 C reading, chip-to-heatsink resistance, room temperature during that reading, share of heat leaving through the fins, and fin height. One temperature log with a ducted fan and a known room temperature would narrow the range more than any further calculation.

## Sources, checked 2026-12-25

1. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
2. https://forums.servethehome.com/index.php?threads/85-90-nvidia-mbf2h332a-aecot-bluefield-2-smartnic-p-series-dpu-25gbe-pcie4.55838/page-2
3. https://www.craigulmer.com/data/2023/231004_glinda_standup.pdf
4. https://networking-docs.nvidia.com/bluefield2hw/monitoring
5. https://networking-docs.nvidia.com/bluefield2hw/hardware-installation
6. https://cdn.noctua.at/media/8d1b5d38/Noctua%20NF-A4x20%205V%20Specification.pdf and https://www.noctua.at/en/products/nf-a4x20-pwm/specifications
7. https://www.arctic.de/media/9a/9e/09/1797251005/Spec_Sheet_S4028-6K_EN.pdf
8. https://wiki.bambulab.com/filament-acc/abs-asa-pc/4adf3c9827a0475d8777e9b8cfd11fbe.pdf
