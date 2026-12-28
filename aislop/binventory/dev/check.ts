import { spawn } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedSince, parting } from './master.js';

const HELP = `A quick check of what changed. The workflow runs everything, so this only has to find what is likely.

  pnpm exec tsx dev/check.ts [name of a test file...] [--postgres]

Runs the type checks, ESLint on the changed files, the tests without a browser that use a changed
file, the changed tests, and each named one: "lots" is test/lots.test.ts and "orders-browser" is
test/orders-browser.test.ts. A change to the pages needs the names of the browser tests that open
them. --postgres uses a PostgreSQL container of its own instead of SQLite. Prints what failed.`;

const bin = (name: string) => `node_modules/.bin/${name}`;

interface Result {
  ok: boolean;
  text: string;
}
const run = (program: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<Result>((done) => {
    const child = spawn(program, args, { env: { ...process.env, NODE_NO_WARNINGS: '1', NO_COLOR: '1', ...env } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (text += part.toString()));
    child.once('close', (code) => done({ ok: code === 0, text: text.trim() }));
  });

interface Report {
  numPassedTests: number;
  numFailedTests: number;
  testResults: { name: string; status: string; message: string; assertionResults: { status: string; fullName: string; failureMessages: string[] }[] }[];
}

async function test(what: string, args: string[], env: Record<string, string>): Promise<Result> {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-check-'));
  const file = join(directory, 'report.json');
  try {
    const { ok, text } = await run(bin('vitest'), [...args, '--reporter=json', `--outputFile=${file}`], env);
    let report: Report;
    try {
      report = JSON.parse(readFileSync(file, 'utf8')) as Report;
    } catch {
      return { ok, text: `${what}: ${text.slice(-1500)}` };
    }
    const lines = report.testResults.flatMap(({ name, status, message, assertionResults }) => {
      const failed = assertionResults.filter((one) => one.status === 'failed');
      const path = name.replace(`${process.cwd()}/`, '');
      if (status === 'failed' && !failed.length) return [`${path}\n    ${message.slice(0, 700)}`];
      return failed.map(({ fullName, failureMessages }) => {
        const stack = (failureMessages[0] ?? '').split('\n');
        const at = stack.find((line) => line.includes(path))?.replace(/.*?(test\/[^)]*).*/, '$1') ?? '';
        return `${path} > ${fullName}\n    ${stack.filter((line) => !/^\s+at |^\s*$/.test(line)).slice(0, 9).join('\n    ').slice(0, 900)}\n    ${at}`;
      });
    });
    const more = lines.length > 6 ? `\nand ${lines.length - 6} more` : '';
    return { ok, text: [`${what}: ${report.numPassedTests} passed, ${report.numFailedTests} failed`, ...lines.slice(0, 6)].join('\n') + more };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** A server for the tests, which the next check uses again. It ends by itself after two hours. */
async function postgres(): Promise<string> {
  const name = 'binventory-check-database';
  const address = async () => /127\.0\.0\.1:\d+/.exec((await run('docker', ['port', name, '5432'])).text)?.[0];
  if (!(await address())) {
    await run('docker', ['rm', '--force', name]);
    await run('docker', ['run', '--detach', '--rm', '--name', name, '--entrypoint', 'timeout', '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql', '--env', 'POSTGRES_PASSWORD=test',
      'postgres:18.7', '7200', 'docker-entrypoint.sh', 'postgres', '-c', 'max_connections=400', '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off']);
    await run('sh', ['-c', `for _ in $(seq 60); do docker exec ${name} pg_isready -h 127.0.0.1 && exit; sleep 0.5; done`]);
  }
  return `postgresql://postgres:test@${await address()}/postgres`;
}

async function main(args: string[]): Promise<number> {
  if (args.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const names = args.filter((arg) => !arg.startsWith('--'));
  const named = names.map((name) => {
    const found = globSync(`test/**/${name.replace(/^test\//, '').replace(/\.test\.tsx?$/, '')}.test.{ts,tsx}`);
    if (!found.length) throw new Error(`No test is called ${name}`);
    return found[0]!;
  });
  const changed = changedSince(parting());
  const code = changed.filter((file) => /\.(ts|tsx|js|mjs)$/.test(file));
  const files = [...new Set([...named, ...changed.filter((file) => /\.test\.tsx?$/.test(file))])];
  const isBrowser = (file: string) => file.endsWith('-browser.test.ts');
  const used = code.filter((file) => file.startsWith('src/') || (file.startsWith('test/') && !isBrowser(file)) || file.startsWith('dev/'));
  const moved = changed.some((file) => file.startsWith('migrations/'));
  const env: Record<string, string> = args.includes('--postgres') ? { TEST_DATABASE_URL: await postgres() } : {};
  const browser = files.filter(isBrowser);
  const plain = [...used, ...files.filter((file) => !isBrowser(file)), ...(moved ? ['test/database.test.ts'] : [])];

  const results = await Promise.all([
    ...[[], ['-p', 'src/client'], ['-p', 'src/splash']].map((more) => run(bin('tsc'), ['--noEmit', ...more])),
    ...(code.length ? [run(bin('eslint'), ['--max-warnings', '0', ...code])] : []),
    ...(plain.length ? [test('without a browser', ['related', '--run', '--passWithNoTests', '--project', 'server', ...plain], env)] : []),
    ...(browser.length ? [test('in a browser', ['run', '--project', 'browser*', ...browser], env)] : []),
  ]);
  for (const { ok, text } of results) if (!ok || / passed, /.test(text)) console.log(text.split('\n').slice(0, 60).join('\n').slice(0, 6000));
  if (!browser.length && code.some((file) => file.startsWith('src/client/'))) console.log('The pages changed, but no browser test ran. Name the ones that open them.');
  const ok = results.every((result) => result.ok);
  console.log(ok ? 'All good' : 'Something failed');
  return ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2)).catch((error: Error) => {
  console.log(error.message);
  return 1;
});
