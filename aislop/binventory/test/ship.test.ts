import { describe, expect, it } from 'vitest';
import { APP, createShip, objection, PIN, pinned, Stop, tagIn, type Options, type Tools } from '../dev/ship.js';

const DIGEST = `sha256:${'d'.repeat(64)}`;
const FIRST = '0001_init.sql';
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
function world(change: { log?: string; ceph?: string; cephAfter?: string; carried?: string; badPod?: string; checks?: string; files?: { filename: string; status: string }[] } = {}) {
  const commits: Commit[] = [{ id: 'a', subject: 'live already', migrations: [FIRST], pin: pin('a') }];
  const runs: Run[] = [];
  const did: string[] = [];
  const said: string[] = [];
  const pulls = new Map<string, { sha: string; body: string; merged: string; pin?: string }>();
  const heads = new Map<string, string>();
  const branches = new Map<string, string>();
  let live = 'a';
  let migrated = [FIRST];
  let clock = 0;
  let inQueue = 0;
  let rolled = false;

  const at = (id: string) => commits.findIndex((commit) => sha(commit.id) === id || id.startsWith(commit.id.repeat(7)));
  const tip = () => commits.at(-1)!;
  const land = (id: string, subject: string, migrations: string[] = [], conclusion = 'success') => {
    commits.push({ id, subject, migrations: [...tip().migrations, ...migrations], pin: tip().pin });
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
      spec: { containers: [{ image: `ghcr.io/nepeat/nepeat/binventory:${tag(letter)}@${DIGEST}` }] },
      status: { containerStatuses: [{ ready, restartCount: 0, state: ready ? {} : { waiting: { reason: 'CrashLoopBackOff' } } }] },
    });
    return { items: [pod(live, true), ...(wanted === live ? [] : [pod(wanted, false)])] };
  };

  const answers: [RegExp, (found: RegExpExecArray, args: string[]) => string | Promise<string>][] = [
    [/^git ls-remote/, () => `${sha(tip().id)}\trefs/heads/master`],
    [/^git fetch/, () => ''],
    [/^git merge-base --is-ancestor (\w+) (\w+)/, ([, older, newer]) => {
      if (at(older!) > at(newer!)) throw new Error('not in it');
      return '';
    }],
    [/^git rev-parse --verify (\w+)/, ([, short]) => sha(short![0]!)],
    [/^git show (\w+):/, ([, id]) => commits[at(id!)]!.pin],
    [/^git ls-tree --name-only (\w+)/, ([, id]) => commits[at(id!)]!.migrations.map((name) => `${APP}/migrations/postgres/${name}`).join('\n')],
    [/^git log .*--diff-filter=A .* (\w+)\.\.(\w+) /, ([, from, to]) =>
      commits.slice(at(from!) + 1, at(to!) + 1).filter(({ migrations }, n, all) => migrations.length > (all[n - 1] ?? commits[at(from!)]!).migrations.length).map(({ id }) => sha(id)).join('\n')],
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
      check_runs: ['YAML and JSON parse', 'Test in a browser', 'All tests passed'].map((name) => ({
        name, status: 'completed', conclusion: name === 'YAML and JSON parse' ? 'success' : (change.checks ?? 'success'), html_url: 'https://x/job/7',
      })),
    })],
    [/^gh run view --job/, () => 'Test\tstep\t2026-01-01T00:00:00.0Z FAIL  test/things.test.ts > counts\nTest\tstep\t2026-01-01T00:00:00.0Z noise'],
    [/^gh run list/, () => JSON.stringify(runs)],
    [/^gh run rerun (\d+)/, ([, id]) => {
      const run = runs.find(({ databaseId }) => databaseId === Number(id))!;
      Object.assign(run, { conclusion: 'success', attempt: 2 });
      return '';
    }],
    [/^gh pr list/, () => '[]'],
    [/^gh pr create .*--head (\S+)/, ([, branch]) => {
      const number = String(100 + pulls.size);
      pulls.set(number, { sha: heads.get(branch!)!, body: '', merged: '', pin: branches.get(branch!)! });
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
    [/^kubectl -n ceph/, () => (rolled ? change.cephAfter : change.ceph) ?? 'HEALTH_OK'],
    [/^kubectl -n argocd get/, () => 'Synced Healthy'],
    [/^kubectl -n argocd annotate/, () => ''],
    [/^kubectl .* get cluster/, () => '2/2'],
    [/^kubectl .* get pods/, () => JSON.stringify(pods())],
    [/^kubectl .* logs/, () => change.log ?? 'started'],
    [/^kubectl .* psql/, () => `10 20 ${migrated.length}\n`],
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
    visit: async () => 200,
    digest: async () => DIGEST,
    sleep: async (seconds) => void (clock += seconds * 1000),
    now: () => clock,
    say: (line) => void said.push(line),
    queue: async () => {
      inQueue++;
      return () => void inQueue--;
    },
    commit: async (_base, path, text, _message, branch) => {
      expect(path).toBe(PIN);
      const head = String(heads.size + 1).repeat(40);
      heads.set(branch, head);
      branches.set(branch, text);
      did.push(`pin ${tagIn(text)}`);
      return head;
    },
    dump: async () => {
      did.push('dump');
      return 100;
    },
  };
  pulls.set('7', { sha: sha('9'), body: '', merged: '' });
  return { tools, did, said, land, pulls, live: () => tag(live), waiting: () => inQueue, ship: (options?: Options) => createShip(tools, options) };
}

const stopOf = (work: Promise<unknown>) => work.then(() => null, (error: Stop) => error);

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
    const { ship, did, land, said } = world();
    land('b', 'mine');
    await ship({ dryRun: true }).release();
    expect(did).toEqual([]);
    expect(said.at(-1)).toContain(`would pin ${tag('b')}`);
  });
});

describe('a migration', () => {
  it('goes live alone after a dump, and the code that uses it next', async () => {
    const { ship, did, land, live } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    land('c', 'what uses them');
    await ship().release(sha('c'));
    expect(did.filter((line) => /dump|pin/.test(line))).toEqual(['dump', `pin ${tag('b')}`, `pin ${tag('c')}`]);
    expect(live()).toBe(tag('c'));
  });

  it('does not go live when its dump cannot be read', async () => {
    const { ship, tools, did, land, live, waiting } = world();
    land('b', 'tables for later', ['0002_later.sql']);
    tools.dump = () => Promise.reject(new Stop('The dump has 3 tables and the database 46, so nothing was changed'));
    expect(await stopOf(ship().release())).toMatchObject({ code: 1 });
    expect(did).toEqual([]);
    expect(live()).toBe(tag('a'));
    expect(waiting()).toBe(0);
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

describe('when something is wrong', () => {
  it('starts nothing while Ceph is not healthy', async () => {
    const { ship, did, land, waiting } = world({ ceph: 'HEALTH_WARN' });
    land('b', 'mine');
    expect(await stopOf(ship().release())).toMatchObject({ code: 1, message: expect.stringContaining('Ceph is HEALTH_WARN') });
    expect(did).toEqual([]);
    expect(waiting()).toBe(0);
  });

  it('goes back to the image before when the new one does not start', async () => {
    const { ship, did, land, live, waiting } = world({ badPod: tag('b') });
    land('b', 'broken');
    expect(await stopOf(ship().release())).toMatchObject({ code: 3, message: expect.stringContaining('CrashLoopBackOff') });
    expect(did.filter((line) => line.startsWith('pin'))).toEqual([`pin ${tag('b')}`, `pin ${tag('a')}`]);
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
