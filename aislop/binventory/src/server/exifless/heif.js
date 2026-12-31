import { damaged, Reader, text } from './bytes.js';
import { minimalExif, readExif, xmpHasGps } from './exif.js';
/** Boxes at the top of the file that the picture needs. */
const NEEDED = new Set(['ftyp', 'styp', 'meta', 'mdat', 'moov', 'moof', 'sidx', 'mfra', 'free', 'skip']);
const MAX_BOXES = 65536;
const MAX_LOCATIONS = 4096;
function* boxes(reader, at, end) {
    while (at + 8 <= end) {
        if (--reader.boxesLeft < 0)
            throw damaged('too many picture boxes');
        let size = reader.uint(at, 4);
        let body = at + 8;
        if (size === 1) {
            size = reader.uint(at + 8, 8);
            body += 8;
        }
        else if (size === 0) {
            size = end - at;
        }
        if (size < body - at || at + size > end)
            throw damaged('a box has the wrong length');
        yield { type: text(reader.bytes, at + 4, at + 8), start: at, body, end: at + size };
        at += size;
    }
}
/** Reads a text that ends with a zero byte. Gives the text and the position after it. */
function readText(bytes, at, end) {
    let stop = at;
    while (stop < end && bytes[stop] !== 0)
        stop++;
    return [text(bytes, at, stop), stop + 1];
}
/** "iinf" lists the items in the file with their types. */
function readItems(reader, { body, end }) {
    const items = new Map();
    const countSize = reader.uint(body, 1) === 0 ? 2 : 4;
    for (const box of boxes(reader, body + 4 + countSize, end)) {
        if (box.type !== 'infe')
            continue;
        const version = reader.uint(box.body, 1);
        if (version < 2)
            throw damaged('it uses an old item list');
        const idSize = version === 2 ? 2 : 4;
        const id = reader.uint(box.body + 4, idSize);
        const typeAt = box.body + 4 + idSize + 2;
        const type = text(reader.bytes, typeAt, typeAt + 4);
        const [, afterName] = readText(reader.bytes, typeAt + 4, box.end);
        const contentType = type === 'mime' ? readText(reader.bytes, afterName, box.end)[0] : '';
        items.set(id, { type, contentType });
    }
    return items;
}
/** "iloc" lists where the bytes of each item are. */
function readLocations(reader, { body, end: boxEnd }, idat) {
    const locations = new Map();
    if (body + 6 > boxEnd)
        throw damaged('incomplete item locations');
    const version = reader.uint(body, 1);
    const sizes = reader.uint(body + 4, 2);
    const [offsetSize, lengthSize, baseSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15];
    const indexSize = version > 0 ? sizes & 15 : 0;
    const wide = version < 2 ? 2 : 4;
    let at = body + 6;
    const read = (size) => {
        if (at + size > boxEnd)
            throw damaged('incomplete item locations');
        return reader.uint((at += size) - size, size);
    };
    const count = read(wide);
    if ((reader.locationsLeft -= count) < 0)
        throw damaged('too many item locations');
    for (let i = 0; i < count; i++) {
        const id = read(wide);
        const method = version > 0 ? read(2) & 15 : 0;
        const source = read(2);
        const base = read(baseSize);
        const extents = [];
        const pieces = read(2);
        const width = indexSize + offsetSize + lengthSize;
        if ((reader.locationsLeft -= pieces) < 0 || (width === 0 && pieces > 1) || at + pieces * width > boxEnd)
            throw damaged('invalid item pieces');
        for (let left = pieces; left > 0; left--) {
            read(indexSize);
            extents.push([base + read(offsetSize), read(lengthSize)]);
        }
        locations.set(id, () => {
            // 0 counts from the start of the file and 1 from the "idat" box.
            if (source !== 0 || method > 1 || (method === 1 && !idat))
                throw damaged('metadata is stored in an unknown way');
            const origin = method === 1 ? idat.body : 0;
            const limit = method === 1 ? idat.end : reader.bytes.length;
            return extents.map(([offset, length]) => {
                const start = origin + offset;
                const end = length === 0 ? limit : start + length;
                if (start > end || end > limit)
                    throw damaged('metadata points outside the file');
                return [start, end];
            });
        });
    }
    return locations;
}
export function stripHeif(bytes) {
    const output = new Uint8Array(bytes);
    const reader = new Reader(bytes);
    reader.boxesLeft = MAX_BOXES;
    reader.locationsLeft = Math.min(MAX_LOCATIONS, bytes.length);
    const metadata = [];
    const spans = [];
    let remaining = bytes.length;
    let hasGps = false;
    const cleanItem = (item, ranges) => {
        let length = 0;
        for (const [start, end] of ranges) {
            length += end - start;
            if (length > remaining)
                throw damaged('too much item data');
            if (start < end)
                spans.push([start, end]);
        }
        remaining -= length;
        const body = new Uint8Array(length);
        let at = 0;
        for (const [start, end] of ranges) {
            body.set(bytes.subarray(start, end), at);
            at += end - start;
        }
        const size = body.length;
        if (item.type === 'Exif') {
            // 4 bytes say how many more bytes to skip, usually 0 or the 6 of "Exif\0\0".
            const tiff = size >= 4 ? 4 + new Reader(body).uint(0, 4) : 0;
            const exif = readExif(body.subarray(tiff));
            if (exif.minimal && !exif.orientation && tiff === 4)
                return;
            hasGps ||= exif.hasGps;
            metadata.push({ kind: 'exif', bytes: size });
            body.fill(0);
            if (size >= 4 + minimalExif().length)
                body.set(minimalExif(), 4);
        }
        else {
            const isXmp = item.contentType === 'application/rdf+xml';
            const content = text(body, 0, size);
            if (/^ *$/.test(content))
                return;
            if (isXmp)
                hasGps ||= xmpHasGps(content);
            metadata.push({ kind: isXmp ? 'xmp' : 'other', bytes: size });
            body.fill(0x20);
        }
        at = 0;
        for (const [start, end] of ranges) {
            output.set(body.subarray(at, at + end - start), start);
            at += end - start;
        }
    };
    const cleanMeta = (meta) => {
        const children = [...boxes(reader, meta.body + 4, meta.end)];
        const find = (type) => children.find((box) => box.type === type);
        const [iinf, iloc, iprp] = [find('iinf'), find('iloc'), find('iprp')];
        if (iinf && iloc) {
            const locations = readLocations(reader, iloc, find('idat'));
            for (const [id, item] of readItems(reader, iinf)) {
                if (item.type !== 'Exif' && item.type !== 'mime')
                    continue;
                const locate = locations.get(id);
                if (locate)
                    cleanItem(item, locate());
            }
        }
        // "udes" holds a name, a description and tags as text.
        for (const ipco of iprp ? boxes(reader, iprp.body, iprp.end) : []) {
            if (ipco.type !== 'ipco')
                continue;
            for (const { type, body, start, end } of boxes(reader, ipco.body, ipco.end)) {
                if (type !== 'udes' || bytes.subarray(body, end).every((byte) => byte === 0))
                    continue;
                metadata.push({ kind: 'text', bytes: end - start });
                output.fill(0, body, end);
            }
        }
    };
    for (const box of boxes(reader, 0, bytes.length)) {
        if (box.type === 'meta')
            cleanMeta(box);
        if (NEEDED.has(box.type))
            continue;
        const isC2pa = box.type === 'uuid' && reader.uint(box.body, 4) === 0xd8fec3d6;
        metadata.push({ kind: isC2pa ? 'c2pa' : 'other', bytes: box.end - box.start });
        // A "free" box is empty space that readers skip.
        output.set([0x66, 0x72, 0x65, 0x65], box.start + 4);
        output.fill(0, box.body, box.end);
    }
    spans.sort(([a], [b]) => a - b);
    for (let i = 1; i < spans.length; i++) {
        if (spans[i][0] < spans[i - 1][1])
            throw damaged('item pieces overlap');
    }
    return { output, metadata, hasGps };
}
