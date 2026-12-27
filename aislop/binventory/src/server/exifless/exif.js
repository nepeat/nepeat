import { Reader } from './bytes.js';
const ORIENTATION = 0x0112;
const GPS = 0x8825;
/** A TIFF block with no tags, or with only the orientation. */
export function minimalExif(orientation) {
    // "MM", 42, offset of the first directory (8), number of tags, tags of 12 bytes, offset of the next directory.
    const header = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
    const tags = orientation ? [0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0] : [0, 0];
    return new Uint8Array([...header, ...tags, 0, 0, 0, 0]);
}
/** Reads the first tag directory. Broken EXIF gives no tags, because the whole block is removed anyway. */
export function readExif(tiff) {
    let orientation;
    let hasGps = false;
    try {
        const reader = new Reader(tiff);
        const little = reader.uint(0, 2) === 0x4949;
        const start = reader.uint(4, 4, little);
        const count = reader.uint(start, 2, little);
        for (let i = 0; i < count; i++) {
            const at = start + 2 + i * 12;
            const tag = reader.uint(at, 2, little);
            if (tag === GPS)
                hasGps = true;
            if (tag === ORIENTATION) {
                const value = reader.uint(at + 8, 2, little);
                // 1 means upright, which is also the meaning of no tag.
                if (value >= 2 && value <= 8)
                    orientation = value;
            }
        }
    }
    catch {
        // Keep what was read.
    }
    const plain = minimalExif(orientation);
    const minimal = tiff.length >= plain.length && tiff.every((byte, i) => byte === (plain[i] ?? 0));
    return { orientation, hasGps, minimal };
}
export const xmpHasGps = (xml) => /GPS(Latitude|Longitude)/.test(xml);
