import { concat, damaged, latin1, Reader, text } from './bytes.js';
import { minimalExif, readExif, xmpHasGps } from './exif.js';
const EXIF = 'Exif\0\0';
const ICC = 'ICC_PROFILE\0';
/** Names the metadata in a segment, or gives undefined for segments the picture needs. */
function classify(marker, id) {
    if (marker === 0xfe)
        return 'text';
    if (marker < 0xe0 || marker > 0xef)
        return undefined;
    if (marker === 0xe0 && id.startsWith('JFIF\0'))
        return undefined;
    if (marker === 0xee && id.startsWith('Adobe'))
        return undefined; // says how colors are stored
    if (marker === 0xe1 && id.startsWith('Exif\0'))
        return 'exif';
    if (marker === 0xe1 && id.startsWith('http://ns.adobe.com/'))
        return 'xmp';
    if (marker === 0xe2 && id.startsWith(ICC))
        return 'icc';
    if (marker === 0xeb && id.startsWith('JP'))
        return 'c2pa';
    if (marker === 0xed)
        return 'iptc';
    return 'other';
}
/** Gives the position of the next marker after compressed picture data. */
function skipScan(bytes, at) {
    for (; at + 1 < bytes.length; at++) {
        if (bytes[at] !== 0xff)
            continue;
        const next = bytes[at + 1];
        // FF 00 is an escaped FF, FF FF is padding and D0 to D7 are restart markers inside the scan.
        if (next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7))
            return at;
    }
    return bytes.length;
}
export function stripJpeg(bytes, { keepOrientation, keepColorProfile }) {
    const reader = new Reader(bytes);
    const metadata = [];
    const parts = [bytes.subarray(0, 2)];
    let hasGps = false;
    let orientation;
    /** New EXIF goes after the JFIF segment, which must come first. */
    let exifIndex = 1;
    let at = 2;
    while (at < bytes.length) {
        reader.nextPart();
        if (bytes[at] !== 0xff)
            throw damaged('a JPEG marker is missing');
        while (bytes[at + 1] === 0xff)
            at++;
        const marker = reader.uint(at + 1, 1);
        if (marker === 0xd9) {
            parts.push(bytes.subarray(at, at + 2));
            at += 2;
            if (at < bytes.length)
                metadata.push({ kind: 'trailing', bytes: bytes.length - at });
            break;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            parts.push(bytes.subarray(at, at + 2));
            at += 2;
            continue;
        }
        const length = reader.uint(at + 2, 2);
        const next = at + 2 + length;
        if (length < 2 || next > bytes.length)
            throw damaged('a JPEG segment has the wrong length');
        const kind = classify(marker, text(bytes, at + 4, Math.min(next, at + 40)));
        let keep = kind === undefined || (kind === 'icc' && keepColorProfile);
        if (kind === 'exif') {
            const exif = readExif(bytes.subarray(at + 4 + EXIF.length, next));
            hasGps ||= exif.hasGps;
            orientation ??= exif.orientation;
            keep = false;
            if (!exif.minimal || (exif.orientation && !keepOrientation))
                metadata.push({ kind, bytes: next - at });
        }
        else if (!keep) {
            if (kind === 'xmp')
                hasGps ||= xmpHasGps(text(bytes, at + 4, next));
            metadata.push({ kind: kind, bytes: next - at });
        }
        const end = marker === 0xda ? skipScan(bytes, next) : next;
        if (keep)
            parts.push(bytes.subarray(at, end));
        if (marker === 0xe0 && keep && parts.length === 2)
            exifIndex = 2;
        at = end;
    }
    if (keepOrientation && orientation) {
        const body = concat([latin1(EXIF), minimalExif(orientation)]);
        parts.splice(exifIndex, 0, new Uint8Array([0xff, 0xe1, 0, body.length + 2]), body);
    }
    return { output: concat(parts), metadata, hasGps };
}
