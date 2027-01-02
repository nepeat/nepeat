/**
 * Recorded on a CR2278 cradle (firmware PAADNS00-002-R02) with a DS2278 over USB in SNAPI mode, 2027-01-01.
 * Each line: milliseconds, which way, and the report with its ID. Left out: the acknowledgements, and zeros at the end of
 * long reports. `bulk` is the picture interface: 32 bytes ahead of a picture as they came, and of the picture only the
 * length of each transfer. The barcode is replaced by an invented one of the same length.
 * `pull` and `free` are the hand on the trigger, which the scanner does not report. Their times are estimates.
 */

/** Image mode set, renewed by way of barcode mode, and left by the scanner 30 seconds later. */
export const MODES = `
0 out 0301
4 in 21030100
6 in 2411
46 in 2411
25007 out 0300
25012 in 21030100
25014 in 2410
25058 in 2410
25063 out 0301
25066 in 21030100
25068 in 2411
25088 in 2411
55054 in 2410
55056 in 2410
65101 out 0300
65106 in 21030100
`;

/** Image mode sent a second time after 20 seconds: it ends 30 seconds after the first all the same. */
export const SAME_MODE = `
0 out 0301
10 in 21030100
12 in 2411
52 in 2411
20011 out 0301
20014 in 21030100
30004 in 2410
30006 in 2410
`;

/** A pull by report 0a in image mode: a picture, and barcode mode while the trigger is still pulled. */
export const BY_HOST = `
0 out 0301
4 in 21030100
5 in 2411
48 in 2411
708 out 0a01
716 in 210a0100
1383 bulk a05f00008002e0013102020089bf000000000000000000000000000000000000
1404 bulk +16384
1415 bulk +8096
1460 in 2410
1462 in 2410
1720 out 0a00
1726 in 210a0100
`;

/** A pull in image mode with a barcode in view: a picture and no scan. */
export const BARCODE_IN_VIEW = `
0 out 0301
2 in 21030100
8 in 2411
140 in 2411
4666 pull
4966 free
5336 bulk 1d9600008002e001310205000990000000000000000000000000000000000000
5357 bulk +16384
5378 bulk +16384
5386 bulk +5661
5432 in 2410
5434 in 2410
`;

/** Five short pulls with image mode set again after each, then barcode mode. The first report went out twice. */
export const PULLS = `
0 out 0301
3 in 21030100
5 in 2411
6 out 0301
7 in 21030100
161 in 2411
1813 pull
2113 free
2483 bulk 475400008002e001310206001495000000000000000000000000000000000000
2503 bulk +16384
2510 bulk +5191
2555 in 2410
2556 out 0301
2557 in 2410
2559 in 21030100
2561 in 2411
2603 in 2411
3386 pull
3686 free
4056 bulk d44900008002e0013102070003da000000000000000000000000000000000000
4078 bulk +16384
4081 bulk +2516
4125 in 2410
4126 out 0301
4127 in 2410
4129 in 21030100
4131 in 2411
4193 in 2411
5067 pull
5367 free
5737 bulk 334a00008002e00131020800e007000000000000000000000000000000000000
5758 bulk +16384
5761 bulk +2611
5804 in 2410
5805 out 0301
5805 in 2410
5807 in 21030100
5809 in 2411
5853 in 2411
6673 pull
6973 free
7343 bulk 7a4a00008002e00131020900dd0b000000000000000000000000000000000000
7363 bulk +16384
7367 bulk +2682
7409 in 2410
7410 out 0301
7411 in 2410
7413 in 21030100
7415 in 2411
7463 in 2411
8650 pull
8950 free
9320 bulk ba4a00008002e00131020a00be19000000000000000000000000000000000000
9340 bulk +16384
9344 bulk +2746
9385 in 2410
9386 out 0301
9387 in 2410
9389 in 21030100
9393 in 2411
9445 in 2411
10911 out 0300
10914 in 21030100
10915 in 2410
10951 in 2410
`;

/** A hold of some seconds in video mode: no frame on either endpoint, and the mode ends at the release. */
export const VIDEO = `
0 out 0302
4 in 21030100
6 in 2412
44 in 2412
2400 pull
5646 free
5696 in 2410
5698 in 2410
7507 out 0300
7510 in 21030100
`;

/** The scanner does not hear the cradle: the cradle says yes to everything, and each notice comes once. */
export const SILENT = `
0 out 0301
6 in 21030100
11 in 2411
1508 out 0300
1511 in 21030100
1513 in 2410
2515 out 0302
2519 in 21030100
2521 in 2412
3523 out 0300
3527 in 21030100
3529 in 2410
4530 out 0601
4531 in 21060100
4837 out 0201
4839 in 21020100
5543 out 0200
5545 in 21020100
5849 out 0401
5851 in 21040100
6355 out 0a01
6357 in 210a0100
7362 out 0a00
7363 in 210a0100
`;

/** The cradle answers for itself: the packet size, its model, and that it has no trigger mode (138). */
export const CRADLE = `
0 out 0d4000060006200004b0
1 in 210d0100
3 in 2700080008200000f000f0
6 out 0d400006000602000215
9 in 210d0100
11 in 27101d0021020002155301001300004352323237382d50433130303034575720
13 in 2700042000ffff
17 out 0d400006000602004e2c
19 in 210d0100
21 in 27101d002102004e2c530100130000434141444e5330302d3030322d52303220
25 in 2700042000ffff
30 out 0d40000600060200008a
35 in 210d0100
37 in 27000600060200ffff
`;

/** The barcode that was read after image and video mode. */
export const SCAN = `
0 in 2201000c0800303132333435363738393035
`;
