import { text } from './bytes.js';
import { stripHeif } from './heif.js';
import { stripJpeg } from './jpeg.js';
import { stripPng } from './png.js';
import { ExiflessError } from './types.js';
import { stripWebp } from './webp.js';
export { ExiflessError } from './types.js';
export { MAX_IMAGE_PARTS } from './bytes.js';
/** Tells the format by content. File names and MIME types can be wrong. */
function detect(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
        return 'jpeg';
    if (text(bytes, 0, 8) === '\x89PNG\r\n\x1a\n')
        return 'png';
    if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP')
        return 'webp';
    if (text(bytes, 4, 8) === 'ftyp') {
        // Skips the 4 version bytes between the main brand and the compatible ones.
        const size = Math.min(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0), 256);
        const brands = [text(bytes, 8, 12)];
        for (let at = 16; at + 4 <= size; at += 4)
            brands.push(text(bytes, at, at + 4));
        if (brands.some((brand) => /^avi[fs]$/.test(brand)))
            return 'avif';
        if (brands.some((brand) => /^(he[iv][cxms]|mif1|msf1)$/.test(brand)))
            return 'heic';
    }
    throw new ExiflessError('UNSUPPORTED_FORMAT', 'The input is not a JPEG, PNG, WebP, HEIC or AVIF file.');
}
export function stripBytes(input) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    const format = detect(bytes);
    const handlers = { jpeg: stripJpeg, png: stripPng, webp: stripWebp, heic: stripHeif, avif: stripHeif };
    return handlers[format](bytes, { keepOrientation: true, keepColorProfile: true }).output;
}
