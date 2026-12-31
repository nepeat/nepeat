import { Buffer } from 'node:buffer';
import { ExiflessError } from './types.js';
export const MAX_IMAGE_PARTS = 65536;
export function damaged(what) {
    return new ExiflessError('DAMAGED', `The file is damaged: ${what}.`);
}
/** Reads bytes as one character each. */
export function text(bytes, start, end) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1', start, end);
}
export const latin1 = (value) => Uint8Array.from(value, (char) => char.charCodeAt(0));
export function concat(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}
/** Reads numbers, and throws a clear error in place of a RangeError when the file ends early. */
export class Reader {
    bytes;
    #view;
    #partsLeft = MAX_IMAGE_PARTS;
    constructor(bytes) {
        this.bytes = bytes;
        this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    nextPart() {
        if (--this.#partsLeft < 0)
            throw damaged('too many picture sections');
    }
    /** An unsigned number of 0, 1, 2, 4 or 8 bytes. */
    uint(at, size, littleEndian = false) {
        if (at < 0 || at + size > this.bytes.length)
            throw damaged('it ends too early');
        switch (size) {
            case 0:
                return 0;
            case 1:
                return this.#view.getUint8(at);
            case 2:
                return this.#view.getUint16(at, littleEndian);
            case 4:
                return this.#view.getUint32(at, littleEndian);
            case 8:
                return Number(this.#view.getBigUint64(at, littleEndian));
            default:
                throw damaged(`it uses a ${size}-byte number`);
        }
    }
}
