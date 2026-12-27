import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { generateKeyPair } from 'jose';
import { encode } from 'uqr';
import { openPrinter, pairingPrinters } from './link.js';

const env = process.env;
assert.notEqual(process.getuid(), 0);
assert.equal(env.BINV_APP_URL, 'https://inventory.example.org');
assert.equal(await readFile(env.BINV_KEY_FILE, 'utf8'), 'test-only');
assert.equal(await readFile(env.BINV_ZEBRA_PROFILES_FILE, 'utf8'), '{}');
assert.equal(env.BINV_STATE_DIR, '/var/lib/binventory-printer');
assert.equal(env.BINV_ZEBRA_STATE_DIR, '/var/lib/binventory-printer');
assert.ok((await generateKeyPair('Ed25519')).publicKey);
assert.ok(encode('PAIR-TEST').size);
assert.ok(networkInterfaces().lo);

const local = { kind: 'zebra', connection: 'network', address: '127.0.0.1', port: 9100 };
await assert.rejects(openPrinter({ ...local, address: '192.168.50.12' }));
const echo = createServer((socket) => socket.pipe(socket));
await new Promise((resolve) => echo.listen(9100, '127.0.0.1', resolve));
const network = await openPrinter(local);
assert.equal((await network.read(50)).length, 0);
await network.write(Buffer.from('hello'));
assert.equal(Buffer.from(await network.read(5000)).toString(), 'hello');
await network.close();
await assert.rejects(network.read(50));

const [candidate] = pairingPrinters();
assert.equal(candidate.id, 5);
const usb = await openPrinter(candidate);
assert.equal((await usb.read(50)).length, 0);
await usb.write(Buffer.from('ping'));
assert.equal(Buffer.from(await usb.read(30000)).toString(), 'pong');
await usb.close();
await writeFile(`${env.BINV_ZEBRA_STATE_DIR}/ok`, '');
