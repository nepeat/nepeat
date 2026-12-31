import { concat, damaged, latin1, Reader, text } from './bytes.js';
import { minimalExif, readExif, xmpHasGps } from './exif.js';
const NEEDED = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);
const KINDS = { EXIF: 'exif', 'XMP ': 'xmp', ICCP: 'icc', C2PA: 'c2pa' };
/** Bits in the VP8X chunk that say which other chunks exist. */
const FLAG = { xmp: 0x04, exif: 0x08, icc: 0x20 };
export function stripWebp(bytes, { keepOrientation, keepColorProfile }) {
    const reader = new Reader(bytes);
    const metadata = [];
    const parts = [];
    let hasGps = false;
    let orientation;
    let extended;
    const end = 8 + reader.uint(4, 4, true);
    if (end > bytes.length)
        throw damaged('it ends too early');
    let at = 12;
    while (at + 8 <= end) {
        reader.nextPart();
        const size = reader.uint(at + 4, 4, true);
        const bodyEnd = at + 8 + size;
        if (bodyEnd > end)
            throw damaged('a WebP chunk has the wrong length');
        const next = Math.min(bodyEnd + (size % 2), end);
        const type = text(bytes, at, at + 4);
        const body = bytes.subarray(at + 8, bodyEnd);
        const kind = NEEDED.has(type) ? undefined : (KINDS[type] ?? 'other');
        if (kind === undefined || (kind === 'icc' && keepColorProfile)) {
            const chunk = bytes.slice(at, next);
            if (type === 'VP8X')
                extended = chunk;
            parts.push(chunk);
        }
        else if (kind === 'exif') {
            // Some programs put the JPEG prefix in front.
            const exif = readExif(text(body, 0, 4) === 'Exif' ? body.subarray(6) : body);
            hasGps ||= exif.hasGps;
            orientation ??= exif.orientation;
            if (!exif.minimal || (exif.orientation && !keepOrientation))
                metadata.push({ kind, bytes: next - at });
        }
        else {
            if (kind === 'xmp')
                hasGps ||= xmpHasGps(text(body, 0, body.length));
            metadata.push({ kind, bytes: next - at });
        }
        at = next;
    }
    if (end < bytes.length)
        metadata.push({ kind: 'trailing', bytes: bytes.length - end });
    // Without a VP8X chunk a WebP file cannot carry EXIF, so there is no orientation to keep.
    const writeExif = keepOrientation && orientation !== undefined && extended !== undefined;
    if (extended && extended.length > 8) {
        extended[8] &= ~(FLAG.exif | FLAG.xmp | (keepColorProfile ? 0 : FLAG.icc));
        if (writeExif)
            extended[8] |= FLAG.exif;
    }
    if (writeExif) {
        const exif = minimalExif(orientation);
        parts.push(latin1('EXIF'), new Uint8Array([exif.length, 0, 0, 0]), exif);
    }
    const output = concat([latin1('RIFF\0\0\0\0WEBP'), ...parts]);
    new DataView(output.buffer).setUint32(4, output.length - 8, true);
    return { output, metadata, hasGps };
}
