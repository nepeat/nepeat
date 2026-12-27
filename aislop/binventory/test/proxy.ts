import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export async function startProxy(target: URL) {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    for (const [socket, peer] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        sockets.delete(socket);
        peer.destroy();
      });
      socket.pipe(peer);
    }
  });
  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  await listen(0);
  const { port } = server.address() as AddressInfo;
  const down = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });
  /** Loses the open connections without a word, as when the machine at the other end goes away. New ones still work. */
  const silence = () => {
    for (const socket of sockets) socket.unpipe().pause();
  };
  return { url: Object.assign(new URL(target), { host: `127.0.0.1:${port}` }).href, up: () => listen(port), down, silence };
}
