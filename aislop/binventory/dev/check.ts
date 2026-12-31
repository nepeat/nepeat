import { spawn } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDatabase } from './database.js';
import { changedSince, parting } from '@aislop/frontend/shots/git';
import { browserTests, isBrowser } from './selection.js';

const HELP = `A quick check of what changed. The workflow runs everything on master.

  pnpm exec tsx dev/check.ts [name of a test file...] [--postgres]

Runs the type checks, ESLint on the changed files, the tests without a browser that use a changed
file, the changed tests, and each named test: "lots" is test/lots.test.ts and "orders-browser" is
test/orders-browser.test.ts. If no browser test is named, it chooses them for known pages.
--postgres uses PostgreSQL instead of SQLite, in a container or, without Docker, the one
installed on this computer. It runs for two hours, for the next checks. Prints what failed.`;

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

async function main(args: string[]): Promise<number> {
  if (args.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const lintOnly = args[0] === '--lint-only';
  const names = lintOnly ? [] : args.filter((arg) => !arg.startsWith('--'));
  const named = names.map((name) => {
    const found = globSync(`test/**/${name.replace(/^test\//, '').replace(/\.test\.tsx?$/, '')}.test.{ts,tsx}`);
    if (!found.length) throw new Error(`No test is called ${name}`);
    return found[0]!;
  });
  const changed = lintOnly ? args.slice(1) : changedSince(parting());
  const code = changed.filter((file) => /\.(ts|tsx|js|mjs)$/.test(file));
  const mapped = lintOnly || named.some(isBrowser) ? [] : browserTests(changed);
  const files = [...new Set([...named, ...changed.filter((file) => /\.test\.tsx?$/.test(file)), ...(mapped ?? [])])];
  const used = code.filter((file) => file.startsWith('src/') || (file.startsWith('test/') && !isBrowser(file)) || file.startsWith('dev/'));
  const moved = changed.some((file) => file.startsWith('migrations/'));
  const env: Record<string, string> = args.includes('--postgres') ? { TEST_DATABASE_URL: await startDatabase('binventory-check-database', 7200) } : {};
  const browser = files.filter(isBrowser);
  const plain = [...used, ...files.filter((file) => !isBrowser(file)), ...(moved ? ['test/database.test.ts'] : [])];

  const results = await Promise.all([
    ...[[], ['-p', 'src/client'], ['-p', 'src/splash']].map((more) => run(bin('tsc'), ['--noEmit', ...more])),
    ...(code.length ? [run(bin('eslint'), ['--max-warnings', '0', ...code])] : []),
    ...(!lintOnly && plain.length ? [test('without a browser', ['related', '--run', '--passWithNoTests', '--project', 'server', ...plain], env)] : []),
    ...(!lintOnly && browser.length ? [test('in a browser', ['run', '--project', 'browser*', ...browser], env)] : []),
  ]);
  for (const { ok, text } of results) if (!ok || / passed, /.test(text)) console.log(text.split('\n').slice(0, 60).join('\n').slice(0, 6000));
  if (!mapped) console.log('Some changes have no browser mapping. Name the tests that open those pages.');
  if (!lintOnly) console.log(`Only related server tests and ${browser.length} browser files here; the full suite runs on master.`);
  const ok = results.every((result) => result.ok);
  console.log(ok ? 'All good' : 'Something failed');
  return ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2)).catch((error: Error) => {
  console.log(error.message);
  return 1;
});
