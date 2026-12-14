| Qty | Refs | Value | Part | Description |
|---:|---|---|---|---|
| 1 | U1 | ASM2464PD | ASMedia ASM2464PD | USB4/Thunderbolt to PCIe Gen4 x4 bridge, FCCSP-273 10x10 mm |
| 1 | U2 | W25Q32JV | Winbond W25Q32JVSSIQ | 32 Mbit SPI NOR flash, SOIC-8 208 mil (ASM2464PD firmware; clip-programmable) |
| 1 | U3 | TPD6E05U06 | Texas Instruments TPD6E05U06RVZR | 6-channel ESD array (CC, SBU, USB 2.0) |
| 1 | U4 | TPS25200 | Texas Instruments TPS25200DRVR | 5 V eFuse: 20 V tolerant input, 5.4 V output clamp, adjustable current limit, soft start |
| 1 | U5 | 74LVC1G08 | Texas Instruments SN74LVC1G08DCKR | Single AND gate with Ioff, SC-70-5 (PERST# qualified by FireWire-side power-good) |
| 4 | U10-U13 | TPS62823 | Texas Instruments TPS62823DLCR | 5.5 V 3 A synchronous buck, 2.2 MHz, VSON-HR-8 |
| 1 | U14 | TLV75518P | Texas Instruments TLV75518PDBVR | 500 mA LDO, fixed 1.8 V, SOT-23-5 |
| 1 | U15 | TPS22919 | Texas Instruments TPS22919DCKR | 1.5 A load switch, controlled rise (3.3 V to the FireWire side after 1.5 V) |
| 1 | U16 | TPS61089 | Texas Instruments TPS61089RNRR | 12.6 V 7 A synchronous boost, VQFN-11 |
| 2 | U18, U22 | TPS3808G01 | Texas Instruments TPS3808G01DBVR | Supervisor, adjustable 0.405 V sense, 300 ms fixed or capacitor-set delay, SOT-23-6 |
| 1 | U20 | XIO2213BZAY | Texas Instruments XIO2213BZAY | PCIe to IEEE 1394b OHCI + 3-port PHY, NFBGA-167 (ZAY) 12x12 mm |
| 1 | U21 | 24LC02B | Microchip 24LC02BT-I/OT | 2 kbit I2C EEPROM, SOT-23-5 (1394 GUID / OHCI config) |
| 1 | U23 | TPD4S1394 | Texas Instruments TPD4S1394DQLR | FireWire ESD clamp + live-insertion (late-VG) detector: cuts cable power on a fault |
| 1 | U24 | TPS259631 | Texas Instruments TPS259631DDAR | 19 V eFuse, adjustable current limit, auto-retry (cable power) |
| 1 | J1 | USB-C (TB3/USB4) | Molex 105450-0101 | USB Type-C receptacle, 24-pin, top-mount dual-row SMT |
| 1 | J2 | 1394b 9-pin bilingual | YWF (Yuwenfa) PI4FW-R22B-003 | IEEE 1394b 9-pin bilingual receptacle, right-angle SMT (alt: Adam Tech MFW-D-S-RA-SMT-2) |
| 1 | X1 | 98.304MHz | SiTime SiT8209AC-22-18E-98.304000 | Oscillator 98.304 MHz, 1.8 V CMOS, +/-25 ppm, <1 ps RMS phase jitter, 3225 4-pad |
| 1 | Y1 | 25MHz | Abracon ABM8AIG-25.000MHZ-12-2Z-T3 | Crystal 25.000 MHz, CL 12 pF, +/-20 ppm, 3225 4-pad (example MPN: confirm at order) |
| 8 | D1-D8 | TPD1E01B04 | Texas Instruments TPD1E01B04DPYR | ESD diode 0.18 pF, DPY 0402 X1SON (1.0 x 0.6 mm), rated for USB 3.1 Gen 2 / Thunderbolt 3 |
| 1 | D20 | TVS0500 | Texas Instruments TVS0500DRVR | 5 V flat-clamp surge protector |
| 2 | D21, D25 | green | generic | LED green 0402 |
| 1 | D22 | PMEG6020ER | Nexperia PMEG6020ER,115 | Schottky 60 V 2 A SOD-123W (blocks other power providers on the bus) |
| 1 | D23 | SMF33A | Littelfuse SMF33A | TVS 33 V standoff, SOD-123FL (cable-power transients) |
| 1 | D24 | red | generic | LED red 0402 |
| 1 | D26 | 1N4148WS | Diodes Incorporated 1N4148WS-7-F | Switching diode SOD-323 (late-VG fault opens the cable-power switch) |
| 4 | L1-L4 | 18n | Murata LQG15HS18NJ02D | Inductor 18 nH 0402 (S800 peaking) |
| 4 | L5-L8 | 470n | Murata DFE201612E-R47M=P2 | Inductor 470 nH 5 A 2016 |
| 1 | L9 | 2.2u | Coilcraft XAL4020-222MEC | Inductor 2.2 uH 5.6 A 4x4x2 mm |
| 5 | FB1-FB5 | 120R | Murata BLM15PX121SN1D | Ferrite bead 120 ohm at 100 MHz, 2 A, 55 mohm, 0402 |
| 6 | C1, C3, C5, C7, C17, C18 | 220n | generic | MLCC 220 nF 6.3 V X5R 0201 |
| 4 | C2, C4, C6, C8 | 330n | generic | MLCC 330 nF 6.3 V X5R 0201 |
| 1 | C9 | 4.7u | generic | MLCC 4.7 uF 25 V X5R 0603 |
| 38 | C10, C16, C20, C41, C42, C44-C46, C48-C52, C55-C57, C59-C63, C66, C67, C70-C73, C78, C80, C91, C95-C98, C112, C118, C120, C123 | 100n | generic | MLCC 100 nF 50 V X7R 0402 |
| 5 | C11, C122, C124-C126 | 22u | generic | MLCC 22 uF 25 V X5R 0805 |
| 16 | C12, C13, C43, C53, C64, C74-C77, C84, C87, C90, C93, C113-C115 | 1u | generic | MLCC 1 uF 10 V X5R 0402 |
| 17 | C14, C23-C30, C32-C36, C38-C40 | 2.2u | generic | MLCC 2.2 uF 6.3 V X5R 0201 |
| 1 | C15 | 10p | generic | MLCC 10 pF 50 V C0G 0402 |
| 9 | C19, C54, C65, C69, C79, C81, C82, C85, C88 | 1n | generic | MLCC 1 nF 50 V C0G 0402 |
| 6 | C21, C22, C102, C105, C108, C111 | 22u | generic | MLCC 22 uF 6.3 V X5R 0603 |
| 10 | C31, C37, C47, C58, C68, C101, C104, C107, C110, C119 | 10u | generic | MLCC 10 uF 10 V X5R 0603 |
| 6 | C83, C86, C89, C92, C99, C121 | 10n | generic | MLCC 10 nF 50 V X7R 0402 |
| 1 | C94 | 270p | generic | MLCC 270 pF 50 V C0G 0402 |
| 4 | C100, C103, C106, C109 | 120p | generic | MLCC 120 pF 50 V C0G 0402 |
| 9 | R1-R8, R95 | 220k | generic | Resistor 220 kohm 1% 0201 |
| 16 | R9, R10, R12, R17, R26, R27, R56, R71, R75, R76, R80, R82, R84, R88, R91, R93 | 100k | generic | Resistor 100 kohm 1% 0402 |
| 3 | R11, R70, R94 | 40.2k | generic | Resistor 40.2 kohm 1% 0402 |
| 10 | R13, R16, R18, R19, R21, R24, R25, R35, R52, R53 | 4.7k | generic | Resistor 4.7 kohm 1% 0402 |
| 11 | R14, R28, R29, R39, R44, R57, R64-R66, R83, R90 | 10k | generic | Resistor 10 kohm 1% 0402 |
| 2 | R15, R55 | 12.1k | generic | Resistor 12.1 kohm 1% 0402 |
| 2 | R23, R59 | 0 | generic | Resistor 0 ohm jumper 0402 |
| 13 | R32, R36, R38, R40-R42, R46, R47, R49, R67, R68, R73, R96 | 1k | generic | Resistor 1 kohm 1% 0402 |
| 2 | R33, R48 | 470 | generic | Resistor 470 ohm 1% 0402 |
| 1 | R37 | 14.5k | Yageo RT0402BRE0714K5L | Resistor 14.5 kohm 0.1% 0402, thin film (E192) |
| 1 | R50 | 6.34k | generic | Resistor 6.34 kohm 1% 0402 |
| 5 | R51, R60-R63 | 56.2 | generic | Resistor 56.2 ohm 1% 0402 |
| 2 | R54, R79 | 75k | generic | Resistor 75 kohm 1% 0402 |
| 2 | R58, R69 | 1M | generic | Resistor 1 Mohm 1% 0402 |
| 2 | R72, R74 | 453k | generic | Resistor 453 kohm 1% 0402 |
| 1 | R77 | 324k | generic | Resistor 324 kohm 0.1% 0402, thin film |
| 3 | R78, R81, R87 | 150k | generic | Resistor 150 kohm 0.1% 0402, thin film |
| 2 | R89, R92 | 11.3k | generic | Resistor 11.3 kohm 1% 0402 |
| 1 | Q1 | BSS138W | Diodes Incorporated BSS138W-7-F | N-MOSFET 50 V 0.2 A SOT-323 (pulls CLKREQ# low while the 1394 side is up) |
| 1 | U17 | TLV75801P (DNP) | Texas Instruments TLV75801PDBVR | 500 mA adjustable LDO: 1.95 V PHY core supply, XIO2213A builds only |
| 2 | FB6, FB7 | 120R (DNP) | Murata BLM15PX121SN1D | Ferrite bead 120 ohm at 100 MHz, 2 A, 55 mohm, 0402 |
| 2 | C116, C117 | 1u (DNP) | generic | MLCC 1 uF 10 V X5R 0402 |
| 3 | R20, R22, R30 | 4.7k (DNP) | generic | Resistor 4.7 kohm 1% 0402 |
| 3 | R31, R34, R45 | 0 (DNP) | generic | Resistor 0 ohm jumper 0402 |
| 1 | R43 | 1k (DNP) | generic | Resistor 1 kohm 1% 0402 |
| 1 | R85 | 25.5k (DNP) | generic | Resistor 25.5 kohm 1% 0402 |
| 1 | R86 | 10k (DNP) | generic | Resistor 10 kohm 1% 0402 |
