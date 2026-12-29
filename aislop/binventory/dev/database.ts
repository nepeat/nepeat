import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const OLDEST = 17;
const SERVER = ['postgres', '-c', 'max_connections=400', '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'];

export const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer().once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });

/** What a program printed, or nothing if it is missing or failed. */
function output(program: string, ...args: string[]): string {
  try {
    return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

const hasDocker = () => output('docker', 'version', '--format', '{{.Server.Version}}') !== '';

/** The directory with the programs of the newest PostgreSQL here. Debian does not put them into the PATH. */
function installed(): string {
  const [newest] = [...(process.env['PATH'] ?? '').split(':'), ...globSync('/usr/lib/postgresql/*/bin')]
    .filter((directory) => existsSync(join(directory, 'initdb')))
    .map((directory) => ({ directory, version: Number(/\d+/.exec(output(join(directory, 'initdb'), '--version'))?.[0]) }))
    .filter(({ version }) => version >= OLDEST)
    .sort((a, b) => b.version - a.version);
  if (!newest) throw new Error(`This needs Docker, or an installed PostgreSQL ${OLDEST} or newer with initdb in the PATH or in /usr/lib/postgresql.`);
  return newest.directory;
}

const addressOf = (port: string) => `postgresql://postgres:test@127.0.0.1:${port}/postgres`;

const portInDocker = (name: string) => /127\.0\.0\.1:(\d+)/.exec(output('docker', 'port', name, '5432'))?.[1];

function inDocker(name: string): string | undefined {
  const port = portInDocker(name);
  // Its first start is only for itself, and does not listen on the network.
  return port && output('docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1') ? addressOf(port) : undefined;
}

const directoriesOf = (name: string) => globSync(join(tmpdir(), `${name}-??????`));

/** The first and the fourth line of what a running server writes down about itself. */
function noteOf(directory: string): { pid: number; port: string } | undefined {
  try {
    const [pid, , , port] = readFileSync(join(directory, 'postmaster.pid'), 'utf8').split('\n');
    return pid && port ? { pid: Number(pid), port } : undefined;
  } catch {
    return undefined;
  }
}

function onThisComputer(name: string, programs: string): string | undefined {
  const ports = directoriesOf(name).flatMap((directory) => noteOf(directory)?.port ?? []);
  const port = ports.find((port) => output(join(programs, 'pg_isready'), '-h', '127.0.0.1', '-p', port));
  return port && addressOf(port);
}

/**
 * The address of an empty PostgreSQL that keeps nothing, in Docker or else from the programs installed here. One that
 * runs under this name already is used again. It ends by itself after so many seconds, or never with 0.
 */
export async function startDatabase(name: string, seconds = 0): Promise<string> {
  const docker = hasDocker();
  const programs = docker ? '' : installed();
  const running = () => (docker ? inDocker(name) : onThisComputer(name, programs));
  const found = running();
  if (found) return found;

  let problem = () => output('docker', 'logs', '--tail', '20', name);
  if (docker) {
    if (!portInDocker(name)) output('docker', 'rm', '--force', name);
    try {
      if (!portInDocker(name))
        execFileSync('docker', ['run', '--detach', '--rm', '--name', name, '--entrypoint', 'timeout', '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql',
          '--env', 'POSTGRES_PASSWORD=test', 'postgres:18.7', String(seconds), 'docker-entrypoint.sh', ...SERVER], { stdio: 'pipe' });
    } catch (error) {
      // Another one may have started the same at the same time.
      if (!portInDocker(name)) throw error;
    }
  } else {
    const directory = mkdtempSync(join(tmpdir(), `${name}-`));
    try {
      execFileSync(join(programs, 'initdb'), ['--pgdata', directory, '--username', 'postgres', '--auth', 'trust', '--encoding', 'UTF8', '--locale', 'C', '--no-sync'],
        { stdio: ['ignore', 'ignore', 'inherit'] });
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    const log = join(directory, 'log');
    problem = () => (existsSync(log) ? readFileSync(log, 'utf8').slice(-1500) : '');
    const file = openSync(log, 'w');
    const [program, ...settings] = SERVER;
    // The shell stays to delete the data after the server has ended, however that happens.
    spawn('sh', ['-c', 'directory="$1"; shift; "$@"; rm -rf "$directory"', 'sh', directory, 'timeout', '--signal=INT', String(seconds), join(programs, program!), '-D', directory,
      '-c', 'listen_addresses=127.0.0.1', '-c', `port=${await freePort()}`, '-c', 'unix_socket_directories=', ...settings],
    { detached: true, stdio: ['ignore', file, file] }).unref();
  }
  for (let tries = 0; tries < 300; tries++) {
    const address = running();
    if (address) return address;
    await wait(100);
  }
  throw new Error(`PostgreSQL did not start.\n${problem()}`);
}

/** Ends a database and deletes its data. */
export function stopDatabase(name: string): void {
  if (hasDocker()) output('docker', 'rm', '--force', name);
  for (const directory of directoriesOf(name)) {
    const pid = noteOf(directory)?.pid;
    try {
      if (pid) process.kill(pid, 'SIGQUIT');
    } catch {}
  }
}
