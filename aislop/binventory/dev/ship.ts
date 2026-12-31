// From a pushed branch to a checked live version, in one command. Needs only Node, git, gh and kubectl.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HELP = `Merge a binventory or papers pull request and roll it out on sea1.

  node dev/ship.ts <pull request>            wait for its checks, merge it, roll it out, check it
  node dev/ship.ts <pull request> --merge    only wait for the checks and merge
  node dev/ship.ts release                   roll out what is on master
  node dev/ship.ts status                    what is live, what waits, and whether the cluster is well
  node dev/ship.ts preflight                 make and verify a restore point without rolling out
  node dev/ship.ts rollback <sha-tag>        go back to an image that ran before

  --papers        select papers instead of binventory for release, status, preflight or rollback
  --detach        run in the background, and read it with: node dev/ship.ts follow <pull request|release>
  --no-pictures   a fork's interface looks the same, so it needs no manual picture
  --dry-run       show the plan without merging, creating a backup or deploying

It never skips a check. It merges only the commit whose checks passed, rolls out one image at a
time (threads on one computer queue, others are seen by their open pull request), and pins the
newest tested image of master, so it can carry the changes of others that wait. A change that is
not in the image, such as a test, is merged and not rolled out. A new migration
goes live alone, before the code that uses it, after a verified off-site base and WAL restore point.
An unhealthy image is taken back unless it changed the database or that crosses dev/rollback-floor.

Exit codes: 0 done, 1 stopped before rollout, 2 live, but look at the output,
3 not healthy and taken back, 4 not healthy, and a person has to decide.

KUBECONFIG says how to reach sea1. Without it, bin/vkube of a megarepo checkout beside this
repository makes a temporary one.`;

export const APP = 'aislop/binventory';
const INPUTS = [APP, 'aislop/frontend', 'aislop/package.json', 'aislop/pnpm-workspace.yaml', 'aislop/pnpm-lock.yaml'];
const belongs = (name: string) => INPUTS.some((path) => name === path || name.startsWith(`${path}/`));
export const PIN = 'argocd/sea1/binventory/kustomization.yaml';
const REPO = 'nepeat/nepeat';
const URL = `https://github.com/${REPO}.git`;
const PAPERS = 'aislop/papers';
const PAPER_PIN = 'argocd/sea1/papers/kustomization.yaml';
const PAPER_MIGRATIONS = `${PAPERS}/crates/papers/migrations`;
const paperImage = (name: string) => /^aislop\/papers\/(Dockerfile|Cargo\.|crates\/|dev\/fetch\.sh|web\/(src\/|dev\/|package\.json|tsconfig\.json|vite\.))/.test(name)
  || (belongs(name) && !name.startsWith(`${APP}/`));
const WORKFLOW = '.github/workflows/binventory.yml';
const TESTED = 'All tests passed';
const PARSED = 'YAML and JSON parse';
const PICTURE_JOB = /^Choose pictures \/ |^(pictures \/ )?(Binventory|Papers|stripes|\$\{\{ inputs\.app \}\}) pictures \((check|draw|publish)\)$/;
/** What the Dockerfile puts into the image. A change to anything else needs no rollout. */
const IN_IMAGE = new RegExp(`^${APP}/(src/|migrations/|Dockerfile|package\\.json|tsconfig\\.json|vite\\.)`);
const inImage = (name: string) => IN_IMAGE.test(name) || (belongs(name) && !name.startsWith(`${APP}/`));
/** Also what one failed run of a job makes of the whole app until its next run has ended. */
const PASSING = /^ArgoCD says Synced (Degraded|Progressing)$/;
/** Longer than the five minutes between two runs of the mirror. */
const PASSING_MS = 7 * 60_000;
const MIGRATION = new RegExp(`^${APP}/migrations/[^/]+/[^/]+`);

export interface Tools {
  /** Runs a program and gives what it printed. Fails if the program does. */
  run: (program: string, args: string[], input?: string) => Promise<string>;
  /** The HTTP status of an address, or 0 without an answer. */
  visit: (url: string) => Promise<number>;
  /** The digest of an image that is in the registry. */
  digest: (tag: string, app?: string) => Promise<string | null>;
  sleep: (seconds: number) => Promise<void>;
  now: () => number;
  say: (line: string) => void;
  /** Waits until no other ship on this computer rolls out, and gives what ends its own turn. */
  queue: (shared?: boolean) => Promise<() => void>;
  /** Makes one commit that writes a file on top of another commit, and pushes it as a branch. */
  commit: (base: string, path: string, text: string, message: string, branch: string) => Promise<string>;
}

export interface Options {
  papers?: boolean;
  dryRun?: boolean;
  noPictures?: boolean;
}

/** Ends the command with a sentence and an exit code instead of a stack. */
export class Stop extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

interface File {
  filename: string;
  status: string;
}
interface Pull {
  isCrossRepository: boolean;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  baseRefName: string;
  title: string;
  body: string;
  mergeCommit: { oid: string } | null;
}
interface Check {
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}
interface Run {
  databaseId: number;
  headSha: string;
  status: string;
  conclusion: string;
  attempt: number;
}
interface KubernetesPod {
  metadata: { deletionTimestamp?: string; labels?: { app?: string } };
  spec: { containers: [{ image: string }] };
  status: { containerStatuses?: [{ ready: boolean; restartCount: number; state?: { waiting?: { reason: string } } }] };
}
interface Pod {
  service: string;
  image: string;
  ready: boolean;
  restarts: number;
  waiting: string;
  leaving: boolean;
}

/** Why a pull request must not be merged as it is, from the files that it changes. */
export function objection(files: File[], body: string, noPictures = false): string | null {
  const names = files.map(({ filename }) => filename);
  const migrations = files.filter(({ filename }) => MIGRATION.test(filename));
  const changed = migrations.find(({ status }) => status !== 'added');
  if (changed) return `${changed.filename} is released already. Never change a migration, add one.`;
  if (migrations.length && names.some((name) => name.startsWith(`${APP}/src/`) || name.startsWith('aislop/frontend/src/')))
    return 'It adds a migration and changes src/. Release the migration alone first, so that there is a version to go back to.';
  if (names.includes(PIN) && names.some(belongs))
    return `It changes the app and ${PIN}. Leave the pin out, ship makes it.`;
  const sql = files.filter(({ filename }) => filename.startsWith(`${PAPER_MIGRATIONS}/`));
  if (sql.some(({ status }) => status !== 'added')) return 'Do not change a published papers migration.';
  if (sql.length && names.some((name) => !name.startsWith(`${PAPER_MIGRATIONS}/`) && paperImage(name)))
    return 'Release a papers migration alone before the code that uses it.';
  if (names.includes(PAPER_PIN) && names.some(paperImage)) return 'Leave the papers pin out, ship makes it.';
  const looks = names.some((name) => /\/(src\/(client|splash)|frontend\/src)\/.*\.(tsx|css|html)$/.test(name));
  if (looks && !noPictures && !/!\[[^\]]*\]\(|<img /.test(body))
    return 'It changes the interface, but its description shows no picture. Add before and after, or say --no-pictures if nothing looks different.';
  return null;
}

/** The kustomization with another image. */
export function pinned(text: string, tag: string, digest: string): string {
  const next = text.replace(/^(\s*newTag: ).*$/m, `$1${tag}@${digest}`);
  if (next === text) throw new Stop(`${PIN} has no other newTag to replace`);
  return next;
}

export const tagIn = (text: string) => /newTag: (sha-[0-9a-f]+)/.exec(text)?.[1] ?? '';

function walRange(first: string, last: string): string[] {
  const index = (name: string) => {
    if (!/^[0-9A-F]{16}000000[0-9A-F]{2}$/.test(name)) throw new Stop('Invalid 16 MiB WAL segment');
    return parseInt(name.slice(8, 16) + name.slice(-2), 16);
  };
  const start = index(first);
  const count = index(last) - start + 1;
  const timeline = first.slice(0, 8);
  if (!last.startsWith(timeline) || count < 1 || count > 64) throw new Stop('Unexpected WAL range');
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, '0');
  return Array.from({ length: count }, (_, i) => timeline + hex(Math.floor((start + i) / 256)) + hex((start + i) % 256));
}

export function additive(sql: string): boolean {
  const statements = sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean);
  const created = new Set<string>();
  return statements.length > 0 && statements.every(statement => {
    if (/['"$`\\]|\/\*|\b(drop|rename|update|delete|truncate|insert|replace|execute|select|generated|as|default|inherits|partition|like|cascade|call|do|copy|merge)\b/i.test(statement.replace(/\bon delete (cascade|set null|restrict)\b/gi, ''))) return false;
    const table = /^create table (\w+)\s*\([^;]+\)$/is.exec(statement);
    if (table) {
      created.add(table[1]!.toLowerCase());
      return true;
    }
    const index = /^create (unique )?index \w+ on (\w+)\s*\([\w,\s]+\)( where \w+ is (not )?null)?$/i.exec(statement);
    if (index) return !index[1] || created.has(index[2]!.toLowerCase());
    return /^alter table \w+ add column \w+ (text|bigint|int|integer|boolean|jsonb|timestamptz|real|double precision)( references \w+(\(\w+\))?)?$/i.test(statement);
  });
}

export function createShip(tools: Tools, options: Options = {}) {
  const { run, sleep, say, now } = tools;
  const papers = !!options.papers;
  const name = papers ? 'papers' : 'binventory';
  const namespace = `nepeat-${name}`;
  const services = papers ? ['papers-api', 'papers-records', 'papers-reader', 'papers-tagger'] : ['binventory'];
  const site = papers ? 'https://papers.owo.me' : 'https://inventory.owo.me';
  const pin = papers ? PAPER_PIN : PIN;
  const inputs = papers ? [PAPERS, ...INPUTS.slice(1)] : INPUTS;
  const migrations = papers ? PAPER_MIGRATIONS : `${APP}/migrations/postgres`;
  const builtBy = papers ? paperImage : inImage;
  const tagFor = (sha: string) => `sha-${papers ? sha : sha.slice(0, 7)}`;
  const complete = (all: Pod[]) => all.length === services.length && services.every(service => all.some(pod => pod.service === service && !pod.leaving));
  const json = async <T>(program: string, args: string[]) => JSON.parse((await run(program, args)) || 'null') as T;
  const git = async (...args: string[]) => (await run('git', args)).trim();
  const k = (...args: string[]) => run('kubectl', args);
  const app = (...args: string[]) => k('-n', namespace, ...args);
  const short = (sha: string) => sha.slice(0, 7);

  async function until<T>(minutes: number, what: string, look: () => Promise<T | null>, every = 4): Promise<T> {
    const end = now() + minutes * 60_000;
    for (;;) {
      const found = await look();
      if (found !== null) return found;
      if (now() > end) throw new Stop(`Waited ${minutes} minutes for ${what}`);
      await sleep(every);
    }
  }

  async function master(): Promise<string> {
    const sha = (await git('ls-remote', URL, 'refs/heads/master')).split(/\s/)[0]!;
    await git('fetch', '--quiet', '--no-write-fetch-head', URL, sha);
    return sha;
  }
  const holds = (sha: string, older: string) => git('merge-base', '--is-ancestor', older, sha).then(() => true, () => false);
  const migrationsAt = async (sha: string) =>
    (await git('ls-tree', '--name-only', sha, `${migrations}/`)).split('\n').filter(Boolean).map((path) => path.split('/').at(-1)!);

  async function failure(check: Check): Promise<string> {
    const job = /job\/(\d+)/.exec(check.html_url)?.[1];
    if (!job) return '';
    const log = await run('gh', ['run', 'view', '--job', job, '-R', REPO, '--log-failed']).catch(() => '');
    const lines = log.split('\n').map((line) => line.split('\t').at(-1)!.replace(/^\S+Z /, '').replace(/\u001b\[[\d;]*m/g, '').trimEnd());
    return [...new Set(lines.filter((line) => /FAIL|Error:|error TS|✖|^\s+\d+:\d+\s+error|expected|❯ .*:\d+:\d+/.test(line)))].slice(0, 14).join('\n').slice(0, 2000);
  }

  /** Waits until every check of a commit has passed. */
  async function checked(sha: string, needed: string[], minutes = 15) {
    await until(minutes, `the checks of ${short(sha)}`, async () => {
      const { check_runs } = await json<{ check_runs: Check[] }>('gh', ['api', `repos/${REPO}/commits/${sha}/check-runs?per_page=100`]);
      const checks = check_runs.filter(({ name }) => !PICTURE_JOB.test(name));
      const bad = checks.filter(({ status, conclusion }) => status === 'completed' && !['success', 'skipped', 'neutral'].includes(conclusion!));
      const own = bad.filter(({ name }) => name !== TESTED);
      if (own.length || (bad.length && checks.every(({ status }) => status === 'completed'))) {
        const [first] = own.length ? own : bad;
        throw new Stop(`Failed: ${(own.length ? own : bad).map(({ name }) => name).join(', ')}\n${await failure(first!)}`);
      }
      const passed = needed.every((name) => checks.some((check) => check.name === name && check.conclusion === 'success'));
      return passed && checks.every(({ status }) => status === 'completed') ? true : null;
    });
  }

  const affected = new Set<string>();
  async function merge(number: number): Promise<string | null> {
    const view = () => json<Pull>('gh', ['pr', 'view', String(number), '-R', REPO, '--json', 'state,isDraft,isCrossRepository,headRefOid,baseRefName,title,body,mergeCommit']);
    let pull = await view();
    const pages = await json<File[][]>('gh', ['api', '--paginate', `repos/${REPO}/pulls/${number}/files?per_page=100`, '--slurp']);
    const files = pages.flat();
    affected.clear();
    if (files.some(({ filename }) => inImage(filename))) affected.add('binventory');
    if (files.some(({ filename }) => paperImage(filename))) affected.add('papers');
    const built = affected.size > 0;
    if (pull.state === 'MERGED' && pull.baseRefName === 'master') return built ? pull.mergeCommit!.oid : null;
    if (pull.state !== 'OPEN' || pull.isDraft || (pull.baseRefName !== 'master' && !options.dryRun)) throw new Stop(`#${number} is not an open, ready pull request for master`);
    const problem = objection(files, pull.body, options.noPictures || !pull.isCrossRepository);
    if (problem) throw new Stop(problem);
    const sha = pull.headRefOid;
    const tests = files.some(({ filename }) => belongs(filename) || filename === WORKFLOW);
    say(`#${number} at ${short(sha)}, waiting for its checks`);
    const needed = tests ? [TESTED, PARSED] : [PARSED];
    if (files.some(({ filename }) => /^aislop\/papers\/(?!web\/)|^aislop\/papers\/web\/src\/shared\/types\.ts$/.test(filename))) needed.push('Lint and test');
    if (files.some(({ filename }) => paperImage(filename) && !filename.startsWith(`${PAPERS}/crates/`) &&
      (filename.startsWith(`${PAPERS}/web/`) || belongs(filename)))) needed.push('Lint, test and build');
    await checked(sha, needed, 30);
    const schema = files.filter(({ filename }) => filename.startsWith(`${PAPER_MIGRATIONS}/`) || filename.startsWith(`${APP}/migrations/postgres/`));
    if (schema.length) await git('fetch', '--quiet', '--no-write-fetch-head', URL, sha);
    for (const { filename } of schema) {
      if (!additive(await git('show', `${sha}:${filename}`)))
        throw new Stop(`Migration ${filename} is not clearly additive. Ask the Captain before merging.`);
    }
    if (options.dryRun) throw new Stop(`Checks passed. A dry run merges nothing.`, 0);
    await run('gh', ['pr', 'merge', String(number), '-R', REPO, '--rebase', '--match-head-commit', sha]).catch((error: Error) => {
      throw new Stop(`Not merged: ${error.message.trim()}\nIf it conflicts, merge master into the branch and push.`);
    });
    pull = await until(1, 'GitHub to say what was merged', async () => {
      const next = await view();
      return next.mergeCommit ? next : null;
    }, 2);
    say(`merged as ${short(pull.mergeCommit!.oid)}${built ? '' : ', and nothing in it reaches the image, so there is nothing to roll out'}`);
    return built ? pull.mergeCommit!.oid : null;
  }

  async function pods(): Promise<Pod[]> {
    const { items } = await json<{ items: KubernetesPod[] }>('kubectl', ['-n', namespace, 'get', 'pods', '-l', papers ? `app in (${services.join(',')})` : 'app=binventory', '-o', 'json']);
    return items.map((pod) => {
      const status = pod.status.containerStatuses?.[0];
      return {
        service: pod.metadata.labels?.app ?? (papers ? '' : 'binventory'),
        image: pod.spec.containers[0].image,
        ready: status?.ready ?? false,
        restarts: status?.restartCount ?? 0,
        waiting: status?.state?.waiting?.reason ?? '',
        leaving: Boolean(pod.metadata.deletionTimestamp),
      };
    });
  }

  /** What is wrong with the cluster and with the app. Both are empty when all is well. */
  async function look(): Promise<{ cluster: string[]; app: string[] }> {
    const [nodes, ceph, argo, database, running, ...answers] = await Promise.all([
      k('get', 'nodes', '--no-headers'),
      k('-n', 'ceph', 'get', 'cephcluster', '-o', 'jsonpath={.items[*].status.ceph.health}'),
      k('-n', 'argocd', 'get', 'application', namespace, '-o', 'jsonpath={.status.sync.status} {.status.health.status}'),
      app('get', 'cluster.postgresql.cnpg.io', `${name}-db`, '-o', 'jsonpath={.status.readyInstances}/{.spec.instances}'),
      pods(),
      ...(papers ? ['healthz', 'api/v1/catalog', '', 'api/v1/uploads', 'mcp'] : ['healthz', 'readyz']).map((path) => tools.visit(`${site}/${path}`)),
    ]);
    const ready = nodes.trim().split('\n').map((line) => line.trim().split(/\s+/));
    const [have, want] = database.trim().split('/');
    const cluster = [
      ...ready.filter(([, state]) => state !== 'Ready').map(([name, state]) => `node ${name} is ${state}`),
      ...(ready.length < 3 ? [`only ${ready.length} nodes`] : []),
      ...(ceph.trim() === 'HEALTH_OK' ? [] : [`Ceph is ${ceph.trim() || 'unknown'}`]),
      ...(have === want && Number(have) > 0 ? [] : [`database has ${database.trim()} copies ready`]),
    ];
    const own = [
      ...(argo.trim() === 'Synced Healthy' ? [] : [`ArgoCD says ${argo.trim()}`]),
      ...(complete(running) && running.every(pod => pod.ready) ? [] : [`${running.filter(({ ready }) => ready).length} of ${running.length} app pods ready`]),
      ...(answers.every((status, i) => status === (papers && i > 0 ? 401 : 200)) ? [] : [`the site answers ${answers.join(' and ')}`]),
    ];
    return { cluster, app: own };
  }
  const problems = () => look().then(({ cluster, app: own }) => [...cluster, ...own]);

  /**
   * One failed run of a job that repeats every five minutes makes ArgoCD call the whole app Degraded until the next
   * run. ArgoCD does not say which part it means, so ship waits for the next run and never assumes that it is harmless.
   */
  const maybePassing = (found: string[]) => found.length === 1 && PASSING.test(found[0]!);
  async function lasting(): Promise<string[]> {
    let found = await problems();
    if (maybePassing(found)) say(`${found[0]} and all else is well, waiting up to 7 minutes`);
    const end = now() + PASSING_MS;
    while (maybePassing(found) && now() + 5000 < end) {
      await sleep(5);
      const next = await problems();
      if (now() >= end) break;
      found = next;
    }
    return found;
  }

  async function alerts() {
    const active = await json<{ labels: { alertname: string } }[]>('kubectl', ['get', '--request-timeout=10s', '--raw',
      '/api/v1/namespaces/monitoring/services/http:vmalertmanager-alertmanager:9093/proxy/api/v2/alerts']);
    return active.map(alert => alert.labels.alertname).filter(label => label.startsWith('Papers'));
  }

  async function counts(limits?: string[]) {
    if (papers) {
      const upto = (i: number) => limits ? ` WHERE id <= ${limits[i]}` : '';
      const row = await postgres('SET default_transaction_read_only = on', `SELECT
        (SELECT count(*) FROM papers${upto(0)}), (SELECT count(*) FROM corrections${upto(1)}), (SELECT count(*) FROM _sqlx_migrations WHERE success),
        (SELECT md5(coalesce(string_agg(json_build_array(id,paper_id,home,field,value,place,made_at,derived_id)::text, ',' ORDER BY id),'')) FROM corrections${upto(1)}),
        (SELECT md5(coalesce(string_agg(json_build_array(id,home,line_id,decision,value,place,printed)::text, ',' ORDER BY id),'')) FROM line_corrections${upto(2)}),
        (SELECT md5(coalesce(string_agg(json_build_array(login_id,revision,rules,appearance,unlocked,gamification)::text, ',' ORDER BY login_id),'')) FROM redaction_rules),
        (SELECT count(*) FROM home_papers${upto(3)}),
        (SELECT coalesce(max(id),0) FROM papers), (SELECT coalesce(max(id),0) FROM corrections),
        (SELECT coalesce(max(id),0) FROM line_corrections), (SELECT coalesce(max(id),0) FROM home_papers)`);
      if (!/^\d+\|\d+\|\d+(\|[a-f0-9]{32}){3}(\|\d+){5}$/.test(row.trim())) throw new Stop('Cannot verify papers counts');
      const [things, events, migrations, ...rest] = row.trim().split('|');
      return { things: Number(things), events: Number(events), migrations: Number(migrations), fingerprint: rest.slice(0, 4).join('|'), limits: rest.slice(4) };
    }
    const text = await app('exec', `service/${name}-db-rw`, '-c', 'postgres', '--', 'psql', name, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-F', ' ',
      '-c', 'SET default_transaction_read_only = on',
      '-c', 'SET search_path = binventory, public',
      '-c', 'SELECT (SELECT count(*) FROM things), (SELECT count(*) FROM events), (SELECT count(*) FROM migrations)');
    const [things, events, migrations] = text.trim().split(' ').map(Number);
    if (!/^\d+ \d+ \d+$/.test(text.trim())) throw new Stop('Cannot verify binventory counts');
    return { things: things!, events: events!, migrations: migrations!, fingerprint: '', limits: undefined };
  }

  const postgres = (...commands: string[]) => app('exec', `service/${name}-db-rw`, '-c', 'postgres', '--',
    'psql', name, '-XqAt', '-v', 'ON_ERROR_STOP=1', ...commands.flatMap((sql) => ['-c', sql]));
  const archive = (...args: string[]) => app('exec', `deploy/${name}-wal`, '-c', 'archive', '--', ...args);
  const verify = (...args: string[]) => archive('sh', '-c', readFileSync(join(import.meta.dirname, 'ship-archive.sh'), 'utf8'), 'ship', ...args);

  async function archived() {
    const text = await archive('cat', '/spool/.last', '/status/metrics');
    const found = /^([0-9A-F]{16}000000[0-9A-F]{2})\.gz\nwal_archived_timestamp_seconds (\d+)$/.exec(text.trim().replace(`\n${name}_wal_`, '\nwal_'));
    const age = now() - Number(found?.[2]) * 1000;
    if (!found || age < 0 || age > 600_000) throw new Stop('Missing or stale WAL archive');
    return found[1]!;
  }

  async function stream(through?: string) {
    const [ready, primary, last] = await Promise.all([
      app('get', `deploy/${name}-wal`, '-o', 'jsonpath={.metadata.generation} {.status.observedGeneration} {.status.replicas} {.status.updatedReplicas} {.status.readyReplicas}'),
      postgres(`SELECT pg_walfile_name(pg_current_wal_insert_lsn()) WHERE NOT pg_is_in_recovery()
        AND pg_size_bytes(current_setting('wal_segment_size')) = 16777216
        AND EXISTS (SELECT FROM pg_stat_replication WHERE application_name = 'pg_receivewal' AND state = 'streaming')`),
      archived(),
    ]);
    const current = primary.trim();
    if (!/^([1-9]\d*) \1 1 1 1$/.test(ready.trim()) || !/^[0-9A-F]{24}$/.test(current)
      || !last.startsWith(current.slice(0, 8)) || last > current || (through && (!last.startsWith(through.slice(0, 8)) || last < through)))
      throw new Stop('WAL streaming is not healthy');
  }

  async function preflight(baseOnly = false) {
    if (options.dryRun) return say('would verify a new PostgreSQL base and WAL through a named restore point');
    const job = `${name}-ship-${randomUUID().replaceAll('-', '')}`;
    let step = 'a healthy and fresh WAL stream';
    try {
      if (!baseOnly) await stream();
      step = 'creation of the base Job';
      say(`starting ${job} from ${name}-base`);
      const uid = (await app('create', 'job', job, `--from=cronjob/${name}-base`, '-o', 'jsonpath={.metadata.uid}')).trim();
      if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uid)) throw new Stop(step);
      step = 'completion of the base Job';
      await until(15, job, async () => {
        const current = JSON.parse(await app('get', 'job', job, '-o', 'json')) as {
          metadata: { uid: string };
          status?: { succeeded?: number; conditions?: { type: string; status: string }[] };
        };
        const conditions = current.status?.conditions?.filter((c) => c.status === 'True').map((c) => c.type) ?? [];
        if (current.metadata.uid !== uid || conditions.includes('Failed') || conditions.includes('FailureTarget')) throw new Stop(step);
        return conditions.includes('Complete') && current.status?.succeeded === 1 ? true : null;
      });
      step = 'the successful base pod';
      const pod = (await app('get', 'pods', '-l', `batch.kubernetes.io/controller-uid=${uid}`, '--field-selector=status.phase=Succeeded', '-o', 'name')).trim();
      if (!new RegExp(`^pod/${job}-[a-z0-9]{5}$`).test(pod)) throw new Stop(step);
      step = 'the remote base and completion marker';
      const base = (await verify('base', pod.slice(4))).trim();
      const match = new RegExp(`^(\\d{8}T\\d{6}Z-${pod.slice(4)}) ([0-9A-F]{16}000000[0-9A-F]{2})$`).exec(base);
      if (!match) throw new Stop(step);
      const [, snapshot, first] = match;
      if (baseOnly) {
        say('verified a fresh off-site PostgreSQL base');
        return;
      }
      step = 'the PostgreSQL restore point and WAL switch';
      const result = await postgres(`SELECT pg_walfile_name(pg_create_restore_point('${job}'))`, 'SELECT pg_switch_wal() IS NOT NULL');
      const last = /^([0-9A-F]{24})\nt$/.exec(result.trim())?.[1];
      if (!last) throw new Stop(step);
      step = 'continuous archived WAL through the restore point';
      const segments = walRange(first!, last);
      await until(3, step, async () => {
        const uploaded = await archived();
        if (!uploaded.startsWith(last.slice(0, 8))) throw new Stop(step);
        return uploaded >= last ? true : null;
      });
      if ((await verify('wal', job, ...segments)).trim() !== last) throw new Stop(step);
      await stream(last);
      say(`verified PostgreSQL restore point ${job} through ${last}; recover with ./open-recovery db ${snapshot}`);
      return last;
    } catch {
      throw new Stop(`Could not verify ${step} for ${job}. No image was pinned.`);
    }
  }

  const pinOn = async (sha: string) => run('git', ['show', `${sha}:${pin}`]);

  /** Migrations need the first push that carried them. Otherwise take the newest successful build. */
  async function tested(sha: string, tip: string, live: string, migration = false): Promise<string> {
    const again = new Set<number>();
    let said = '';
    return until(25, `a tested image with ${short(sha)}`, async () => {
      const current = await master();
      const limit = Math.max(15, 1 + Number(await git('rev-list', '--count', `${sha}..${current}`)));
      const runs = await json<Run[]>('gh', ['run', 'list', '-R', REPO, '-w', name, '-b', 'master', '-e', 'push', '-L', String(limit), '--json', 'databaseId,headSha,status,conclusion,attempt']);
      const fit: Run[] = [];
      for (const one of runs) if ((await holds(tip, one.headSha)) && (await holds(one.headSha, sha))) fit.push(one);
      const build = fit.at(-1);
      if (!build) return null;
      let webRuns: Run[] | undefined;
      const webInputs = [`${PAPERS}/web`, ...INPUTS.slice(1)];
      for (const candidate of migration ? [build] : fit) {
        if (candidate.conclusion !== 'success') continue;
        if (!papers || !await git('diff', '--name-only', live, candidate.headSha, '--', ...webInputs)) return candidate.headSha;
        webRuns ??= await json<Run[]>('gh', ['run', 'list', '-R', REPO, '-w', 'papers-web.yml', '-b', 'master', '-e', 'push', '-L', String(limit), '--json', 'databaseId,headSha,status,conclusion,attempt']);
        const web = await git('log', '-1', '--format=%H', `${live}..${candidate.headSha}`, '--', ...webInputs);
        for (const check of webRuns) {
          if (!await holds(candidate.headSha, check.headSha) || !await holds(check.headSha, web)) continue;
          if (check.conclusion === 'success') return candidate.headSha;
          if (candidate === build && check.status === 'completed') throw new Stop(`Papers web failed: https://github.com/${REPO}/actions/runs/${check.databaseId}`);
          break;
        }
      }
      if (build.conclusion === 'success') return null;
      if (build.status === 'completed') {
        if (options.dryRun || build.attempt > 1 || again.has(build.databaseId)) throw new Stop(`The build of ${short(build.headSha)} on master ended as ${build.conclusion}: https://github.com/${REPO}/actions/runs/${build.databaseId}`);
        again.add(build.databaseId);
        say(`the build of ${short(build.headSha)} ended as ${build.conclusion}, trying it once more`);
        await run('gh', ['run', 'rerun', String(build.databaseId), '-R', REPO, ...(build.conclusion === 'failure' ? ['--failed'] : [])]);
      }
      if (said !== build.headSha) say(`waiting for the image of ${short((said = build.headSha))}`);
      return null;
    }, 5);
  }

  async function checkRollback(target: string, live: string) {
    const tip = await master();
    const floor = await git('show', `${tip}:${papers ? 'aislop/ship/papers-rollback-floor' : `${APP}/dev/rollback-floor`}`).catch(() => '');
    if (!/^[0-9a-f]{40}$/.test(floor)) throw new Stop('Cannot verify dev/rollback-floor on master. No rollback.');
    if (!(await holds(target, floor)))
      throw new Stop(`Cannot go back to sha-${short(target)}. Choose an image that includes sha-${short(floor)} and all applied migrations.`);
    if (!(await holds(live, target))) throw new Stop(`sha-${short(target)} is not an earlier version of sha-${short(live)}.`);
    if (tagIn(await pinOn(tip)) !== tagFor(live)) throw new Stop('The pinned image changed. Check what is live before going back.');
  }

  async function resolveImage(tag: string) {
    let waiting = false;
    const digest = await until(2, `${tag} in the registry`, async () => {
      const found = await tools.digest(tag, name).catch(() => null);
      if (!found && !waiting) {
        say(`waiting up to 2 minutes for the ${tag} manifest on ghcr.io`);
        waiting = true;
      }
      return found;
    }, 3);
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Stop('Cannot verify image digest');
    return digest;
  }

  async function pullImage(tag: string, digest: string) {
    const image = `ghcr.io/${REPO}/${name}:${tag}@${digest}`;
    const nodes = (await k('get', 'nodes', '--no-headers')).trim().split('\n').map(line => line.trim().split(/\s+/)[0]!);
    if (nodes.length < 3) throw new Stop(`Cannot verify ${tag} on all sea1 nodes`);
    const id = randomUUID();
    const labels = { 'ship-pull': id };
    const selector = `ship-pull=${id}`;
    const minutes = 15;
    const items = nodes.map((node, index) => ({
      apiVersion: 'batch/v1', kind: 'Job', metadata: { name: `pull-${id}-${index}`, labels },
      spec: {
        activeDeadlineSeconds: minutes * 60, ttlSecondsAfterFinished: minutes * 60, backoffLimit: 0,
        template: {
          metadata: { labels },
          spec: {
            nodeSelector: { 'kubernetes.io/hostname': node },
            restartPolicy: 'Never', automountServiceAccountToken: false, enableServiceLinks: false,
            securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'pull', image, imagePullPolicy: 'Always', command: ['/bin/true'],
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
            }],
          },
        },
      },
    }));
    const start = now();
    say(`pulling ${image} on ${nodes.length} sea1 nodes before pinning (up to ${minutes} minutes)`);
    let last = '';
    try {
      await run('kubectl', ['-n', namespace, 'create', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items }));
      for (;;) {
        const { items: probes } = await json<{ items: {
          spec: { nodeName?: string }; status: KubernetesPod['status'] & { phase?: string };
        }[] }>('kubectl', ['-n', namespace, 'get', 'pods', '-l', selector, '-o', 'json']);
        const pending: string[] = [];
        for (const node of nodes) {
          const status = probes.find(pod => pod.spec.nodeName === node)?.status;
          if (status?.phase === 'Succeeded') continue;
          const reason = status?.containerStatuses?.[0]?.state?.waiting?.reason ?? status?.phase ?? 'scheduling';
          if (status?.phase === 'Failed') throw new Stop(`Pull check for ${tag} failed on ${node}: ${reason}. Nothing pinned.`);
          pending.push(`${node}: ${reason}`);
        }
        if (!pending.length) break;
        const current = pending.join(', ');
        if (now() - start >= minutes * 60_000) throw new Stop(`Waited ${minutes} minutes to pull ${tag} on ${current}. Nothing pinned.`);
        if (current !== last && /ErrImage|BackOff|Error/.test(current)) say(`waiting for ${tag} on ${current}`);
        last = current;
        await sleep(now() - start < 15_000 ? 1 : 5);
      }
      say(`${tag} pulled on all ${nodes.length} nodes in ${Math.ceil((now() - start) / 1000)} s`);
    } finally {
      await app('delete', 'jobs', '-l', selector, '--wait=false').catch(() => say(`Could not remove ${selector}; Jobs expire automatically`));
    }
  }

  /** Puts one image on sea1 through a pull request, and checks it. */
  async function deploy(target: string, live: string, digest: string, back?: 'manual' | 'automatic') {
    const tag = tagFor(target);
    if (back) await checkRollback(target, live);
    const [had, has] = await Promise.all([migrationsAt(live), migrationsAt(target)]);
    const lost = had.filter((name) => !has.includes(name));
    if (lost.length && back !== 'automatic') throw new Stop(`${tag} does not know ${lost.join(', ')} and would not start. See "Roll back" in argocd/sea1/${name}/README.md.`);
    if (!back) {
      const changed = await git('diff', '--name-status', '--no-renames', live, target, '--', migrations);
      for (const line of changed.split('\n').filter(Boolean)) {
        const [kind, file] = line.split('\t');
        if (kind !== 'A' || !file?.endsWith('.sql') || !additive(await git('show', `${target}:${file}`)))
          throw new Stop(`Migration ${file} is not clearly additive. Ask the Captain before deploying ${tag}.`);
      }
    }
    if (papers && !back && !options.dryRun) {
      say(`checking ${tag} with invented papers`);
      say((await run('bash', ['aislop/ship/smoke/check.sh', `ghcr.io/${REPO}/papers:${tag}@${digest}`])).trim());
      const firing = await alerts();
      if (firing.length) throw new Stop(`Papers alerts: ${firing.join(', ')}`);
    }
    const finishPin = papers && back !== 'automatic' ? await tools.queue(true) : undefined;
    try {
      await activate(target, live, tag, digest, had, has, back);
    } finally {
      finishPin?.();
    }
  }

  async function activate(target: string, live: string, tag: string, digest: string, had: string[], has: string[], back?: 'manual' | 'automatic') {
    let before = await counts();
    if (!back && before.migrations !== had.length) throw new Stop(`The ${name} database does not match its pinned migrations. Ask the Captain before deploying.`);
    const fresh = has.filter((name) => !had.includes(name));
    if (fresh.length > 1) say(`${tag} includes multiple new migrations: ${fresh.join(', ')}`);
    if (options.dryRun) {
      say(`would pin ${tag}@${digest.slice(0, 19)}…${fresh.length ? `, with ${fresh.join(', ')} after a verified restore point` : ''}`);
      return;
    }
    const through = fresh.length ? await preflight() : undefined;
    if (papers && !fresh.length && !back) await preflight(true);

    const base = await master();
    const text = await pinOn(base);
    if (tagIn(text) !== tagFor(live)) throw new Stop(`Somebody pinned ${tagIn(text)} meanwhile. Run it again.`);
    const carried = (await git('log', '--format=%s', `${live}..${target}`, '--', ...inputs)).split('\n').filter(Boolean);
    const title = back ? `${name}: go back to ${tag} on sea1` : `${name}: roll out ${tag} on sea1`;
    const body = [
      back ? `Returns to ${tag} from sha-${short(live)}.` : `Pins the tested image of ${target}. Since sha-${short(live)}:`,
      ...(back ? [] : ['', ...carried.map((line) => `- ${line}`)]),
      '',
      fresh.length ? `New migrations: ${fresh.join(', ')}. Verified an off-site base and WAL through a pre-migration restore point. An image older than ${tag} no longer starts on the database.` : 'No new migration. Use dev/ship.ts rollback to check and pin an earlier version.',
      '',
      'Opened by dev/ship.ts, which checks the nodes, Ceph, ArgoCD, the site, the log and the counts.',
    ].join('\n');
    const branch = `${name}-rollout/${back ? 'back-to-' : ''}${tag}-${now().toString(36).slice(-5)}`;
    const head = await tools.commit(base, pin, pinned(text, tag, digest), title, branch);
    const url = (await run('gh', ['pr', 'create', '-R', REPO, '--base', 'master', '--head', branch, '--title', title, '--body', body])).trim().split('\n').at(-1)!;
    const number = url.split('/').at(-1)!;
    say(`pin of ${tag} is nepeat#${number}`);
    const giveUp = async (message: string): Promise<never> => {
      await run('gh', ['pr', 'close', number, '-R', REPO, '--delete-branch=false']).catch(() => '');
      throw new Stop(`${message} The pin is closed, nothing changed.`);
    };
    await checked(head, papers ? [PARSED, 'render'] : [PARSED], 5).catch((error: Error) => giveUp(error.message));
    // Going back has to work while the cluster is not well.
    const wrong = back ? [] : await lasting().catch((error: Error) => giveUp(error.message));
    if (wrong.length) await giveUp(`Not now: ${wrong.join('; ')}.`);
    if (back) await checkRollback(target, live).catch((error: Error) => giveUp(error.message));
    if (papers && !back) {
      await until(8, 'unfinished paper jobs', async () => {
        const remaining = await postgres('SET default_transaction_read_only = on',
          `SELECT (SELECT count(*) FROM jobs WHERE NOT given_up OR taken_until > now()) +
            (SELECT count(*) FROM paper_rereads WHERE finished_at IS NULL AND started_at >= now() - interval '7 minutes')`);
        return remaining.trim() === '0' ? true : null;
      }).catch(() => giveUp('Could not verify that all paper jobs finished.'));
    }
    if (through) await stream(through).catch(() => giveUp('The WAL stream is no longer healthy.'));
    if (await master().then(pinOn).catch(() => '') !== text) await giveUp('The pin moved while checking it.');
    const latest = await counts().catch(() => giveUp('Cannot verify database before merging.'));
    if (latest.migrations !== before.migrations) await giveUp('The database changed during preflight.');
    before = latest;
    await run('gh', ['pr', 'merge', number, '-R', REPO, '--rebase', '--match-head-commit', head]).catch((error: Error) => giveUp(error.message.trim()));
    await k('-n', 'argocd', 'annotate', 'application', namespace, 'argocd.argoproj.io/refresh=normal', '--overwrite').catch(() => '');

    const start = now();
    let missed = 0;
    let answered = 0;
    const image = `${tag}@${digest}`;
    const broken = await until(6, 'the new pod', async () => {
      if ((await tools.visit(`${site}/healthz`)) === 200) answered++;
      else missed++;
      const all = await pods();
      const matching = all.filter(pod => pod.image.endsWith(image) && !pod.leaving);
      const next = matching.find(pod => pod.restarts > 1 || /BackOff|ErrImage|CreateContainerConfigError/.test(pod.waiting));
      if (next) return next.waiting || 'it restarts';
      return complete(matching) && matching.every(pod => pod.ready) && all.length === services.length ? '' : null;
    }, 1).catch((error: Error) => error.message);
    let after = broken ? { app: [broken], cluster: [] } : await look().catch(() => ({ app: [] as string[], cluster: ['could not read cluster health'] }));
    // ArgoCD says Progressing for a moment after the pod is ready.
    const end = now() + PASSING_MS;
    for (let tries = 0; !broken && after.app.length + after.cluster.length && now() + 5000 < end; tries++) {
      if (tries >= 12 && !maybePassing([...after.cluster, ...after.app])) break;
      await sleep(5);
      const next = await look().catch(() => after);
      if (now() >= end) break;
      after = next;
    }
    // An older image does not repair a node or Ceph.
    if (after.cluster.length) throw new Stop(`${tag} is pinned, but the cluster is not well: ${[...after.cluster, ...after.app].join('; ')}`, broken ? 4 : 2);
    if (papers && !after.app.length) {
      try {
        await sleep(15);
        const settled = await pods();
        if (!complete(settled) || settled.some(pod => !pod.ready || !pod.image.endsWith(image) || pod.restarts > 1))
          after.app.push('a papers service did not stay ready on the pinned digest');
        const [then, firing, ...logs] = await Promise.all([counts(before.limits), alerts(), ...services.map(service => app('logs', `deployment/${service}`, '--since-time', new Date(start).toISOString(), '--tail', '300'))]);
        if (then.things !== before.things || then.events !== before.events || then.fingerprint !== before.fingerprint)
          after.app.push('papers, corrections or settings changed; check for concurrent edits');
        if (then.migrations !== before.migrations + fresh.length) after.app.push('unexpected migration count');
        if (firing.length && back) say(`Check remaining alerts: ${firing.join(', ')}`);
        else if (firing.length) after.app.push(`alerts: ${firing.join(', ')}`);
        logs.forEach((log, i) => {
          if (/\b(error|fatal|panicked|panic)\b/i.test(log)) after.app.push(`${services[i]} logged an error`);
        });
      } catch {
        after.app.push('could not verify logs, alerts and counts');
      }
    }
    if (after.app.length) {
      const what = after.app.join('; ');
      say(`${tag} is not healthy: ${what}`);
      const changed = (await counts().catch(() => null))?.migrations !== before.migrations;
      if (back || changed || fresh.length)
        throw new Stop(`${changed ? 'The database was migrated, so an older image cannot start. ' : ''}Nothing was taken back. The pod before it keeps answering if the new one never got ready. See "Roll back" in argocd/sea1/${name}/README.md.`, 4);
      const previous = /newTag: sha-[0-9a-f]+@(sha256:[0-9a-f]{64})/.exec(text)?.[1];
      if (!previous) throw new Stop('Cannot verify previous digest; check the pinned image.', 4);
      await deploy(live, target, previous, 'automatic').catch((error: Error) => {
        throw new Stop(`${tag} is not healthy. Automatic rollback stopped: ${error.message}`, 4);
      });
      throw new Stop(`Taken back to sha-${short(live)}. ${tag} was not healthy: ${what}`, 3);
    }
    say(`live after ${Math.round((now() - start) / 1000)} s, ${answered} of ${answered + missed} requests to /healthz answered on the way`);

    if (papers) return say(`${tag} is live: all four services ready, signed-out requests refused, counts and settings unchanged, logs and alerts clear`);
    const [lines, then] = await Promise.all([app('logs', 'deployment/binventory', '--tail', '300'), counts()])
      .catch(() => { throw new Stop(`${tag} is live, but logs and counts could not be verified`, 2); });
    const log = lines.split('\n').filter((line) => /error|fatal|unhandled/i.test(line));
    const notes = [
      ...(log.length ? [`${log.length} lines with an error in the log, first: ${log[0]!.slice(0, 200)}`] : []),
      ...(then.things < before.things || then.events < before.events ? ['there are fewer things or history entries than before'] : []),
      ...(then.migrations - before.migrations === fresh.length ? [] : [`${then.migrations - before.migrations} migrations ran instead of ${fresh.length}`]),
    ];
    say(`things ${before.things} → ${then.things}, history ${before.events} → ${then.events}, migrations ${before.migrations} → ${then.migrations}`);
    if (notes.length) throw new Stop(`${tag} is live, but: ${notes.join('; ')}`, 2);
    say(`${tag} is live: nodes, Ceph, ArgoCD, database and site are well, no error in the log`);
  }

  /** Waits for a rollout that somebody else does by hand. */
  async function others(live: string) {
    let said = false;
    await until(20, 'another rollout to end', async () => {
      const open = await json<{ number: number; title: string; files: { path: string }[] }[]>('gh', ['pr', 'list', '-R', REPO, '--state', 'open', '-L', '60', '--json', 'number,title,files']);
      const pins = open.filter(({ files }) => files.some(({ path }) => path === pin));
      const waiting = [];
      for (const pin of pins) {
        const tag = /^\+\s*newTag: sha-([0-9a-f]+)/m.exec(await run('gh', ['pr', 'diff', String(pin.number), '-R', REPO]))?.[1];
        // One that would bring an older image was left behind.
        if (!tag || !(await holds(live, tag))) waiting.push(pin);
      }
      if (!waiting.length) return true;
      if (!said) say(`waiting for ${waiting.map(({ number, title }) => `#${number} ${title}`).join(', ')}`);
      said = true;
      return null;
    }, 6);
  }

  /** The commit that runs on sea1, once it is also the one that master pins. */
  const running = () => until(8, 'sea1 to run what master pins', async () => {
    const tag = tagIn(await pinOn(await master()));
    const all = await pods();
    return complete(all) && all.every(pod => pod.image.includes(`:${tag}@`)) ? git('rev-parse', '--verify', `${tag.slice(4)}^{commit}`) : null;
  }, 5);

  /** Rolls out an image that has this commit, unless one runs already. */
  async function release(wanted?: string) {
    for (;;) {
      const live = await running();
      await others(live);
      // Before anything is chosen, because master and the live image can change during the wait.
      const wrong = await lasting();
      if (live !== await running()) continue;
      const tip = await master();
      const goal = wanted ?? (await git('log', '-1', '--format=%H', tip, '--', ...inputs));
      if (await holds(live, goal)) {
        if (wrong.length) throw new Stop(`sha-${short(live)} has it, but: ${wrong.join('; ')}`, 2);
        return say(`sha-${short(live)} is live and has ${short(goal)}`);
      }
      const carried = (await git('diff', '--name-only', live, goal, '--', ...inputs)).split('\n');
      if (!carried.some(builtBy)) return say(`nothing in ${short(goal)} reaches the image, so sha-${short(live)} stays`);
      if (wrong.length) throw new Stop(`Not now: ${wrong.join('; ')}. Nothing changed. Run it again when that is over.`);
      const steps = (await git('log', '--reverse', '--diff-filter=A', '--format=%H', `${live}..${tip}`, '--', migrations)).split('\n').filter(Boolean);
      const first = steps[0] && await holds(goal, steps[0]) ? steps[0] : undefined;
      const prior = first && await git('log', '-1', '--format=%H', `${live}..${first}^`, '--', ...inputs);
      const ahead = prior && (await git('diff', '--name-only', live, prior, '--', ...inputs)).split('\n').some(builtBy) ? prior : undefined;
      const ceiling = steps[0] && (!first || ahead) ? await git('rev-parse', '--verify', `${steps[0]}^`) : tip;
      const target = await tested(ahead ?? first ?? goal, ceiling, live, !!first && !ahead);
      if (first && !ahead && first !== target) {
        const later = await git('diff', '--name-only', first, target, '--', ...(papers ? [`${PAPERS}/crates`, `${PAPERS}/web/src`] : [`${APP}/src`]), 'aislop/frontend/src');
        say(`first build with migration ${short(first)} is sha-${short(target)}${later ? ', also carrying later src/ changes' : ''}`);
      }
      const tag = tagFor(target);
      const digest = await resolveImage(tag);
      if (!options.dryRun) await pullImage(tag, digest);
      const done = await tools.queue();
      try {
        if (await running() !== live) continue;
        await deploy(target, live, digest);
        if (options.dryRun) return;
      } finally {
        done();
      }
    }
  }

  async function status() {
    const [tip, wrong, all] = await Promise.all([master(), problems(), pods()]);
    const tag = tagIn(await pinOn(tip));
    const waiting = (await git('log', '--format=%h %s', `${tag.slice(4)}..${tip}`, '--', ...inputs)).split('\n').filter(Boolean);
    say(`live: ${all.map(({ image }) => image.split(':')[1]!.split('@')[0]).join(', ')}, pinned: ${tag}, ${wrong.length ? wrong.join('; ') : 'all well'}`);
    say(waiting.length ? `on master, not live:\n  ${waiting.slice(0, 12).join('\n  ')}` : 'everything on master is live');
    const open = await json<{ number: number; title: string; files: { path: string }[] }[]>('gh', ['pr', 'list', '-R', REPO, '--state', 'open', '-L', '60', '--json', 'number,title,files']);
    const mine = open.filter(({ files }) => files.some(({ path }) => builtBy(path) || path === pin));
    for (const { number, title, files } of mine) say(`open: #${number} ${title} (${files.slice(0, 4).map(({ path }) => path.replace(`${APP}/`, '')).join(', ')}${files.length > 4 ? ` and ${files.length - 4} more` : ''})`);
  }

  async function rollback(tag: string) {
    const done = await tools.queue();
    try {
      const live = await git('rev-parse', '--verify', `${tagIn(await pinOn(await master())).slice(4)}^{commit}`);
      const target = await git('rev-parse', '--verify', `${tag.replace(/^sha-/, '')}^{commit}`);
      await deploy(target, live, await resolveImage(tagFor(target)), 'manual');
    } finally {
      done();
    }
  }

  return { merge, release, status, rollback, problems, preflight, affected };
}

const STATE = join(process.env['XDG_STATE_HOME'] || join(homedir(), '.local/state'), 'binventory-ship');
const HTTPS = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];

export function realTools(papers = false): { tools: Tools; close: () => void } {
  const root = resolve(import.meta.dirname, '../../..');
  const own = mkdtempSync(join(tmpdir(), 'binventory-ship-'));
  const env: NodeJS.ProcessEnv = { ...process.env, GH_PROMPT_DISABLED: '1' };
  const once = (program: string, args: string[], input?: string, cwd = root) =>
    new Promise<string>((done, fail) => {
      const timeout = program === 'bash' && args[0] === 'aislop/ship/smoke/check.sh' ? 600_000 : 180_000;
      const child = execFile(program, args, { cwd, env, maxBuffer: 1 << 28, timeout }, (error, stdout, stderr) => (error ? fail(new Error(stderr || error.message)) : done(stdout)));
      // A program that ends without reading its input is no reason to stop.
      child.stdin?.on('error', () => {}).end(input ?? '');
    });
  const run: Tools['run'] = async (program, args, input) => {
    if (program === 'kubectl') await reach();
    const all = program === 'git' && ['ls-remote', 'fetch'].includes(args[0]!) ? [...HTTPS, ...args] : args;
    const safe = (program === 'kubectl' && !args.includes('create') && !args.includes('exec')) || (program === 'gh' && !['merge', 'create', 'rerun', 'close'].includes(args[1]!)) || all !== args;
    for (let tries = 0; ; tries++) {
      try {
        return await once(program, all, input);
      } catch (error) {
        if (!safe || tries === 3) throw error;
        await new Promise((next) => setTimeout(next, 2000 * (tries + 1)));
      }
    }
  };
  let reached: Promise<unknown> | undefined;
  const reach = () => (reached ??= (async () => {
    if (env['KUBECONFIG']) return;
    const vkube = [process.env['VKUBE'], resolve(root, '../megarepo/bin/vkube'), resolve(root, '../../megarepo/bin/vkube')].find((path) => path && existsSync(path));
    if (!vkube) throw new Stop('Set KUBECONFIG, or put a megarepo checkout beside this repository');
    env['KUBECONFIG'] = join(own, 'kubeconfig');
    await once(vkube, ['kubeconfig', 'sea1', 'admin']);
    const contexts = (await once('kubectl', ['config', 'get-contexts', '-o', 'name'])).trim().split('\n');
    await once('kubectl', ['config', 'use-context', contexts.find((name) => name.includes('admin')) ?? contexts[0]!]);
  })());
  mkdirSync(STATE, { recursive: true, mode: 0o700 });

  const tools: Tools = {
    run,
    visit: (url) => fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' }).then(({ status }) => status, () => 0),
    digest: async (tag, app = 'binventory') => {
      const name = `${REPO}/${app}`;
      const signal = AbortSignal.timeout(15_000);
      const { token } = (await (await fetch(`https://ghcr.io/token?scope=repository:${name}:pull`, { signal })).json()) as { token: string };
      const kinds = ['application/vnd.oci.image.index.v1+json', 'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json', 'application/vnd.docker.distribution.manifest.v2+json'];
      const response = await fetch(`https://ghcr.io/v2/${name}/manifests/${tag}`, { signal, method: 'HEAD', headers: { authorization: `Bearer ${token}`, accept: kinds.join(', ') } });
      return response.ok ? response.headers.get('docker-content-digest') : null;
    },
    sleep: (seconds) => new Promise((done) => setTimeout(done, seconds * 1000)),
    now: Date.now,
    say: (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`),
    queue: async (shared = false) => {
      // flock lets go when this process ends, however it ends.
      const child = spawn('flock', ['-x', join(STATE, papers && !shared ? 'papers.lock' : 'lock'), 'sh', '-c', 'echo mine; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'inherit'] });
      const late = setTimeout(() => tools.say('waiting for another ship on this computer'), 1500);
      await new Promise((done, fail) => {
        child.stdout.once('data', done);
        child.once('error', fail);
        child.once('exit', () => fail(new Stop('Could not take a place in the queue')));
      });
      clearTimeout(late);
      child.removeAllListeners('exit');
      return () => void child.stdin.end();
    },
    commit: async (base, path, text, message, branch) => {
      const tree = join(own, branch.replaceAll('/', '-'));
      await once('git', ['worktree', 'add', '--quiet', '--detach', '--no-checkout', tree, base]);
      try {
        await once('git', ['sparse-checkout', 'set', '--no-cone', path], undefined, tree);
        await once('git', ['checkout', '--quiet'], undefined, tree);
        writeFileSync(join(tree, path), text);
        await once('git', ['commit', '--quiet', '--message', message, '--', path], undefined, tree);
        await once('git', [...HTTPS, 'push', '--quiet', URL, `HEAD:refs/heads/${branch}`], undefined, tree);
        return (await once('git', ['rev-parse', 'HEAD'], undefined, tree)).trim();
      } finally {
        await once('git', ['worktree', 'remove', '--force', tree]);
      }
    },
  };
  return { tools, close: () => rmSync(own, { recursive: true, force: true }) };
}

/** Waits for a detached ship, but not longer than one command may take. Prints all that it said once it has ended. */
async function follow(name: string, seconds: number): Promise<number> {
  const [log, result] = ['log', 'result'].map((kind) => join(STATE, `${name}.${kind}`));
  if (!existsSync(log!)) throw new Stop(`Nothing was started for ${name}`);
  const end = Date.now() + seconds * 1000;
  let ended = existsSync(result!);
  while (!ended && Date.now() < end) {
    await new Promise((next) => setTimeout(next, 500));
    ended = existsSync(result!);
  }
  const text = readFileSync(log!, 'utf8');
  if (!ended) {
    console.log(`${text.trim().split('\n').at(-1)}\nSTILL RUNNING`);
    return 0;
  }
  process.stdout.write(text);
  const code = Number(readFileSync(result!, 'utf8'));
  console.log(`ENDED with exit code ${code}`);
  return code;
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function main(args: string[]): Promise<number> {
  const flags = args.filter((arg) => arg.startsWith('--'));
  const [what, more] = args.filter((arg) => !arg.startsWith('--'));
  const unknown = flags.find((flag) => !/^--(merge|papers|detach|no-pictures|dry-run|help|for=\d+)$/.test(flag));
  if (unknown) throw new Stop(`Unknown: ${unknown}`);
  if (!what || flags.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const papers = flags.includes('--papers');
  const operation = what === 'follow' ? more ?? '' : what;
  const key = papers && !/^#?\d+$/.test(operation) ? `papers-${operation}` : operation;
  if (what === 'follow') return follow(key, Number(flags.find((flag) => flag.startsWith('--for='))?.slice(6) ?? 50));
  if (flags.includes('--detach')) {
    mkdirSync(STATE, { recursive: true, mode: 0o700 });
    const note = join(STATE, `${key}.pid`);
    if (existsSync(note) && !existsSync(join(STATE, `${key}.result`)) && isRunning(Number(readFileSync(note, 'utf8')))) {
      console.log(`runs already, read it with: node dev/ship.ts follow ${key}`);
      return 0;
    }
    rmSync(join(STATE, `${key}.result`), { force: true });
    const log = openSync(join(STATE, `${key}.log`), 'w', 0o600);
    const rest = args.filter((arg) => arg !== '--detach');
    const script = 'node "$@"; echo $? > "$RESULT"';
    const child = spawn('sh', ['-c', script, 'ship', import.meta.filename, ...rest], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, RESULT: join(STATE, `${key}.result`) } });
    child.unref();
    writeFileSync(note, String(child.pid));
    console.log(`started, read it with: node dev/ship.ts follow ${key}`);
    return 0;
  }
  const { tools, close } = realTools(papers);
  try {
    const ship = createShip(tools, { papers, dryRun: flags.includes('--dry-run'), noPictures: flags.includes('--no-pictures') });
    if (what === 'status') await ship.status();
    else if (what === 'preflight') await ship.preflight();
    else if (what === 'release') await ship.release();
    else if (what === 'rollback' && more) await ship.rollback(more);
    else if (/^#?\d+$/.test(what)) {
      const merged = await ship.merge(Number(what.replace('#', '')));
      if (merged && !flags.includes('--merge')) {
        const results = await Promise.allSettled([...ship.affected].map(async app => {
          const adapter = realTools(app === 'papers');
          try {
            await createShip(adapter.tools, { papers: app === 'papers', dryRun: flags.includes('--dry-run') }).release(merged);
          } finally {
            adapter.close();
          }
        }));
        const errors = results.filter(result => result.status === 'rejected');
        if (errors.length) throw new Stop(errors.map(error => String(error.reason)).join('\n'), Math.max(...errors.map(error => error.reason?.code ?? 1)));
      }
    } else throw new Stop(`Unknown: ${what}. See --help.`);
    return 0;
  } finally {
    close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2)).catch((error: Error) => {
    console.log(error instanceof Stop ? error.message : (error.stack ?? error.message));
    return error instanceof Stop ? error.code : 1;
  });
}
