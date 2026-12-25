# Cooling estimate

Source: `cooling.py`. Full output: [cooling.txt](cooling.txt). All chip temperatures are for a 25 C room; add or subtract any difference one for one.

## What is known

| Fact | Value | Source |
|---|---|---|
| Idle, no airflow | 94 C | nepeat's card |
| Idle, free-standing 120 x 38 mm, 5300 rpm fan | 44 C | nepeat's card; room temperature not recorded |
| Power, idle and loaded | about 24 W and 42 W | measured by others [1][2] |
| NVIDIA's maximum for a similar card | 63 W | quoted second hand [3] |
| Warning, firmware shutdown, hardware shutdown | 105, 115 and 130 C | NVIDIA [4] |
| Air direction | heatsink to ports; the reverse is prohibited | NVIDIA [5] |
| Fan pressure, flow and noise at each speed | `fans.json` | Cybenetics tests [6][7][8] |

NVIDIA publishes no fin count, pressure drop or heatsink resistance for this card.

## Method

1. Fin spacing, fin height, chip-to-heatsink resistance, leakage and the air speed during the 44 C reading are drawn at random from plausible ranges.
2. Only combinations that reproduce the 44 C reading are kept: 22% of 80,000. The first 1,500 are used.
3. For each one, the measured fan curve is matched to the duct, the leaks and the grilles to find the flow through the fins, then the chip temperature.

So the result is tied to one real reading. An outside check: someone else's printed case with one 80 mm Noctua behind a BlueField-2 runs at about 65 C [2], which agrees with the quiet, loaded figure here.

## Fan choice

Loaded card, 42 W, at equal total noise. The first four columns have every fan running.

| Noise, dB(A) | one NF-A14x25 G2 | one P12 Pro | two NF-A12x25 G2 | **two P12 Pro** | two P12 Pro, one stopped |
|---|---|---|---|---|---|
| 20 | 76 C | 67 C | 66 C | **63 C** | 72 C |
| 25 | 68 C | 63 C | 62 C | **59 C** | 66 C |
| 30 | 64 C | 60 C | 59 C | **57 C** | 62 C |
| 35 | 63 C | 57 C | 57 C | **55 C** | 59 C |

- The fins need only about 3 to 8 CFM, but they need pressure. That favours small, fast, stacked fans over one large one.
- The P12 Pro can also go much faster than the Noctuas, which is useful for a hotter card.
- The noise figures are for fans in free air. Here they work close to their maximum pressure, where fans are often louder and rougher. Expect more than the table says.

## Reaching 40-50 C

| | Share of samples at or below 50 C |
|---|---|
| Idle, 1300 rpm, 19 dB(A) | 83% |
| Idle, 1800 rpm, 28 dB(A) | 99% |
| Loaded, 1800 rpm, 28 dB(A) | 4% |
| Loaded, 3000 rpm, 43 dB(A) | 26% |

More noise does not buy the goal under load. With unlimited air the loaded chip would still sit at about 38 C (31-43), so about half of the 25 C between room and goal is gone before the air does its part. A better heatsink or thermal paste, or a cooler room, would do more.

## Fans beside the card or at its tail

Beside the card costs one more bend: 63.8 C against 63.5 C, far inside the error. Fans at the tail would add about 60 mm of length, which no longer prints in one piece on either printer, and would sit where the board's cables leave.

## Port cages

The cages sit in the air leaving the fins, as in any server.

| Speed, load | Air leaving the fins | Jet of room air onto the cages |
|---|---|---|
| 1300 rpm, 24 W | 36 C (34-39) | 1.2 CFM at 5.6 m/s |
| 1300 rpm, 42 W | 45 C (40-50) | 1.2 CFM at 5.6 m/s |
| 1800 rpm, 42 W | 37 C (35-41) | 1.6 CFM at 7.8 m/s |

The jet is about twice as fast as the air it crosses, so it should reach the cages. That is a calculation, not a flow simulation.

## Fans stopped

Asked for: 99 C at the card, held for as long as nobody notices. Also checked at 115 C, where the card's firmware shuts it down.

| Heatsink held at | Air beside the card | Duct gate on the heatsink | Hood wall |
|---|---|---|---|
| 99 C | 41 C (37-46) | 81 C (77-86) | 32 C (28-36) |
| 115 C | 44 C (39-49) | 93 C (88-98) | 33 C (29-37) |

- PC FR deflects under load at 108 to 113 C [9], so the hottest printed part keeps a margin of 10 C or more even in the second case. The parts near the card carry almost no load.
- The heatsink's roof faces open space with a grille above it, so warm air can rise out.
- **A loaded card may not hold at 99 C.** Idle alone reached 94 C with no airflow. Under load it could go on to its own shutdown at 115 C.
- The OCuLink jack (rated 85 C) and the Thunderbolt enclosure sit below the heatsink, away from the rising air. I estimate 50 to 65 C at the jack. Nobody has measured it.

## Biggest unknowns

In order of effect on the loaded result: air speed during the 44 C reading, chip-to-heatsink resistance, room temperature during that reading, share of heat leaving through the fins, fin height. One temperature log with a ducted fan and a known room temperature would narrow the range more than any further calculation.

## Sources, checked 2026-12-25

1. https://lukas.im/2026/06/02/debian-13-on-bluefield-2/
2. https://forums.servethehome.com/index.php?threads/85-90-nvidia-mbf2h332a-aecot-bluefield-2-smartnic-p-series-dpu-25gbe-pcie4.55838/page-2
3. https://www.craigulmer.com/data/2023/231004_glinda_standup.pdf
4. https://networking-docs.nvidia.com/bluefield2hw/monitoring
5. https://networking-docs.nvidia.com/bluefield2hw/hardware-installation
6. https://www.cybenetics.com/evaluations/fans/195/ (NF-A12x25 G2)
7. https://www.cybenetics.com/evaluations/fans/140/ (NF-A14x25 G2)
8. https://www.cybenetics.com/evaluations/fans/175/ (P12 Pro)
9. https://wiki.bambulab.com/filament-acc/abs-asa-pc/4adf3c9827a0475d8777e9b8cfd11fbe.pdf
