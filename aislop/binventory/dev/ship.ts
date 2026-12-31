// From a pushed branch to a checked live version, in one command. Needs only Node, git, gh and kubectl.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HELP = `Merge a binventory pull request and roll it out on sea1.

  node dev/ship.ts <pull request>            wait for its checks, merge it, roll it out, check it
  node dev/ship.ts <pull request> --merge    only wait for the checks and merge
  node dev/ship.ts release                   roll out what is on master
  node dev/ship.ts status                    what is live, what waits, and whether the cluster is well
  node dev/ship.ts preflight                 make and verify a restore point without rolling out
  node dev/ship.ts rollback <sha-tag>        go back to an image that ran before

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
const SITE = 'https://inventory.owo.me';
const WORKFLOW = '.github/workflows/binventory.yml';
const TESTED = 'All tests passed';
const PARSED = 'YAML and JSON parse';
const PICTURE_JOB = /^Choose pictures \/ |^(pictures \/ )?(Binventory|Papers|\$\{\{ inputs\.app \}\}) pictures \((check|draw|publish)\)$/;
/** What the Dockerfile puts into the image. A change to anything else needs no rollout. */
const IN_IMAGE = new RegExp(`^${APP}/(src/|migrations/|Dockerfile|package\\.json|tsconfig\\.json|vite\\.)`);
const inImage = (name: string) => IN_IMAGE.test(name) || (belongs(name) && !name.startsWith(`${APP}/`));
/** How long ago a job that repeats in minutes must have succeeded, so that one failed run does not stop a rollout. */
const REPEATS_WITHIN = 30 * 60_000;
const MIGRATION = new RegExp(`^${APP}/migrations/[^/]+/[^/]+`);

export interface Tools {
  /** Runs a program and gives what it printed. Fails if the program does. */
  run: (program: string, args: string[], input?: string) => Promise<string>;
  /** The HTTP status of an address, or 0 without an answer. */
  visit: (url: string) => Promise<number>;
  /** The digest of an image that is in the registry. */
  digest: (tag: string) => Promise<string | null>;
  sleep: (seconds: number) => Promise<void>;
  now: () => number;
  say: (line: string) => void;
  /** Waits until no other ship on this computer rolls out, and gives what ends its own turn. */
  queue: () => Promise<() => void>;
  /** Makes one commit that writes a file on top of another commit, and pushes it as a branch. */
  commit: (base: string, path: string, text: string, message: string, branch: string) => Promise<string>;
}

export interface Options {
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
  metadata: { deletionTimestamp?: string };
  spec: { containers: [{ image: string }] };
  status: { containerStatuses?: [{ ready: boolean; restartCount: number; state?: { waiting?: { reason: string } } }] };
}
interface CronJob {
  metadata: { name: string };
  spec: { schedule: string };
  status?: { lastSuccessfulTime?: string };
}
interface Job {
  metadata: { creationTimestamp: string; ownerReferences?: { kind: string; name: string }[] };
  status?: { conditions?: { type: string; status: string }[] };
}
interface Pod {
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

export function createShip(tools: Tools, options: Options = {}) {
  const { run, sleep, say, now } = tools;
  const json = async <T>(program: string, args: string[]) => JSON.parse((await run(program, args)) || 'null') as T;
  const git = async (...args: string[]) => (await run('git', args)).trim();
  const k = (...args: string[]) => run('kubectl', args);
  const app = (...args: string[]) => k('-n', 'nepeat-binventory', ...args);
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
    (await git('ls-tree', '--name-only', sha, `${APP}/migrations/postgres/`)).split('\n').filter(Boolean).map((path) => path.split('/').at(-1)!);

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

  /** Waits for a pull request and merges it. Gives its last commit on master, or null if nothing in it reaches the image. */
  async function merge(number: number): Promise<string | null> {
    const view = () => json<Pull>('gh', ['pr', 'view', String(number), '-R', REPO, '--json', 'state,isDraft,isCrossRepository,headRefOid,baseRefName,title,body,mergeCommit']);
    let pull = await view();
    const files = await json<File[]>('gh', ['api', '--paginate', `repos/${REPO}/pulls/${number}/files?per_page=100`]);
    const built = files.some(({ filename }) => inImage(filename));
    if (pull.state === 'MERGED') return built ? pull.mergeCommit!.oid : null;
    if (pull.state !== 'OPEN' || pull.isDraft || (pull.baseRefName !== 'master' && !options.dryRun)) throw new Stop(`#${number} is not an open, ready pull request for master`);
    const problem = objection(files, pull.body, options.noPictures || !pull.isCrossRepository);
    if (problem) throw new Stop(problem);
    const sha = pull.headRefOid;
    const tests = files.some(({ filename }) => belongs(filename) || filename === WORKFLOW);
    say(`#${number} at ${short(sha)}, waiting for its checks`);
    await checked(sha, tests ? [TESTED, PARSED] : [PARSED]);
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
    const { items } = await json<{ items: KubernetesPod[] }>('kubectl', ['-n', 'nepeat-binventory', 'get', 'pods', '-l', 'app=binventory', '-o', 'json']);
    return items.map((pod) => {
      const status = pod.status.containerStatuses?.[0];
      return {
        image: pod.spec.containers[0].image,
        ready: status?.ready ?? false,
        restarts: status?.restartCount ?? 0,
        waiting: status?.state?.waiting?.reason ?? '',
        leaving: Boolean(pod.metadata.deletionTimestamp),
      };
    });
  }

  /**
   * ArgoCD calls the whole app Degraded when the last run of any CronJob failed. That is harmless for a job that
   * runs again within minutes and succeeded lately, as long as nothing else is wrong. Alerts watch the backups.
   */
  async function onlyRepeats(): Promise<boolean> {
    const list = async <T>(kind: string) => (await json<{ items: T[] }>('kubectl', ['-n', 'nepeat-binventory', 'get', kind, '-o', 'json'])).items;
    const [crons, jobs, deployments] = await Promise.all([
      list<CronJob>('cronjobs'),
      list<Job>('jobs'),
      app('get', 'deployments', '-o', 'jsonpath={range .items[*]}{.spec.replicas} {.status.updatedReplicas} {.status.availableReplicas}{"\\n"}{end}'),
    ]);
    const failed = crons.filter(({ metadata: { name } }) => {
      const ended = jobs
        .filter(({ metadata }) => metadata.ownerReferences?.some((owner) => owner.kind === 'CronJob' && owner.name === name))
        .map(({ metadata, status }) => ({ at: metadata.creationTimestamp, how: status?.conditions?.find((one) => one.status === 'True' && /^(Complete|Failed)$/.test(one.type))?.type }))
        .filter(({ how }) => how)
        .sort((a, b) => b.at.localeCompare(a.at));
      return ended[0]?.how === 'Failed';
    });
    const ready = deployments.trim().split('\n').every((line) => /^([1-9]\d*) \1 \1$/.test(line));
    return ready && failed.length > 0 && failed.every(({ spec, status }) =>
      /^\*\/([1-9]|10) \* \* \* \*$/.test(spec.schedule) && now() - Date.parse(status?.lastSuccessfulTime ?? '') < REPEATS_WITHIN);
  }

  /** What is wrong with the cluster and with the app. Both are empty when all is well. */
  async function look(): Promise<{ cluster: string[]; app: string[] }> {
    const [nodes, ceph, argo, database, running, ...answers] = await Promise.all([
      k('get', 'nodes', '--no-headers'),
      k('-n', 'ceph', 'get', 'cephcluster', '-o', 'jsonpath={.items[*].status.ceph.health}'),
      k('-n', 'argocd', 'get', 'application', 'nepeat-binventory', '-o', 'jsonpath={.status.sync.status} {.status.health.status}'),
      app('get', 'cluster.postgresql.cnpg.io', 'binventory-db', '-o', 'jsonpath={.status.readyInstances}/{.spec.instances}'),
      pods(),
      ...['healthz', 'readyz'].map((path) => tools.visit(`${SITE}/${path}`)),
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
      ...(argo.trim() === 'Synced Healthy' || (argo.trim() === 'Synced Degraded' && (await onlyRepeats())) ? [] : [`ArgoCD says ${argo.trim()}`]),
      ...(running.length === 1 && running[0]!.ready ? [] : [`${running.filter(({ ready }) => ready).length} of ${running.length} app pods ready`]),
      ...(answers.every((status) => status === 200) ? [] : [`the site answers ${answers.join(' and ')}`]),
    ];
    return { cluster, app: own };
  }
  const problems = () => look().then(({ cluster, app: own }) => [...cluster, ...own]);

  async function counts() {
    const text = await app('exec', 'service/binventory-db-rw', '-c', 'postgres', '--', 'psql', 'binventory', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-F', ' ',
      '-c', 'SET default_transaction_read_only = on',
      '-c', 'SET search_path = binventory, public',
      '-c', 'SELECT (SELECT count(*) FROM things), (SELECT count(*) FROM events), (SELECT count(*) FROM migrations)');
    const [things, events, migrations] = text.trim().split(' ').map(Number);
    return { things: things!, events: events!, migrations: migrations! };
  }

  const postgres = (...commands: string[]) => app('exec', 'service/binventory-db-rw', '-c', 'postgres', '--',
    'psql', 'binventory', '-XqAt', '-v', 'ON_ERROR_STOP=1', ...commands.flatMap((sql) => ['-c', sql]));
  const archive = (...args: string[]) => app('exec', 'deploy/binventory-wal', '-c', 'archive', '--', ...args);
  const verify = (...args: string[]) => archive('sh', '-c', readFileSync(join(import.meta.dirname, 'ship-archive.sh'), 'utf8'), 'ship', ...args);

  async function archived() {
    const text = await archive('cat', '/spool/.last', '/status/metrics');
    const found = /^([0-9A-F]{16}000000[0-9A-F]{2})\.gz\nbinventory_wal_archived_timestamp_seconds (\d+)$/.exec(text.trim());
    const age = now() - Number(found?.[2]) * 1000;
    if (!found || age < 0 || age > 600_000) throw new Stop('Missing or stale WAL archive');
    return found[1]!;
  }

  async function stream(through?: string) {
    const [ready, primary, last] = await Promise.all([
      app('get', 'deploy/binventory-wal', '-o', 'jsonpath={.metadata.generation} {.status.observedGeneration} {.status.replicas} {.status.updatedReplicas} {.status.readyReplicas}'),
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

  async function preflight() {
    if (options.dryRun) return say('would verify a new PostgreSQL base and WAL through a named restore point');
    const job = `binventory-ship-${randomUUID().replaceAll('-', '')}`;
    let step = 'a healthy and fresh WAL stream';
    try {
      await stream();
      step = 'creation of the base Job';
      say(`starting ${job} from binventory-base`);
      const uid = (await app('create', 'job', job, '--from=cronjob/binventory-base', '-o', 'jsonpath={.metadata.uid}')).trim();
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

  const pinOn = async (sha: string) => run('git', ['show', `${sha}:${PIN}`]);

  /** Migrations need the first push that carried them. Otherwise take the newest successful build. */
  async function tested(sha: string, migration = false): Promise<string> {
    const again = new Set<number>();
    let said = '';
    return until(25, `a tested image with ${short(sha)}`, async () => {
      const tip = await master();
      const limit = migration ? Math.max(15, 1 + Number(await git('rev-list', '--count', `${sha}..${tip}`))) : 15;
      const runs = await json<Run[]>('gh', ['run', 'list', '-R', REPO, '-w', 'binventory', '-b', 'master', '-e', 'push', '-L', String(limit), '--json', 'databaseId,headSha,status,conclusion,attempt']);
      const fit: Run[] = [];
      for (const one of runs) if ((await holds(tip, one.headSha)) && (await holds(one.headSha, sha))) fit.push(one);
      const build = migration ? fit.at(-1) : fit.find(({ conclusion }) => conclusion === 'success') ?? fit[0];
      if (!build) return null;
      if (build.conclusion === 'success') return build.headSha;
      if (build.status === 'completed') {
        if (build.attempt > 1 || again.has(build.databaseId)) throw new Stop(`The build of ${short(build.headSha)} on master ended as ${build.conclusion}: https://github.com/${REPO}/actions/runs/${build.databaseId}`);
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
    const floor = await git('show', `${tip}:${APP}/dev/rollback-floor`).catch(() => '');
    if (!/^[0-9a-f]{40}$/.test(floor)) throw new Stop('Cannot verify dev/rollback-floor on master. No rollback.');
    if (!(await holds(target, floor)))
      throw new Stop(`Cannot go back to sha-${short(target)}. Choose an image that includes sha-${short(floor)} and all applied migrations.`);
    if (!(await holds(live, target))) throw new Stop(`sha-${short(target)} is not an earlier version of sha-${short(live)}.`);
    if (tagIn(await pinOn(tip)) !== `sha-${short(live)}`) throw new Stop('The pinned image changed. Check what is live before going back.');
  }

  /** Puts one image on sea1 through a pull request, and checks it. */
  async function deploy(target: string, live: string, back?: 'manual' | 'automatic') {
    const tag = `sha-${short(target)}`;
    if (back) await checkRollback(target, live);
    const [had, has] = await Promise.all([migrationsAt(live), migrationsAt(target)]);
    const lost = had.filter((name) => !has.includes(name));
    if (back === 'manual' && lost.length) throw new Stop(`${tag} does not know ${lost.join(', ')} and would not start. See "Roll back" in argocd/sea1/binventory/README.md.`);
    const before = await counts();
    const digest = await until(2, `${tag} in the registry`, () => tools.digest(tag), 3);
    const fresh = has.filter((name) => !had.includes(name));
    if (fresh.length > 1) say(`${tag} includes multiple new migrations: ${fresh.join(', ')}`);
    if (options.dryRun) {
      say(`would pin ${tag}@${digest.slice(0, 19)}…${fresh.length ? `, with ${fresh.join(', ')} after a verified restore point` : ''}`);
      return;
    }
    const through = fresh.length ? await preflight() : undefined;

    const base = await master();
    const text = await pinOn(base);
    if (tagIn(text) !== `sha-${short(live)}`) throw new Stop(`Somebody pinned ${tagIn(text)} meanwhile. Run it again.`);
    const carried = (await git('log', '--format=%s', `${live}..${target}`, '--', ...INPUTS)).split('\n').filter(Boolean);
    const title = back ? `binventory: go back to ${tag} on sea1` : `binventory: roll out ${tag} on sea1`;
    const body = [
      back ? `Returns to ${tag} from sha-${short(live)}.` : `Pins the tested image of ${target}. Since sha-${short(live)}:`,
      ...(back ? [] : ['', ...carried.map((line) => `- ${line}`)]),
      '',
      fresh.length ? `New migrations: ${fresh.join(', ')}. Verified an off-site base and WAL through a pre-migration restore point. An image older than ${tag} no longer starts on the database.` : 'No new migration. Use dev/ship.ts rollback to check and pin an earlier version.',
      '',
      'Opened by dev/ship.ts, which checks the nodes, Ceph, ArgoCD, the site, the log and the counts.',
    ].join('\n');
    const branch = `binventory-rollout/${back ? 'back-to-' : ''}${tag}-${now().toString(36).slice(-5)}`;
    const head = await tools.commit(base, PIN, pinned(text, tag, digest), title, branch);
    const url = (await run('gh', ['pr', 'create', '-R', REPO, '--base', 'master', '--head', branch, '--title', title, '--body', body])).trim().split('\n').at(-1)!;
    const number = url.split('/').at(-1)!;
    say(`pin of ${tag} is nepeat#${number}`);
    const giveUp = async (message: string): Promise<never> => {
      await run('gh', ['pr', 'close', number, '-R', REPO, '--delete-branch=false']).catch(() => '');
      throw new Stop(`${message} The pin is closed, nothing changed.`);
    };
    await checked(head, [PARSED], 5).catch((error: Error) => giveUp(error.message));
    // Going back has to work while the cluster is not well.
    const wrong = back ? [] : await problems();
    if (wrong.length) await giveUp(`Not now: ${wrong.join('; ')}.`);
    if (back) await checkRollback(target, live).catch((error: Error) => giveUp(error.message));
    if (through) await stream(through).catch(() => giveUp('The WAL stream is no longer healthy.'));
    await run('gh', ['pr', 'merge', number, '-R', REPO, '--rebase', '--match-head-commit', head]).catch((error: Error) => giveUp(error.message.trim()));
    await k('-n', 'argocd', 'annotate', 'application', 'nepeat-binventory', 'argocd.argoproj.io/refresh=normal', '--overwrite').catch(() => '');

    const start = now();
    let missed = 0;
    let answered = 0;
    const image = `${tag}@${digest}`;
    const broken = await until(6, 'the new pod', async () => {
      if ((await tools.visit(`${SITE}/healthz`)) === 200) answered++;
      else missed++;
      const all = await pods();
      const next = all.find((pod) => pod.image.endsWith(image) && !pod.leaving);
      if (next && (next.restarts > 1 || /BackOff|ErrImage|CreateContainerConfigError/.test(next.waiting))) return next.waiting || 'it restarts';
      return next?.ready && all.length === 1 ? '' : null;
    }, 1).catch((error: Error) => error.message);
    let after = broken ? { app: [broken], cluster: [] } : await look();
    // ArgoCD says Progressing for a moment after the pod is ready.
    for (let tries = 0; !broken && after.app.length + after.cluster.length && tries < 12; tries++) {
      await sleep(5);
      after = await look();
    }
    // An older image does not repair a node or Ceph.
    if (after.cluster.length) throw new Stop(`${tag} is pinned, but the cluster is not well: ${[...after.cluster, ...after.app].join('; ')}`, broken ? 4 : 2);
    if (after.app.length) {
      const what = after.app.join('; ');
      say(`${tag} is not healthy: ${what}`);
      const changed = (await counts().catch(() => null))?.migrations !== before.migrations;
      if (back || changed)
        throw new Stop(`${changed ? 'The database was migrated, so an older image cannot start. ' : ''}Nothing was taken back. The pod before it keeps answering if the new one never got ready. See "Roll back" in argocd/sea1/binventory/README.md.`, 4);
      await deploy(live, target, 'automatic').catch((error: Error) => {
        throw new Stop(`${tag} is not healthy. Automatic rollback stopped: ${error.message}`, 4);
      });
      throw new Stop(`Taken back to sha-${short(live)}. ${tag} was not healthy: ${what}`, 3);
    }
    say(`live after ${Math.round((now() - start) / 1000)} s, ${answered} of ${answered + missed} requests to /healthz answered on the way`);

    const log = (await app('logs', 'deployment/binventory', '--tail', '300')).split('\n').filter((line) => /error|fatal|unhandled/i.test(line));
    const then = await counts();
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
      const pins = open.filter(({ files }) => files.some(({ path }) => path === PIN));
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
    return all.length === 1 && all[0]!.image.includes(`:${tag}@`) ? git('rev-parse', '--verify', `${tag.slice(4)}^{commit}`) : null;
  }, 5);

  /** Rolls out an image that has this commit, unless one runs already. */
  async function release(wanted?: string) {
    const done = await tools.queue();
    try {
      for (;;) {
        let live = await running();
        await others(live);
        live = await running();
        const tip = await master();
        const goal = wanted ?? (await git('log', '-1', '--format=%H', tip, '--', ...INPUTS));
        if (await holds(live, goal)) {
          const wrong = await problems();
          if (wrong.length) throw new Stop(`sha-${short(live)} has it, but: ${wrong.join('; ')}`, 2);
          return say(`sha-${short(live)} is live and has ${short(goal)}`);
        }
        const carried = (await git('diff', '--name-only', live, goal, '--', ...INPUTS)).split('\n');
        if (!carried.some(inImage)) return say(`nothing in ${short(goal)} reaches the image, so sha-${short(live)} stays`);
        const wrong = await problems();
        if (wrong.length) throw new Stop(`Not now: ${wrong.join('; ')}. Nothing changed. Run it again when that is over.`);
        const steps = (await git('log', '--reverse', '--diff-filter=A', '--format=%H', `${live}..${tip}`, '--', `${APP}/migrations/postgres`)).split('\n').filter(Boolean);
        const first = steps[0];
        const target = first ? await tested(first, true) : await tested(goal);
        if (first && first !== target) {
          const later = await git('diff', '--name-only', first, target, '--', `${APP}/src`, 'aislop/frontend/src');
          say(`first build with migration ${short(first)} is sha-${short(target)}${later ? ', also carrying later src/ changes' : ''}`);
        }
        await deploy(target, live);
        if (options.dryRun) return;
      }
    } finally {
      done();
    }
  }

  async function status() {
    const [tip, wrong, all] = await Promise.all([master(), problems(), pods()]);
    const tag = tagIn(await pinOn(tip));
    const waiting = (await git('log', '--format=%h %s', `${tag.slice(4)}..${tip}`, '--', ...INPUTS)).split('\n').filter(Boolean);
    say(`live: ${all.map(({ image }) => image.split(':')[1]!.split('@')[0]).join(', ')}, pinned: ${tag}, ${wrong.length ? wrong.join('; ') : 'all well'}`);
    say(waiting.length ? `on master, not live:\n  ${waiting.slice(0, 12).join('\n  ')}` : 'everything on master is live');
    const open = await json<{ number: number; title: string; files: { path: string }[] }[]>('gh', ['pr', 'list', '-R', REPO, '--state', 'open', '-L', '60', '--json', 'number,title,files']);
    const mine = open.filter(({ files }) => files.some(({ path }) => belongs(path) || path === PIN));
    for (const { number, title, files } of mine) say(`open: #${number} ${title} (${files.slice(0, 4).map(({ path }) => path.replace(`${APP}/`, '')).join(', ')}${files.length > 4 ? ` and ${files.length - 4} more` : ''})`);
  }

  async function rollback(tag: string) {
    const done = await tools.queue();
    try {
      const live = await running();
      const target = await git('rev-parse', '--verify', `${tag.replace(/^sha-/, '')}^{commit}`);
      await deploy(target, live, 'manual');
    } finally {
      done();
    }
  }

  return { merge, release, status, rollback, problems, preflight };
}

const STATE = join(process.env['XDG_STATE_HOME'] || join(homedir(), '.local/state'), 'binventory-ship');
const HTTPS = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];

export function realTools(): { tools: Tools; close: () => void } {
  const root = resolve(import.meta.dirname, '../../..');
  const own = mkdtempSync(join(tmpdir(), 'binventory-ship-'));
  const env: NodeJS.ProcessEnv = { ...process.env, GH_PROMPT_DISABLED: '1' };
  const once = (program: string, args: string[], input?: string, cwd = root) =>
    new Promise<string>((done, fail) => {
      const child = execFile(program, args, { cwd, env, maxBuffer: 1 << 28, timeout: 180_000 }, (error, stdout, stderr) => (error ? fail(new Error(stderr || error.message)) : done(stdout)));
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
    digest: async (tag) => {
      const name = `${REPO}/binventory`;
      const { token } = (await (await fetch(`https://ghcr.io/token?scope=repository:${name}:pull`)).json()) as { token: string };
      const kinds = ['application/vnd.oci.image.index.v1+json', 'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json', 'application/vnd.docker.distribution.manifest.v2+json'];
      const response = await fetch(`https://ghcr.io/v2/${name}/manifests/${tag}`, { method: 'HEAD', headers: { authorization: `Bearer ${token}`, accept: kinds.join(', ') } });
      return response.ok ? response.headers.get('docker-content-digest') : null;
    },
    sleep: (seconds) => new Promise((done) => setTimeout(done, seconds * 1000)),
    now: Date.now,
    say: (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`),
    queue: async () => {
      // flock lets go when this process ends, however it ends.
      const child = spawn('flock', ['-x', join(STATE, 'lock'), 'sh', '-c', 'echo mine; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'inherit'] });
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
  const unknown = flags.find((flag) => !/^--(merge|detach|no-pictures|dry-run|help|for=\d+)$/.test(flag));
  if (unknown) throw new Stop(`Unknown: ${unknown}`);
  if (!what || flags.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  if (what === 'follow') return follow(more ?? '', Number(flags.find((flag) => flag.startsWith('--for='))?.slice(6) ?? 50));
  if (flags.includes('--detach')) {
    mkdirSync(STATE, { recursive: true, mode: 0o700 });
    const note = join(STATE, `${what}.pid`);
    if (existsSync(note) && !existsSync(join(STATE, `${what}.result`)) && isRunning(Number(readFileSync(note, 'utf8')))) {
      console.log(`runs already, read it with: node dev/ship.ts follow ${what}`);
      return 0;
    }
    rmSync(join(STATE, `${what}.result`), { force: true });
    const log = openSync(join(STATE, `${what}.log`), 'w', 0o600);
    const rest = args.filter((arg) => arg !== '--detach');
    const script = 'node "$@"; echo $? > "$RESULT"';
    const child = spawn('sh', ['-c', script, 'ship', import.meta.filename, ...rest], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, RESULT: join(STATE, `${what}.result`) } });
    child.unref();
    writeFileSync(note, String(child.pid));
    console.log(`started, read it with: node dev/ship.ts follow ${what}`);
    return 0;
  }
  const { tools, close } = realTools();
  try {
    const ship = createShip(tools, { dryRun: flags.includes('--dry-run'), noPictures: flags.includes('--no-pictures') });
    if (what === 'status') await ship.status();
    else if (what === 'preflight') await ship.preflight();
    else if (what === 'release') await ship.release();
    else if (what === 'rollback' && more) await ship.rollback(more);
    else if (/^#?\d+$/.test(what)) {
      const merged = await ship.merge(Number(what.replace('#', '')));
      if (merged && !flags.includes('--merge')) await ship.release(merged);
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
