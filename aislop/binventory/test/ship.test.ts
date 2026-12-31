import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { additive, APP, createShip, objection, PIN, pinned, Stop, tagIn, type Options, type Tools } from '../dev/ship.js';

const DIGEST = `sha256:${'d'.repeat(64)}`;
const FIRST = '0001_init.sql';
const UID = '11111111-2222-3333-4444-555555555555';
const WAL = ['0000000100000000000000FF', '000000010000000100000000', '000000010000000100000001'];
const snapshot = (job: string) => `20260605T120000Z-${job}-abcde`;
const sha = (letter: string) => letter.repeat(40);
const tag = (letter: string) => `sha-${letter.repeat(7)}`;
const pin = (letter: string) => `images:\n  - name: ghcr.io/nepeat/nepeat/binventory\n    newTag: ${tag(letter)}@${DIGEST}\n`;

interface Commit {
  id: string;
  subject: string;
  migrations: string[];
  pin: string;
}
interface Run {
  databaseId: number;
  headSha: string;
  status: string;
  conclusion: string;
  attempt: number;
}

/** GitHub, the repository and sea1, as far as ship looks at them. Commits are single letters, the oldest first. */
function world(change: { papers?: boolean; log?: string; ceph?: string; cephAfter?: string; carried?: string; badPod?: string; checks?: string; files?: { filename: string; status: string }[] } = {}) {
  const papers = change.papers;
  const imageTag = (letter: string) => papers ? `sha-${sha(letter)}` : tag(letter);
  const commits: Commit[] = [{ id: 'a', subject: 'live already', migrations: [FIRST], pin: pin('a').replace(tag('a'), imageTag('a')) }];
  const runs: Run[] = [];
  const did: string[] = [];
  const said: string[] = [];
  const jobs: string[] = [];
  const pullChecks: string[] = [];
  const verified: string[][] = [];
  const pulls = new Map<string, { sha: string; body: string; merged: string; pin?: string }>();
  const heads = new Map<string, string>();
  const branches = new Map<string, string>();
  let live = 'a';
  let migrated = [FIRST];
  let clock = Date.UTC(2026, 5, 5, 12);
  let archivedAt = Infinity;
  let inQueue = 0;
  let rolled = false;

  const at = (id: string) => commits.findIndex((commit) => sha(commit.id) === id || id.startsWith(commit.id.repeat(7)));
  const tip = () => commits.at(-1)!;
  const land = (id: string, subject: string, migrations: string[] = [], conclusion: string | null = 'success') => {
    commits.push({ id, subject, migrations: [...tip().migrations, ...migrations], pin: tip().pin });
    if (conclusion === null) return;
    runs.unshift({ databaseId: commits.length, headSha: sha(id), status: 'completed', conclusion, attempt: 1 });
  };
  const roll = () => {
    const wanted = tagIn(tip().pin).slice(4, 5);
    const known = commits[at(sha(wanted))]!.migrations;
    if (migrated.some((name) => !known.includes(name))) return;
    if (tag(wanted) !== change.badPod) live = wanted;
    rolled = true;
  };
  const pods = () => {
    const wanted = tagIn(tip().pin).slice(4, 5);
    const pod = (letter: string, ready: boolean) => ({
      metadata: {},
      spec: { containers: [{ image: `ghcr.io/nepeat/nepeat/${papers ? 'papers' : 'binventory'}:${imageTag(letter)}@${DIGEST}` }] },
      status: { containerStatuses: [{ ready, restartCount: 0, state: ready ? {} : { waiting: { reason: 'CrashLoopBackOff' } } }] },
    });
    const items = [pod(live, true), ...(wanted === live ? [] : [pod(wanted, false)])];
    return { items: papers ? items.flatMap(item => ['api', 'reader', 'records', 'tagger'].map(part =>
      ({ ...item, metadata: { labels: { app: `papers-${part}` } } }))) : items };
  };

  const answers: [RegExp, (found: RegExpExecArray, args: string[]) => string | Promise<string>][] = [
    [/^git ls-remote/, () => `${sha(tip().id)}\trefs/heads/master`],
    [/^git fetch/, () => ''],
    [/^git merge-base --is-ancestor (\w+) (\w+)/, ([, older, newer]) => {
      if (at(older!) > at(newer!)) throw new Error('not in it');
      return '';
    }],
    [/^git rev-parse --verify (\w+)\^$/, ([, id]) => sha(commits[at(id!) - 1]!.id)],
    [/^git rev-parse --verify (\w+)/, ([, short]) => sha(short![0]!)],
    [/^git rev-list --count (\w+)\.\.(\w+)/, ([, from, to]) => String(at(to!) - at(from!))],
    [/^git show \w+:.*\/dev\/rollback-floor$/, () => sha('a')],
    [/^git show \w+:aislop\/ship\/papers-rollback-floor$/, () => sha('a')],
    [/^git show \w+:.*\/migrations\//, () => 'CREATE TABLE later (id bigint PRIMARY KEY);'],
    [/^git show (\w+):/, ([, id]) => commits[at(id!)]!.pin],
    [/^git diff --name-status --no-renames (\w+) (\w+)/, ([, from, to]) => commits[at(to!)]!.migrations
      .filter(name => !commits[at(from!)]!.migrations.includes(name)).map(name => `A\t${APP}/migrations/postgres/${name}`).join('\n')],
    [/^git ls-tree --name-only (\w+)/, ([, id]) => commits[at(id!)]!.migrations.map((name) => `${APP}/migrations/postgres/${name}`).join('\n')],
    [/^git log .*--diff-filter=A .* (\w+)\.\.(\w+) /, ([, from, to]) =>
      commits.slice(at(from!) + 1, at(to!) + 1).filter(({ migrations }, n, all) => migrations.length > (all[n - 1] ?? commits[at(from!)]!).migrations.length).map(({ id }) => sha(id)).join('\n')],
    [/^git log -1 --format=%H (\w+)\.\.(\w+)\^ /, ([, from, to]) => {
      const prior = commits.slice(at(from!) + 1, at(to!)).filter(({ subject }) => !subject.startsWith('pin')).at(-1);
      return prior ? sha(prior.id) : '';
    }],
    [/^git log -1 --format=%H (\w+)/, () => sha(commits.filter(({ subject }) => !subject.startsWith('pin')).at(-1)!.id)],
    [/^git log --format=%s (\w+)\.\.(\w+)/, ([, from, to]) => commits.slice(at(from!) + 1, at(to!) + 1).map(({ subject }) => subject).join('\n')],
    [/^git diff --name-only/, () => change.carried ?? `${APP}/src/server/app.ts`],
    [/^gh pr view (\d+)/, ([, number]) => {
      const pull = pulls.get(number!)!;
      return JSON.stringify({
        state: pull.merged ? 'MERGED' : 'OPEN', isDraft: false, headRefOid: pull.sha, baseRefName: 'master', title: 'x', body: pull.body,
        mergeCommit: pull.merged ? { oid: pull.merged } : null,
      });
    }],
    [/^gh api --paginate repos\/\S+\/files/, () => JSON.stringify(change.files ?? [{ filename: `${APP}/src/server/app.ts`, status: 'modified' }])],
    [/^gh api repos\/\S+\/commits\/(\S+)\/check-runs/, () => JSON.stringify({
      check_runs: ['YAML and JSON parse', 'Test in a browser', 'All tests passed', 'Lint, test and build', 'render'].map((name) => ({
        name, status: 'completed', conclusion: name === 'YAML and JSON parse' ? 'success' : (change.checks ?? 'success'), html_url: 'https://x/job/7',
      })).concat([
        { name: 'Binventory pictures (draw)', status: 'in_progress', conclusion: '', html_url: '' },
        { name: 'Binventory pictures (check)', status: 'completed', conclusion: 'failure', html_url: '' },
        { name: 'Papers pictures (check)', status: 'completed', conclusion: 'failure', html_url: '' },
        { name: 'pictures / Binventory pictures (publish)', status: 'completed', conclusion: 'cancelled', html_url: '' },
        { name: 'Choose pictures / Look for what aislop/binventory uses', status: 'completed', conclusion: 'cancelled', html_url: '' },
        { name: 'pictures / Papers pictures (draw)', status: 'in_progress', conclusion: '', html_url: '' },
        { name: 'pictures / stripes pictures (draw)', status: 'in_progress', conclusion: '', html_url: '' },
        { name: 'pictures / stripes pictures (publish)', status: 'completed', conclusion: 'cancelled', html_url: '' },
        { name: 'pictures / ${{ inputs.app }} pictures (check)', status: 'completed', conclusion: 'cancelled', html_url: '' },
      ]),
    })],
    [/^gh run view --job/, () => 'Test\tstep\t2026-01-01T00:00:00.0Z FAIL  test/things.test.ts > counts\nTest\tstep\t2026-01-01T00:00:00.0Z noise'],
    [/^gh run list/, () => JSON.stringify(runs)],
    [/^gh run rerun (\d+)/, ([, id]) => {
      const run = runs.find(({ databaseId }) => databaseId === Number(id))!;
      Object.assign(run, { conclusion: 'success', attempt: 2 });
      return '';
    }],
    [/^gh pr list/, () => '[]'],
    [/^gh pr create .*--head (\S+)/, ([, branch], args) => {
      const number = String(100 + pulls.size);
      pulls.set(number, { sha: heads.get(branch!)!, body: args.at(-1)!, merged: '', pin: branches.get(branch!)! });
      return `https://github.com/nepeat/nepeat/pull/${number}\n`;
    }],
    [/^gh pr close/, () => ''],
    [/^gh pr merge (\d+) .*--match-head-commit (\w+)/, ([, number, head]) => {
      const pull = pulls.get(number!)!;
      if (pull.sha !== head) throw new Error('Head branch was modified');
      if (pull.pin) {
        const id = 'uvwxyz'[pulls.size % 6]!;
        commits.push({ ...tip(), id, subject: `pin ${tagIn(pull.pin)}`, pin: pull.pin });
        pull.merged = sha(id);
        const wanted = commits[at(sha(tagIn(pull.pin).slice(4, 5)))]!;
        if (tag(wanted.id) !== change.badPod) migrated = [...new Set([...migrated, ...wanted.migrations])];
        roll();
      } else {
        land('e', 'the change');
        pull.merged = sha('e');
      }
      return '';
    }],
    [/^kubectl get nodes/, () => 'one Ready x\ntwo Ready x\nthree Ready x\n'],
    [/^kubectl .* create -f -$/, () => { pullChecks.push('create'); return ''; }],
    [/^kubectl .* get pods -l ship-pull=/, () => pullPods()],
    [/^kubectl .* delete jobs -l ship-pull=/, () => { pullChecks.push('delete'); return ''; }],
    [/^kubectl get .*api\/v2\/alerts/, () => '[]'],
    [/psql papers .*paper_rereads/s, () => '0'],
    [/^bash aislop\/ship\/smoke\/check.sh /, (_, args) => {
      did.push(`smoke ${args[1]}`);
      return 'passed';
    }],
    [/^kubectl .* psql papers .*redaction_rules/s, () => `10|20|${migrated.length}|${'a'.repeat(32)}|${'b'.repeat(32)}|${'c'.repeat(32)}|10|10|20|30|40`],
    [/^kubectl -n ceph/, () => (rolled ? change.cephAfter : change.ceph) ?? 'HEALTH_OK'],
    [/^kubectl -n argocd get/, () => 'Synced Healthy'],
    [/^kubectl -n argocd annotate/, () => ''],
    [/^kubectl .* get cluster/, () => '2/2'],
    [/^kubectl .* get deploy\/binventory-wal/, () => '2 2 1 1 1'],
    [/^kubectl .* exec deploy\/binventory-wal .* -- cat \/spool\/.last \/status\/metrics/, () =>
      `${clock >= archivedAt ? WAL[2] : WAL[0]}.gz\nbinventory_wal_archived_timestamp_seconds ${clock / 1000}\n`],
    [/^kubectl .* create job ((?:binventory|papers)-ship-[a-f0-9]{32}) --from=cronjob\/(?:binventory|papers)-base /, ([, name]) => {
      did.push('base');
      jobs.push(name!);
      return UID;
    }],
    [/^kubectl .* get job (\S+) -o json/, ([, name]) => JSON.stringify({
      metadata: { uid: name === jobs.at(-1) ? UID : 'wrong' }, status: { succeeded: 1, conditions: [{ type: 'Complete', status: 'True' }] },
    })],
    [/^kubectl .* get pods -l batch.kubernetes.io\/controller-uid=(\S+) --field-selector=status.phase=Succeeded -o name/,
      ([, uid]) => uid === UID ? `pod/${jobs.at(-1)}-abcde\n` : ''],
    [/^kubectl .* exec deploy\/(?:binventory|papers)-wal .* -- sh -c/, (_, args) => {
      const [kind, name, ...segments] = args.slice(args.indexOf('ship') + 1);
      did.push(`verify ${kind}`);
      if (kind === 'base' && name === `${jobs.at(-1)}-abcde`) return `${snapshot(jobs.at(-1)!)} ${WAL[0]}\n`;
      if (kind !== 'wal' || name !== jobs.at(-1) || clock < archivedAt) throw new Error('Unexpected verification');
      verified.push(segments);
      return segments.at(-1)!;
    }],
    [/^kubectl .* get pods/, () => JSON.stringify(pods())],
    [/^kubectl .* logs/, () => change.log ?? 'started'],
    [/^kubectl .* psql .*pg_current_wal_insert_lsn/, () => WAL[2]!],
    [/^kubectl .* psql .*pg_create_restore_point\('([^']+)'\).*pg_switch_wal/, ([, point]) => {
      if (point !== jobs.at(-1)) throw new Error('Wrong restore point');
      did.push('mark');
      archivedAt = clock + 4000;
      return `${WAL[2]}\nt\n`;
    }],
    [/^kubectl .* psql .*SET default_transaction_read_only = on .*SET search_path = binventory, public .*FROM things.*FROM events.*FROM migrations/, () => `10 20 ${migrated.length}\n`],
  ];

  const tools: Tools = {
    run: async (program, args) => {
      const line = [program, ...args].join(' ');
      for (const [pattern, answer] of answers) {
        const found = pattern.exec(line);
        if (!found) continue;
        if (/merge|create|rerun|close/.test(args[1] ?? '')) did.push(args.slice(1, 3).join(' '));
        return answer(found, args);
      }
      throw new Error(`Not in this world: ${line}`);
    },
    visit: async url => papers && !url.endsWith('/healthz') ? 401 : 200,
    digest: async () => DIGEST,
    sleep: async (seconds) => void (clock += seconds * 1000),
    now: () => clock,
    say: (line) => void said.push(line),
    queue: async () => {
      inQueue++;
      return () => void inQueue--;
    },
    commit: async (_base, path, text, _message, branch) => {
      expect(path).toBe(papers ? 'argocd/sea1/papers/kustomization.yaml' : PIN);
      const head = String(heads.size + 1).repeat(40);
      heads.set(branch, head);
      branches.set(branch, text);
      did.push(`pin ${tagIn(text)}`);
      return head;
    },
  };
  pulls.set('7', { sha: sha('9'), body: '', merged: '' });
  return { tools, did, said, jobs, pullChecks, verified, answers, land, pulls, live: () => tag(live), waiting: () => inQueue, ship: (options?: Options) => createShip(tools, { papers, ...options }) };
}

const stopOf = (work: Promise<unknown>) => work.then(() => null, (error: Stop) => error);

function pullPods(reason = '') {
  return JSON.stringify({ items: ['one', 'two', 'three'].map(nodeName => ({
    spec: { nodeName },
    status: reason && nodeName === 'two'
      ? { phase: 'Pending', containerStatuses: [{ state: { waiting: { reason } } }] }
      : { phase: 'Succeeded' },
  })) });
}

describe('pulling the candidate on sea1', () => {
  it('retries a stalled registry on release and manual rollback but only warms a new release', async () => {
    const { ship, land, tools, pullChecks, live } = world();
    land('b', 'new image');
    let attempts = 0;
    tools.digest = async () => {
      if (++attempts % 2) throw new Error('request timed out');
      return DIGEST;
    };
    await ship().release();
    await ship().rollback(tag('a'));
    expect(live()).toBe(tag('a'));
    expect(attempts).toBe(4);
    expect(pullChecks).toEqual(['create', 'delete']);
  });

  it('reports a bounded failure when the registry never answers', async () => {
    const { ship, land, tools, pullChecks, did } = world();
    land('b', 'new image');
    tools.digest = async () => { throw new Error('timeout'); };
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: `Waited 2 minutes for ${tag('b')} in the registry` });
    expect(pullChecks).toEqual([]);
    expect(did).toEqual([]);
  });

  it.each([false, true])('waits outside the lock for every node to pull the exact digest (papers: %s)', async papers => {
    const { ship, land, tools, did, waiting, said, pullChecks } = world({ papers, carried: papers ? 'aislop/papers/web/src/main.ts' : undefined });
    land('b', 'new image');
    const run = tools.run;
    const app = papers ? 'papers' : 'binventory';
    const target = papers ? `sha-${sha('b')}` : tag('b');
    let polls = 0;
    tools.run = async (program, args, input) => {
      if (args.includes('-f') && args.includes('create')) {
        const { items } = JSON.parse(input!);
        expect(items.map((job: typeof items[number]) => job.spec.template.spec.nodeSelector['kubernetes.io/hostname'])).toEqual(['one', 'two', 'three']);
        for (const job of items) expect(job.spec.template.spec).toMatchObject({
          automountServiceAccountToken: false,
          containers: [{ image: `ghcr.io/nepeat/nepeat/${app}:${target}@${DIGEST}`, command: ['/bin/true'], imagePullPolicy: 'Always' }],
        });
      }
      if (args.some(arg => arg.startsWith('ship-pull='))) {
        expect(waiting()).toBe(0);
        expect(did).toEqual([]);
        if (args.includes('get')) return pullPods(['ErrImagePull', 'ImagePullBackOff', ''][polls++]);
      }
      return run(program, args, input);
    };
    await ship().release();
    expect(polls).toBe(3);
    expect(pullChecks).toEqual(['create', 'delete']);
    expect(said.join('\n')).toContain('ErrImagePull');
    expect(did).toContain(`pin ${target}`);
  });

  it('stops before making a pin when the manifest exists but a node cannot fetch a blob', async () => {
    const { ship, land, tools, answers, did, live, pullChecks } = world();
    land('b', 'unreadable');
    const start = tools.now();
    answers.unshift([/get pods -l ship-pull=/, () => pullPods('ImagePullBackOff')]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringMatching(/sha-bbbbbbb.*two.*ImagePullBackOff/) });
    expect(tools.now() - start).toBeLessThan(16 * 60_000);
    expect(pullChecks).toEqual(['create', 'delete']);
    expect(did).toEqual([]);
    expect(live()).toBe(tag('a'));
  });
});

describe('papers on sea1', () => {
  const change = { papers: true, carried: 'aislop/papers/web/src/client/app.tsx' };

  it('checks the exact digest before pinning it and verifies all four services', async () => {
    const { ship, did, land, said } = world(change);
    land('b', 'new pages');
    await ship().release();
    expect(did.slice(0, 4)).toEqual([`smoke ghcr.io/nepeat/nepeat/papers:sha-${sha('b')}@${DIGEST}`, 'base', 'verify base', `pin sha-${sha('b')}`]);
    expect(said.join('\n')).toContain('all four services ready');
  });

  it('does not pin when a browser assertion fails', async () => {
    const { ship, did, answers, land } = world(change);
    land('b', 'new pages');
    answers.unshift([/^bash /, () => { throw new Stop('cover missing'); }]);
    expect(await stopOf(ship().release())).toMatchObject({ message: 'cover missing' });
    expect(did).toEqual([]);
  });

  it('closes the pin without interrupting an unfinished reading', async () => {
    const { ship, did, answers, land } = world(change);
    land('b', 'new pages');
    answers.unshift([/psql papers .*paper_rereads/s, () => '1']);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('paper jobs') });
    expect(did.at(-1)).toBe('close 101');
  });

  it('drains active jobs but skips given-up jobs and expired rereads', async () => {
    const { ship, answers, land } = world(change);
    land('b', 'new pages');
    let polls = 0;
    answers.unshift([/psql papers .*paper_rereads/s, (_, args) => {
      expect(args.at(-1)).toContain('NOT given_up OR taken_until > now()');
      expect(args.at(-1)).toContain("started_at >= now() - interval '7 minutes'");
      return ++polls > 1 ? '0' : '1';
    }]);
    await ship().release();
    expect(polls).toBe(2);
  });

  it('checks existing records without counting a concurrent upload as loss', async () => {
    const { ship, answers, land, live } = world(change);
    land('b', 'new pages');
    answers.unshift([/psql papers .*redaction_rules/s, (_, args) => {
      const added = live() === tag('b');
      if (added) expect(args.at(-1)).toContain('FROM papers WHERE id <= 10');
      return `10|20|1|${'a'.repeat(32)}|${'b'.repeat(32)}|${'c'.repeat(32)}|10|${added ? 11 : 10}|20|30|40`;
    }]);
    await ship().release();
    expect(live()).toBe(tag('b'));
  });

  it('does not use a failed web run even if its image build passed', async () => {
    const { ship, did, answers, land } = world(change);
    land('b', 'new pages');
    answers.unshift([/gh run list .*papers-web.yml/, () => JSON.stringify([{ headSha: sha('b'), status: 'completed', conclusion: 'failure' }])]);
    expect(await stopOf(ship().release())).toMatchObject({ message: expect.stringContaining('Papers web failed') });
    expect(did).toEqual([]);
  });

  it.each(['logs', 'alert', 'changed settings', 'signed-out access'])('returns to the prior digest after %s', async failure => {
    const { ship, tools, did, answers, live, land } = world(change);
    land('b', 'new pages');
    const bad = () => live() === tag('b');
    if (failure === 'logs') answers.unshift([/logs deployment\/papers-reader/, () => bad() ? 'ERROR' : 'ready']);
    if (failure === 'alert') answers.unshift([/api\/v2\/alerts/, () => bad() ? '[{"labels":{"alertname":"PapersJobsGivenUp"}}]' : '[]']);
    if (failure === 'signed-out access') tools.visit = async url => bad() || url.endsWith('/healthz') ? 200 : 401;
    if (failure === 'changed settings') answers.unshift([/psql papers .*redaction_rules/s, () => `10|20|1|${'a'.repeat(32)}|${'b'.repeat(32)}|${(did.includes('merge 101') ? 'd' : 'c').repeat(32)}|10|10|20|30|40`]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 3 });
    expect(live()).toBe(tag('a'));
    expect(did.filter(line => line.startsWith('pin'))).toEqual([`pin sha-${sha('b')}`, `pin sha-${sha('a')}`]);
  });
});

describe('what may not be merged', () => {
  const file = (filename: string, status = 'modified') => ({ filename: `${APP}/${filename}`, status });

  it('is a migration that was changed, or that comes with the code that uses it', () => {
    expect(objection([file('migrations/postgres/0001_init.sql')], '')).toContain('released already');
    expect(objection([file('migrations/postgres/0099_new.sql', 'added'), file('src/server/app.ts')], '')).toContain('migration alone');
    expect(objection([file('migrations/postgres/0099_new.sql', 'added'), file('test/database.test.ts')], '')).toBeNull();
  });

  it('is a change of the interface without a picture', () => {
    const files = [file('src/client/ui.tsx')];
    expect(objection(files, 'Bigger buttons')).toContain('picture');
    expect(objection(files, '| ![before](https://example.com/1.png) |')).toBeNull();
    expect(objection(files, 'Only a refactoring', true)).toBeNull();
    expect(objection([file('src/server/app.ts')], '')).toBeNull();
  });

  it('is a pin that comes with a change of the app', () => {
    expect(objection([file('src/server/app.ts'), { filename: PIN, status: 'modified' }], '')).toContain('ship makes it');
    expect(objection([{ filename: PIN, status: 'modified' }], '')).toBeNull();
  });
});

it('replaces only the image in the kustomization', () => {
  expect(pinned(pin('a'), tag('b'), DIGEST)).toBe(pin('b'));
  expect(() => pinned('resources: []\n', tag('b'), DIGEST)).toThrow(Stop);
});

describe('from a pull request to sea1', () => {
  it.each(['aislop/frontend/src/ui.tsx', 'aislop/pnpm-lock.yaml', 'aislop/package.json', 'aislop/pnpm-workspace.yaml'])('includes %s in the image', async (filename) => {
    const { ship, did } = world({ files: [{ filename, status: 'modified' }], carried: filename });
    const commit = await ship().merge(7);
    expect(commit).not.toBeNull();
    await ship().release(commit!);
    expect(did).toContain(`pin ${tag('e')}`);
  });

  it('does not require a manual image for automatic pictures or wait on their jobs', async () => {
    const { ship, did } = world({ files: [{ filename: `${APP}/src/client/ui.tsx`, status: 'modified' }] });
    await ship().merge(7);
    expect(did).toEqual(['merge 7']);
  });

  it('still stops on a cancelled job that is not an advisory picture step', async () => {
    const { ship, did, answers } = world();
    const name = 'pictures / Binventory pictures (test)';
    answers.unshift([/\/check-runs/, () => JSON.stringify({
      check_runs: [{ name, status: 'completed', conclusion: 'cancelled', html_url: 'https://x/job/7' }],
    })]);
    expect(await stopOf(ship().merge(7))).toMatchObject({ message: expect.stringContaining(`Failed: ${name}`) });
    expect(did).toEqual([]);
  });

  it('merges the checked commit, pins its image and checks it', async () => {
    const { ship, did, said, live, waiting } = world();
    const { merge, release } = ship();
    await release((await merge(7))!);
    expect(did).toEqual(['merge 7', `pin ${tag('e')}`, 'create -R', 'merge 101']);
    expect(live()).toBe(tag('e'));
    expect(said.at(-1)).toContain('is live');
    expect(waiting()).toBe(0);
  });

  it('says which test failed, and merges nothing', async () => {
    const { ship, did } = world({ checks: 'failure' });
    const stop = await stopOf(ship().merge(7));
    expect(stop).toMatchObject({ code: 1, message: expect.stringContaining('FAIL  test/things.test.ts > counts') });
    expect(stop!.message).not.toContain('noise');
    expect(did).toEqual([]);
  });

  it('does nothing when another rollout already brought the change', async () => {
    const { ship, did, live } = world();
    await ship().release(sha('a'));
    expect(did).toEqual([]);
    expect(live()).toBe(tag('a'));
  });

  it('takes the newest image, with what others have merged', async () => {
    const { ship, did, land } = world();
    land('b', 'mine');
    land('c', 'theirs');
    await ship().release(sha('b'));
    expect(did[0]).toBe(`pin ${tag('c')}`);
  });

  it('builds once more what a later merge cancelled', async () => {
    const { ship, did, land } = world();
    land('b', 'mine', [], 'cancelled');
    await ship().release(sha('b'));
    expect(did.slice(0, 2)).toEqual(['rerun 2', `pin ${tag('b')}`]);
  });

  it('rolls nothing out for a change that is not in the image', async () => {
    const { ship, did, said } = world({
      carried: `${APP}/test/things.test.ts\n${APP}/dev/ship.ts`, files: [{ filename: `${APP}/test/things.test.ts`, status: 'modified' }],
    });
    expect(await ship().merge(7)).toBeNull();
    await ship().release();
    expect(did).toEqual(['merge 7']);
    expect(said.at(-1)).toContain('stays');
  });

  it('changes nothing in a dry run', async () => {
    const { ship, did, land, said, pullChecks } = world();
    land('b', 'mine');
    await ship({ dryRun: true }).release();
    expect(pullChecks).toEqual([]);
    expect(did).toEqual([]);
    expect(said.at(-1)).toContain(`would pin ${tag('b')}`);
  });
});

describe('the rollback floor on master', () => {
  it('keeps a required change even when the migrations are identical', async () => {
    const { ship, land, answers, did, live } = world();
    land('b', 'required change');
    land('c', 'next');
    await ship().release();
    answers.unshift([/\/dev\/rollback-floor$/, () => sha('b')]);
    did.length = 0;
    expect(await stopOf(ship().rollback(tag('a')))).toMatchObject({ code: 1, message: expect.stringContaining(tag('b')) });
    expect(did).toEqual([]);
    await ship().rollback(tag('b'));
    expect(live()).toBe(tag('b'));
  });

  it('checks again before merging the pin', async () => {
    const { ship, land, answers, did, live } = world();
    land('b', 'new floor');
    await ship().release();
    answers.unshift([/\/dev\/rollback-floor$/, () => did.includes(`pin ${tag('a')}`) ? sha('b') : sha('a')]);
    expect(await stopOf(ship().rollback(tag('a')))).toMatchObject({ code: 1, message: expect.stringContaining('pin is closed') });
    expect(live()).toBe(tag('b'));
  });

  it.each(['', 'wrong', sha('b')])('stops instead of automatically crossing an unverified or newer floor: %s', async (floor) => {
    const { ship, land, answers, did } = world({ badPod: tag('b') });
    land('b', 'new floor');
    answers.unshift([/\/dev\/rollback-floor$/, () => floor]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 4, message: expect.stringContaining('Automatic rollback stopped') });
    expect(did).not.toContain(`pin ${tag('a')}`);
  });
});

describe('a migration', () => {
  it.each(['ALTER TABLE things ADD COLUMN label text;', 'CREATE TABLE later (id bigint); CREATE INDEX by_id ON later (id);'])('allows %s', sql => {
    expect(additive(sql)).toBe(true);
  });

  it.each(['', 'UPDATE things SET label = NULL', 'DROP TABLE things;', 'CREATE UNIQUE INDEX by_name ON things (name);', 'ALTER TABLE things ADD COLUMN name text, DROP COLUMN label;',
    'CREATE TABLE later AS SELECT * FROM things;', 'CREATE TABLE later (id bigint); DELETE FROM things;', 'DO $$ BEGIN NULL; END $$;'])('asks before deploying %s', async sql => {
    const { ship, answers, did, land } = world();
    land('b', 'change data', ['0002_change.sql']);
    answers.unshift([/^git show \w+:.*\/migrations\//, () => sql]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('Captain') });
    expect(did).toEqual([]);
  });

  it('uses the first push containing the migration even when a test fix was pushed with it', async () => {
    const { ship, did, land, said, answers } = world();
    answers.unshift([/^git diff --name-only .* -- .*\/src /, () => '']);
    land('b', 'tables for later', ['0002_later.sql'], null);
    land('c', 'fix the test');
    land('d', 'use the tables');
    await ship().release();
    expect(did.slice(0, 5)).toEqual(['base', 'verify base', 'mark', 'verify wal', `pin ${tag('c')}`]);
    expect(did.filter(line => line.startsWith('pin '))).toEqual([`pin ${tag('c')}`, `pin ${tag('d')}`]);
    expect(said.join('\n')).not.toContain('later src/');
  });

  it('retries the oldest build instead of skipping to a green one and reports bundled changes', async () => {
    const { ship, did, land, said } = world();
    land('b', 'first migration', ['0002_later.sql'], null);
    land('c', 'another migration and code', ['0003_next.sql'], 'failure');
    land('d', 'newer code');
    await ship().release();
    expect(did[0]).toBe('rerun 3');
    expect(did.filter(line => line.startsWith('pin '))).toEqual([`pin ${tag('c')}`, `pin ${tag('d')}`]);
    expect(said.join('\n')).toContain('later src/');
    expect(said.join('\n')).toContain('0003_next.sql');
  });

  it('goes live alone after a fresh base and continuous WAL, and the code that uses it next', async () => {
    const { ship, did, land, live, said, jobs, verified, pulls } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    land('c', 'what uses them');
    await ship().release(sha('c'));
    expect(did.slice(0, 5)).toEqual(['base', 'verify base', 'mark', 'verify wal', `pin ${tag('b')}`]);
    expect(verified).toEqual([WAL]);
    expect(said.join('\n')).toContain(`./open-recovery db ${snapshot(jobs[0]!)}`);
    expect(pulls.get('101')!.body).toContain('pre-migration restore point');
    expect(pulls.get('101')!.body).not.toContain(jobs[0]!);
    expect(did.filter((line) => /pin/.test(line))).toEqual([`pin ${tag('b')}`, `pin ${tag('c')}`]);
    expect(live()).toBe(tag('c'));
  });

  it('can also make distinct restore points without any rollout', async () => {
    const { ship, jobs, did } = world();
    await ship().preflight();
    await ship().preflight();
    expect(new Set(jobs).size).toBe(2);
    expect(did).toEqual(['base', 'verify base', 'mark', 'verify wal', 'base', 'verify base', 'mark', 'verify wal']);
  });

  it('does not create a Job or mark the database in a dry run', async () => {
    const { ship, land, did, said } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    await ship({ dryRun: true }).release();
    await ship({ dryRun: true }).preflight();
    expect(said[0]).toContain('verified restore point');
    expect(did).toEqual([]);
  });

  it.each([
    ['an unavailable receiver', /get deploy\/binventory-wal/, '2 2 1 1 0'],
    ['a disconnected stream', /pg_current_wal_insert_lsn/, ''],
    ['stale WAL', /cat \/spool\/.last/, `${WAL[0]}.gz\nbinventory_wal_archived_timestamp_seconds 123`],
    ['a missing archive metric', /cat \/spool\/.last/, ''],
    ['a Job creation error', /create job /, null],
    ['a failed Job', /get job /, JSON.stringify({ metadata: { uid: UID }, status: { conditions: [{ type: 'Failed', status: 'True' }] } })],
    ['a replaced Job', /get job /, JSON.stringify({ metadata: { uid: 'other' }, status: { succeeded: 1, conditions: [{ type: 'Complete', status: 'True' }] } })],
    ['a Job that never completes', /get job /, JSON.stringify({ metadata: { uid: UID }, status: { succeeded: 1 } })],
    ['an unrelated pod', /controller-uid=/, 'pod/other-abcde'],
    ['an unreadable base', /ship base /, null],
    ['an unrelated completion marker', /ship base /, `20260605T120000Z-other ${WAL[0]}`],
    ['a failed WAL switch', /pg_create_restore_point/, `${WAL[2]}\nf`],
    ['a timeline change', /pg_create_restore_point/, '000000020000000100000001\nt'],
    ['an archive that never catches up', /cat \/spool\/.last/, `${WAL[0]}.gz\nbinventory_wal_archived_timestamp_seconds ${Date.UTC(2026, 5, 5, 12) / 1000}`],
    ['a gap in the remote archive', /ship wal /, null],
    ['a missing WAL verification receipt', /ship wal /, ''],
  ] as const)('does not go live with %s', async (_, pattern, answer) => {
    const { ship, answers, did, land, live, waiting, said } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    answers.unshift([pattern, () => {
      if (answer === null) throw new Error('private details');
      return answer;
    }]);
    const stop = await stopOf(ship().release());
    expect(stop).toMatchObject({ code: 1, message: expect.stringContaining('No image was pinned') });
    expect([...said, stop!.message].join('\n')).not.toContain('private details');
    expect(did.some((line) => line.startsWith('pin'))).toBe(false);
    expect(live()).toBe(tag('a'));
    expect(waiting()).toBe(0);
  });

  it('closes the pin if streaming stops while the pin checks run', async () => {
    const { ship, land, answers, did, live } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    answers.unshift([/get deploy\/binventory-wal/, () => did.includes('create -R') ? '2 2 1 1 0' : '2 2 1 1 1']);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('WAL stream') });
    expect(did.at(-1)).toBe('close 101');
    expect(live()).toBe(tag('a'));
  });

  it('cannot be undone with an older image', async () => {
    const { ship, did, land } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    await ship().release();
    did.length = 0;
    expect(await stopOf(ship().rollback(tag('a')))).toMatchObject({ code: 1, message: expect.stringContaining('0002_later.sql') });
    expect(did).toEqual([]);
  });
});

describe('read-back checks in the archive pod', () => {
  const script = readFileSync('dev/ship-archive.sh', 'utf8');
  const job = `binventory-ship-${'a'.repeat(32)}`;
  const run = (...args: string[]) => spawnSync('bash', ['-c', `
    rclone() {
      case "$2" in
        -R) printf '%s\\n' '${snapshot(job)}/complete' ;;
        */complete) sha256sum base.tar.gz ;;
        */base.tar.gz) cat base.tar.gz; if [ "$corrupt" = yes ]; then printf changed; fi ;;
        *000000FF.gz) head -c 16777216 /dev/zero | gzip -1 ;;
        *00000000.gz) printf 'short' | gzip ;;
        *00000001.gz) { printf 'restore-point'; head -c 16777203 /dev/zero; } | gzip -1 ;;
        *) return 1 ;;
      esac
    }
    if [ "$1" = base ]; then
      work=$(mktemp -d) || exit 1
      trap 'rm -rf "$work"' EXIT
      cd "$work" || exit 1
      printf '%s\\n' 'START WAL LOCATION: 0/FF000028 (file ${WAL[0]})' > backup_label
      tar -czf base.tar.gz ./backup_label
      corrupt=$3
    fi
    ${script}`, 'ship', ...args], { encoding: 'utf8' });

  it('reads the first WAL from the exact base and rejects a mismatch with its completion marker', () => {
    expect(run('base', `${job}-abcde`, 'no')).toMatchObject({ status: 0, stdout: `${snapshot(job)} ${WAL[0]}\n` });
    expect(run('base', `${job}-abcde`, 'yes').status).not.toBe(0);
    expect(run('base', `${job}-other`, 'no').status).not.toBe(0);
  });

  it('requires complete segments as well as the named marker in the final one', () => {
    expect(run('wal', 'restore-point', WAL[2]!)).toMatchObject({ status: 0, stdout: `${WAL[2]}\n` });
    expect(run('wal', 'restore-point', ...WAL).status).not.toBe(0);
    expect(run('wal', 'different-point', WAL[2]!).status).not.toBe(0);
  });
});

describe('when something is wrong', () => {
  it('waits for the next run of a job that made ArgoCD say Degraded', async () => {
    const { ship, tools, answers, land, live } = world();
    const start = tools.now();
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => `Synced ${tools.now() - start < 290_000 ? 'Degraded' : tools.now() - start < 300_000 ? 'Progressing' : 'Healthy'}`]);
    await ship().release();
    expect(live()).toBe(tag('b'));
  });

  it('does not take a new image back for a job that fails once after it', async () => {
    const { ship, tools, answers, did, land, live } = world();
    let since = 0;
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => {
      if (live() === tag('b')) since ||= tools.now();
      return `Synced ${since && tools.now() - since < 300_000 ? (tools.now() - since < 290_000 ? 'Degraded' : 'Progressing') : 'Healthy'}`;
    }]);
    await ship().release();
    expect(did.filter((line) => line.startsWith('pin'))).toEqual([`pin ${tag('b')}`]);
  });

  it('still takes the migration first when it lands during the wait', async () => {
    const { ship, tools, answers, did, land } = world();
    const start = tools.now();
    let landed = false;
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => {
      if (tools.now() - start < 60_000) return 'Synced Degraded';
      if (!landed) {
        landed = true;
        land('c', 'tables for later', ['0002_later.sql']);
        land('d', 'use the tables');
      }
      return 'Synced Healthy';
    }]);
    await ship().release();
    expect(did.filter((line) => line.startsWith('pin'))).toEqual([`pin ${tag('b')}`, `pin ${tag('c')}`, `pin ${tag('d')}`]);
  });

  it('gives a verdict when it cannot look any more after the pin', async () => {
    const { ship, answers, land, live } = world();
    let looks = 0;
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => {
      if (live() !== tag('b')) return 'Synced Healthy';
      if (++looks > 13) throw new Error('no answer');
      return 'Synced Degraded';
    }]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 3 });
    expect(live()).toBe(tag('a'));
  });

  it('closes the pin when it cannot look before merging it', async () => {
    const { ship, answers, did, land, live } = world();
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => {
      if (did.includes('create -R')) throw new Error('no answer');
      return 'Synced Healthy';
    }]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1 });
    expect(did.at(-1)).toBe('close 101');
    expect(live()).toBe(tag('a'));
  });

  it('starts nothing while ArgoCD stays Degraded', async () => {
    const { ship, answers, did, land } = world();
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => 'Synced Degraded']);
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('Synced Degraded') });
    expect(did).toEqual([]);
  });

  it('takes a new image back when ArgoCD stays Degraded after it', async () => {
    const { ship, answers, land, live } = world();
    land('b', 'mine');
    answers.unshift([/^kubectl -n argocd get/, () => `Synced ${live() === tag('b') ? 'Degraded' : 'Healthy'}`]);
    expect(await stopOf(ship().release())).toMatchObject({ code: 3 });
    expect(live()).toBe(tag('a'));
  });

  it('starts nothing while Ceph is not healthy', async () => {
    const { ship, did, land, waiting } = world({ ceph: 'HEALTH_WARN' });
    land('b', 'mine');
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('Ceph is HEALTH_WARN') });
    expect(did).toEqual([]);
    expect(waiting()).toBe(0);
  });

  it('goes back to the image before when the new one does not start', async () => {
    const { ship, did, land, live, waiting, pullChecks } = world({ badPod: tag('b') });
    land('b', 'broken');
    expect(await stopOf(ship().release())).toMatchObject({ code: 3, message: expect.stringContaining('CrashLoopBackOff') });
    expect(did.filter((line) => line.startsWith('pin'))).toEqual([`pin ${tag('b')}`, `pin ${tag('a')}`]);
    expect(pullChecks).toEqual(['create', 'delete']);
    expect(live()).toBe(tag('a'));
    expect(waiting()).toBe(0);
  });

  it('keeps a healthy image when only the cluster is not well afterwards', async () => {
    const { ship, did, land, live } = world({ cephAfter: 'HEALTH_WARN' });
    land('b', 'mine');
    expect(await stopOf(ship().release())).toMatchObject({ code: 2, message: expect.stringContaining('Ceph is HEALTH_WARN') });
    expect(did.filter((line) => line.startsWith('pin'))).toEqual([`pin ${tag('b')}`]);
    expect(live()).toBe(tag('b'));
  });

  it('reports an error in the log of the new image', async () => {
    const { ship, land, live } = world({ log: 'started\nError: no such table' });
    land('b', 'mine');
    expect(await stopOf(ship().release())).toMatchObject({ code: 2, message: expect.stringContaining('no such table') });
    expect(live()).toBe(tag('b'));
  });
});
