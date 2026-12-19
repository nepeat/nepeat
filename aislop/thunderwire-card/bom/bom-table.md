| Qty | Refs | Value | Part | LCSC | Description |
|---:|---|---|---|---|---|
| 1 | U1 | ASM2464PD | ASMedia ASM2464PD |  | USB4/Thunderbolt to PCIe Gen4 x4 bridge, FCCSP-273 10x10 mm |
| 1 | U2 | W25Q32JV | Winbond W25Q32JVSNIQ | C5355146 | 32 Mbit SPI NOR flash, SOIC-8 150 mil, 1.75 mm high (ASM2464PD firmware; clip-programmable) |
| 1 | U3 | TPD6E05U06 | Texas Instruments TPD6E05U06RVZR | C962978 | 6-channel ESD array (CC, SBU, USB 2.0; one channel spare) |
| 1 | U4 | TPS25200 | Texas Instruments TPS25200DRVR | C128401 | 5 V eFuse: 20 V tolerant input, 5.4 V output clamp, adjustable current limit, soft start |
| 1 | U5 | 74LVC1G97 | Diodes Incorporated 74LVC1G97DW-7 | C460532 | Configurable gate, Schmitt-trigger inputs, Ioff, SC-70-6 (as an AND: PERST# qualified by FireWire-side power-good) |
| 1 | U6 | HUSB332A | Hynetek HUSB332A_U31DA | C7471912 | USB Type-C cable marker (SOP'), factory default: USB 3.2 Gen 2 passive cable; DFN-6 2 x 2 mm (pin-compatible HUSB332B_U31DA: USB4 Gen 3) |
| 4 | U10-U13 | TPS62823 | Texas Instruments TPS62823DLCR | C2693497 | 5.5 V 3 A synchronous buck, 2.2 MHz, VSON-HR-8 |
| 1 | U15 | TPS22919 | Texas Instruments TPS22919DCKR | C2149796 | 1.5 A load switch, controlled rise (3.3 V to the FireWire side, the first rail up) |
| 1 | U16 | TPS61089 | Texas Instruments TPS61089RNRR | C165129 | 12.6 V 7 A synchronous boost, VQFN-11 |
| 2 | U18, U22 | TPS3808G01 | Texas Instruments TPS3808G01DBVR | C19653 | Supervisor, adjustable 0.405 V sense, 300 ms fixed or capacitor-set delay, SOT-23-6 |
| 1 | U20 | L-FW643E-2 | LSI (Agere) L-FW643E-2 |  | PCIe to IEEE 1394b OHCI link + 3-port PHY, 127-ball BGA 7x7 mm |
| 1 | U23 | TPD4S1394 | Texas Instruments TPD4S1394DQLR | C2867395 | FireWire ESD clamp + live-insertion (late-VG) detector: cuts cable power on a fault |
| 1 | U24 | TPS259631 | Texas Instruments TPS259631DDAR | C2155778 | 19 V eFuse, adjustable current limit, auto-retry (cable power) |
| 1 | J1 | USB-C plug (TB3/USB4) | Molex 105444-0001 | C134082 | USB Type-C plug, 22 contacts, straddle mount on a 0.8 mm board (the plug of Framework's Expansion Card reference design) |
| 1 | J2 | 1394b 9-pin bilingual | YWF (Yuwenfa) PI4FW-R22B-003 | C55061496 | IEEE 1394b 9-pin bilingual receptacle, right-angle SMT (alt: Adam Tech MFW-D-S-RA-SMT-2) |
| 1 | Y1 | 25MHz | YXC X322525MOB4SI | C9006 | Crystal 25.000 MHz, CL 12 pF, +/-10 ppm, 3225 4-pad |
| 1 | Y2 | 24.576MHz | YXC X322524576MOB4SI | C70568 | Crystal 24.576 MHz, CL 12 pF, +/-10 ppm, 3225 4-pad |
| 8 | D1-D8 | TPD1E01B04 | Texas Instruments TPD1E01B04DPYRQ1 | C3705129 | ESD diode 0.2 pF, DPY 0402 X1SON (1.0 x 0.6 mm), rated for USB 3.1 Gen 2 / Thunderbolt 3 |
| 1 | D20 | TVS0500 | Texas Instruments TVS0500DRVR | C609571 | 5 V flat-clamp surge protector |
| 1 | D22 | PMEG6020ER | Nexperia PMEG6020ER,115 | C98663 | Schottky 60 V 2 A SOD-123W (blocks other power providers on the bus) |
| 1 | D23 | SMF33A | Littelfuse SMF33A | C720059 | TVS 33 V standoff, SOD-123FL (cable-power transients) |
| 1 | D26 | 1N4148WS | JSCJ 1N4148WS | C2128 | Switching diode SOD-323 (late-VG fault opens the cable-power switch) |
| 4 | L1-L4 | 470n | Murata DFE201612E-R47M=P2 | C668312 | Inductor 470 nH 5 A 2016 |
| 1 | L5 | 2.2u | Coilcraft XAL4020-222MEC | C3151182 | Inductor 2.2 uH 5.6 A 4x4x2 mm |
| 4 | FB1-FB4 | 120R | TDK MPZ1005S121HT000 | C275478 | Ferrite bead 120 ohm at 100 MHz, 2 A, 55 mohm, 0402 |
| 8 | C1, C3, C5, C7, C17, C18, C41, C42 | 220n | CCTC TCC0201X5R224K6R3ZT | C5142561 | MLCC 220 nF 6.3 V X5R 0201 |
| 6 | C2, C4, C6, C8, C43, C69 | 330n | Murata GRM033R61E334KE15D | C723889 | MLCC 330 nF 25 V X5R 10% 0201 |
| 1 | C9 | 4.7u | Samsung CL10A475KA8NQNC | C69335 | MLCC 4.7 uF 25 V X5R 0603 |
| 15 | C10, C16, C20, C47, C68, C71-C74, C88, C90, C92, C95, C99, C100 | 100n | Samsung CL05B104KB5NNNC | C960916 | MLCC 100 nF 50 V X7R 0402 |
| 5 | C11, C94, C96-C98 | 22u | Samsung CL21A226MAYNNNE | C602037 | MLCC 22 uF 25 V X5R 0805 |
| 3 | C12, C13, C89 | 1u | Samsung CL05A105KP5NNNC | C14445 | MLCC 1 uF 10 V X5R 0402 |
| 36 | C14, C23-C30, C32-C36, C38-C40, C48-C56, C58-C67 | 2.2u | Samsung CL03A225MQ3CRNC | C77762 | MLCC 2.2 uF 6.3 V X5R 0201 |
| 1 | C15 | 10p | FH 0402CG100J500NT | C1545 | MLCC 10 pF 50 V C0G 0402 |
| 3 | C19, C75, C93 | 10n | CCTC TCC0402X7R103M500AT | C696856 | MLCC 10 nF 50 V X7R 0402 |
| 6 | C21, C22, C78, C81, C84, C87 | 22u | Samsung CL10A226MQ8NRNC | C59461 | MLCC 22 uF 6.3 V X5R 0603 |
| 8 | C31, C37, C57, C77, C80, C83, C86, C91 | 10u | Samsung CL10A106KP8NNNC | C19702 | MLCC 10 uF 10 V X5R 0603 |
| 2 | C44, C45 | 18p | Murata GRM1555C1H180JA01D | C33149 | MLCC 18 pF 50 V C0G 0402 |
| 1 | C70 | 270p | YAGEO CC0402JRNPO9BN271 | C107003 | MLCC 270 pF 50 V C0G 0402 |
| 4 | C76, C79, C82, C85 | 120p | YAGEO CC0402JRNPO9BN121 | C106996 | MLCC 120 pF 50 V C0G 0402 |
| 9 | R1-R8, R86 | 220k | YAGEO RC0201FR-07220KL | C142020 | Resistor 220 kohm 1% 0201 |
| 18 | R9, R10, R16, R25, R26, R49, R64-R66, R68, R69, R73, R74, R76, R77, R79, R82, R84 | 100k | UNI-ROYAL 0402WGF1003TCE | C25741 | Resistor 100 kohm 1% 0402 |
| 3 | R11, R63, R85 | 40.2k | UNI-ROYAL 0402WGF4022TCE | C25893 | Resistor 40.2 kohm 1% 0402 |
| 9 | R12, R15, R17, R18, R20, R23, R24, R34, R37 | 4.7k | UNI-ROYAL 0402WGF4701TCE | C25900 | Resistor 4.7 kohm 1% 0402 |
| 12 | R13, R27, R28, R36, R38, R39, R44, R50, R57-R59, R81 | 10k | UNI-ROYAL 0402WGF1002TCE | C25744 | Resistor 10 kohm 1% 0402 |
| 2 | R14, R48 | 12.1k | YAGEO RC0402FR-0712K1L | C132157 | Resistor 12.1 kohm 1% 0402 |
| 1 | R22 | 0 | YAGEO RC0402FR-070RL | C106231 | Resistor 0 ohm jumper 0402 |
| 3 | R31, R60, R61 | 1k | FOJAN FRC0402F1001TS | C2906864 | Resistor 1 kohm 1% 0402 |
| 2 | R32, R43 | 470 | UNI-ROYAL 0402WGF4700TCE | C25117 | Resistor 470 ohm 1% 0402 |
| 2 | R40, R67 | 453k | UNI-ROYAL 0402WGF4533TCE | C27009 | Resistor 453 kohm 1% 0402 |
| 1 | R41 | 191 | generic |  | Resistor 191 ohm 1% 0201 |
| 1 | R42 | 2.94k | FH RC-01W2941FT | C320809 | Resistor 2.94 kohm 1% 0201 |
| 2 | R47, R72 | 75k | UNI-ROYAL 0402WGF7502TCE | C25798 | Resistor 75 kohm 1% 0402 |
| 2 | R51, R62 | 1M | UNI-ROYAL 0402WGF1004TCE | C26083 | Resistor 1 Mohm 1% 0402 |
| 4 | R53-R56 | 56.2 | RALEC RTT0256R2FTH | C159009 | Resistor 56.2 ohm 1% 0402 |
| 1 | R70 | 220k | YAGEO RT0402BRD07220KL | C852641 | Resistor 220 kohm 0.1% 0402, thin film |
| 1 | R71 | 102k | YAGEO RT0402BRD07102KL | C852473 | Resistor 102 kohm 0.1% 0402, thin film |
| 2 | R75, R78 | 150k | UNI-ROYAL 0402WGF1503TCE | C25755 | Resistor 150 kohm 1% 0402 |
| 2 | R80, R83 | 11.3k | LIZ CR0402FF1132G | C100212 | Resistor 11.3 kohm 1% 0402 |
| 1 | Q1 | BSS138W | LRC LBSS138WT1G | C383201 | N-MOSFET 50 V 0.2 A SOT-323 (pulls CLKREQ# low while the 1394 side is powered) |
| 1 | U21 | 24LC02B (DNP) | Microchip 24LC02BT-I/OT |  | 2 kbit I2C EEPROM, SOT-23-5 (1394 GUID / OHCI configuration; option) |
| 1 | C46 | 100n (DNP) | Samsung CL05B104KB5NNNC | C960916 | MLCC 100 nF 50 V X7R 0402 |
| 4 | R19, R21, R45, R46 | 4.7k (DNP) | UNI-ROYAL 0402WGF4701TCE | C25900 | Resistor 4.7 kohm 1% 0402 |
| 1 | R29 | 1k (DNP) | FOJAN FRC0402F1001TS | C2906864 | Resistor 1 kohm 1% 0402 |
| 2 | R30, R33 | 0 (DNP) | YAGEO RC0402FR-070RL | C106231 | Resistor 0 ohm jumper 0402 |
