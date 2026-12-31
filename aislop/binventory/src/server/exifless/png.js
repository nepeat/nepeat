import { concat, damaged, latin1, Reader, text } from './bytes.js';
import { minimalExif, readExif, xmpHasGps } from './exif.js';
/** Optional chunks that change how the picture looks, including animation. */
const NEEDED = new Set('tRNS gAMA cHRM sRGB iCCP cICP mDCV mDCv cLLI cLLi sBIT bKGD hIST pHYs sPLT acTL fcTL fdAT'.split(' '));
function classify(type, body) {
    if (type === 'iCCP')
        return 'icc';
    if (NEEDED.has(type) || /^[A-Z]/.test(type))
        return undefined; // a capital first letter means "critical"
    if (type === 'eXIf')
        return 'exif';
    if (type === 'caBX')
        return 'c2pa';
    if (type === 'iTXt' && body.startsWith('XML:com.adobe.xmp'))
        return 'xmp';
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        // ImageMagick stores EXIF and IPTC as hexadecimal text.
        if (/^Raw profile type (exif|APP1)\0/.test(body))
            return 'exif';
        if (/^Raw profile type iptc\0/.test(body))
            return 'iptc';
        if (/^Raw profile type xmp\0/.test(body))
            return 'xmp';
        return 'text';
    }
    return 'other';
}
function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++)
            crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    return ~crc >>> 0;
}
function createChunk(type, body) {
    const out = concat([new Uint8Array(4), latin1(type), body, new Uint8Array(4)]);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    view.setUint32(out.length - 4, crc32(out.subarray(4, -4)));
    return out;
}
export function stripPng(bytes, { keepOrientation, keepColorProfile }) {
    const reader = new Reader(bytes);
    const metadata = [];
    const parts = [bytes.subarray(0, 8)];
    let hasGps = false;
    let orientation;
    let at = 8;
    let ended = false;
    while (at < bytes.length && !ended) {
        reader.nextPart();
        const next = at + 12 + reader.uint(at, 4);
        if (next > bytes.length)
            throw damaged('a PNG chunk has the wrong length');
        const type = text(bytes, at + 4, at + 8);
        const body = bytes.subarray(at + 8, next - 4);
        const kind = classify(type, text(body, 0, 40));
        if (type === 'eXIf') {
            const exif = readExif(body);
            hasGps ||= exif.hasGps;
            orientation ??= exif.orientation;
            if (!exif.minimal || (exif.orientation && !keepOrientation))
                metadata.push({ kind: 'exif', bytes: next - at });
        }
        else if (kind === undefined || (kind === 'icc' && keepColorProfile)) {
            parts.push(bytes.subarray(at, next));
        }
        else {
            if (kind === 'xmp')
                hasGps ||= xmpHasGps(text(body, 0, body.length));
            metadata.push({ kind, bytes: next - at });
        }
        ended = type === 'IEND';
        at = next;
    }
    if (at < bytes.length)
        metadata.push({ kind: 'trailing', bytes: bytes.length - at });
    // Right after the signature and the header chunk, which is always the first.
    if (keepOrientation && orientation)
        parts.splice(2, 0, createChunk('eXIf', minimalExif(orientation)));
    return { output: concat(parts), metadata, hasGps };
}
