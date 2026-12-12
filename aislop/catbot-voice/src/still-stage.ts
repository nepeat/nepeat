// The local helper gets a write-only, one-shot HTTP endpoint on a private Unix
// socket. Only pixels cross the boundary. Neither side needs a shared file path.
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const maxBytes = 4 * 1024 * 1024;
const run = promisify(execFile);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function normalizeStill(bytes: Buffer, mime: string) {
  if (mime === 'image/png') {
    if (!bytes.subarray(0, 8).equals(pngSignature)) throw new Error('expected PNG');
    // libvips can silently decode just the first frame of an APNG.
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const chunk = bytes.toString('ascii', offset + 4, offset + 8);
      offset += 12 + bytes.readUInt32BE(offset);
      if (offset > bytes.length || chunk === 'acTL') throw new Error('invalid still PNG');
      if (chunk === 'IEND') break;
    }
    if (offset !== bytes.length || !bytes.subarray(-8, -4).equals(Buffer.from('IEND'))) throw new Error('incomplete PNG');
  } else if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
    throw new Error('expected JPEG');
  }
  const image = sharp(bytes, { limitInputPixels: 8_000_000, failOn: 'warning' });
  const meta = await image.metadata();
  if ('image/' + meta.format !== mime || (meta.pages ?? 1) !== 1 || Math.max(meta.width, meta.height) > 4096) {
    throw new Error('unsupported still image');
  }
  // Re-encode decoded pixels. Strip metadata, embedded thumbnails and trailers.
  return image.autoOrient().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' }).jpeg({ quality: 85 }).toBuffer();
}

export async function openStillStage(signal: AbortSignal, workspace?: string) {
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'catbot-still-')); // mode 0700
  const socket = join(dir, 'in.sock');
  let claimed = false;
  let closed = false;
  let image: Buffer | undefined;
  let pipeDir: string | undefined;
  let pipe: string | undefined;
  let pipeDone: Promise<void> | undefined;
  const stopReader = new AbortController();
  const server = createServer({ maxHeaderSize: 2048, requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    const mime = req.headers['content-type'];
    const size = Number(req.headers['content-length']);
    if (closed || claimed || req.method !== 'PUT' || req.url !== '/still' ||
        (mime !== 'image/png' && mime !== 'image/jpeg') || !Number.isSafeInteger(size) || size < 1 || size > maxBytes) {
      res.writeHead(400).end();
      return;
    }
    claimed = true;
    try {
      const bytes = Buffer.allocUnsafe(size);
      let received = 0;
      for await (const chunk of req) {
        if (received + chunk.length > size) throw new Error('oversize upload');
        received += chunk.copy(bytes, received);
      }
      if (received !== size) throw new Error('incomplete upload');
      const validated = await normalizeStill(bytes, mime);
      if (closed || signal.aborted) throw new Error('expired upload');
      image = validated;
      res.writeHead(204).end();
    } catch {
      res.writeHead(422).end();
    }
  });
  server.maxConnections = 1;
  server.maxRequestsPerSocket = 1;
  let cleanup: Promise<void> | undefined;
  function close() {
    if (cleanup) return cleanup;
    closed = true;
    image = undefined;
    signal.removeEventListener('abort', onAbort);
    server.close();
    server.closeAllConnections();
    stopReader.abort();
    cleanup = (async () => {
      await pipeDone;
      if (pipe) await unlink(pipe).catch(() => {});
      if (pipeDir) await rmdir(pipeDir).catch(() => { console.warn('could not remove helper pipe directory'); });
      await rmdir(dir).catch(() => { console.warn('could not remove empty helper socket directory'); });
    })();
    return cleanup;
  }
  function onAbort() { void close(); }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, () => resolve());
    });
    if (workspace) {
      // Sandboxed Sol can write a workspace FIFO without making a socket connection.
      // head reads one writer through EOF and caps even a malformed upload in memory.
      pipeDir = await mkdtemp(join(workspace, '.catbot-still-'));
      pipe = join(pipeDir, 'image.pipe');
      await run('mkfifo', ['-m', '600', '--', pipe]);
      pipeDone = run('head', ['-c', String(maxBytes + 1), '--', pipe], {
        signal: stopReader.signal, encoding: 'buffer', maxBuffer: maxBytes + 1,
      }).then(async ({ stdout }) => {
        if (closed || claimed || signal.aborted) return;
        claimed = true;
        if (!stdout.length || stdout.length > maxBytes) return;
        const mime = stdout.subarray(0, 8).equals(pngSignature) ? 'image/png' : 'image/jpeg';
        const validated = await normalizeStill(stdout, mime);
        if (!closed && !signal.aborted) image = validated;
      }).catch(() => {});
    }
    signal.throwIfAborted();
    signal.addEventListener('abort', onAbort, { once: true });
    return {
      metadata: { socket, pipe, method: 'PUT', endpoint: '/still', maxBytes },
      async take() {
        if (pipeDone && !image && !closed) await Promise.race([pipeDone, delay(2000, undefined, { ref: false })]);
        const result = image;
        image = undefined;
        return result;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
