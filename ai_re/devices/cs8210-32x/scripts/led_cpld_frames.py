#!/usr/bin/env python3
"""Extract the configuration RAM frames from a CS8210 LED CPLD v1 VME file."""
import argparse
from hashlib import sha256
from pathlib import Path

from vme_decode import analyse, decode


# Trellis devices.json places this 2100C ID in the MachXO3-4300 geometry.
# Compression and frame bit order follow libtrellis/src/Bitstream.cpp.
IDCODE = 'E12BC043'
FRAME_COUNT = 623
FRAME_BYTES = 195
PAD_BYTES = -FRAME_BYTES % 8
REVERSE_BITS = bytes(int(f'{n:08b}'[::-1], 2) for n in range(256))


def frame_crc(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ (0x8005 if crc & 0x8000 else 0)) & 0xffff
    return crc


def unpack_frames(pages):
    stream = pages.translate(REVERSE_BITS)
    # Preamble, two dummy bytes, RESET_CRC and WRITE_COMP_DIC. The VME
    # checks the part ID externally. The embedded stream omits VERIFY_ID.
    if not stream.startswith(bytes.fromhex('ffffbdb3 ffff 3b000000 02000000')):
        raise ValueError('unsupported LED configuration stream header')
    dictionary = bytes(1 << i for i in range(8)) + stream[14:22][::-1]
    if stream[22:30] != bytes.fromhex('46000000 b8e0026f'):
        raise ValueError('expected address reset and 623 compressed frames with a final CRC')
    position = 30 * 8

    def take(width):
        nonlocal position
        end = position + width
        if end > len(stream) * 8:
            raise ValueError('truncated compressed frame')
        byte_end = (end + 7) // 8
        word = int.from_bytes(stream[position // 8:byte_end], 'big')
        position = end
        return (word >> (byte_end * 8 - end)) & ((1 << width) - 1)

    cram = bytearray()
    for frame in range(FRAME_COUNT):
        row = bytearray(FRAME_BYTES + PAD_BYTES)
        for i in range(len(row)):
            if take(1):
                row[i] = take(8) if take(1) else dictionary[take(4)]
        if any(row[:PAD_BYTES]):
            raise ValueError(f'nonzero leading padding in frame {frame}')
        # Output byte 0 bit 0 is Trellis CRAM bit 0 of this frame.
        cram.extend(reversed(row[PAD_BYTES:]))
        position = (position + 7) // 8 * 8
    end = position // 8
    crc = frame_crc(stream[10:end])
    if stream[end:end + 2] != crc.to_bytes(2, 'big'):
        raise ValueError(f'frame CRC mismatch at {end:#x}, calculated {crc:04x}')
    return bytes(cram), crc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('vme', type=Path)
    parser.add_argument('--cram', type=Path, help='write frames in ascending order, 195 bytes each')
    args = parser.parse_args()
    header, events = decode(args.vme)
    if not header.get('crc_ok'):
        parser.exit(1, 'missing or invalid VME file CRC\n')
    flow, pages, _ = analyse(events)
    if flow['idcode_checks'] != [IDCODE]:
        parser.exit(1, f'expected a VME IDCODE check for {IDCODE}\n')
    try:
        cram, crc = unpack_frames(b''.join(pages))
    except ValueError as error:
        parser.exit(1, f'{error}\n')
    if args.cram:
        if args.cram.exists() and args.cram.samefile(args.vme):
            parser.exit(1, 'CRAM output must be a separate file from the VME input\n')
        args.cram.write_bytes(cram)
    print(f'{args.vme.name}  id=0x{IDCODE}  vme_crc={header["file_crc"]}  frame_crc={crc:04X}')
    print(f'{FRAME_COUNT} frames x {FRAME_BYTES * 8} bits  cram_sha256={sha256(cram).hexdigest()}')


if __name__ == '__main__':
    main()
