import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveWorktree, startProject } from '../dist/projects.js';
import { observedProjectModel, selectProjectModel, workerAssignment } from '../dist/project-models.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Watches } from '../dist/watches.js';
import { DatabaseSync } from 'node:sqlite';

const unrestricted = { launchSelection: () => ({}), claimInitialLaunch: () => true, packSession() {}, pack: () => [], launches: id => [id],
  context: () => ({ focus: null }) };
const project = {operationId: '1796000000000-' + 'a'.repeat(32), agent: 'claude', title: 'Import tools',
  brief: 'Build the CSV importer with tests.', worktree: 'path:/srv/archive'};

test('launch carries the brief and stable retry ID; missing delivery confirmation survives a naming failure', async () => {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[1] === 'list') return {agents:[{paneKey:'tab:leaf',orcaSessionId:'new'}]};
    if (args[1] === 'show') throw new Error('not visible yet');
    return { outcome: {kind: 'terminal', paneKey: 'tab:leaf', handle: 'term_new'}, prompt: {outcome:'unconfirmed'} };
  };
  const result = await startProject(project, {...unrestricted, active: () => false, launchReceipt: () => undefined}, run);
  assert.ok(commands[0].at(-1).startsWith(project.brief + '\n\nVoice progress:'));
  assert.deepEqual(commands, [
    ['agent','launch','--agent','claude','--surface','chat','--retry-launch',project.operationId,
      '--worktree','path:/srv/archive','--prompt',commands[0].at(-1)],
    ['agent','list'],
    ['agent','show','orca_session_id:new'],
  ]);
  assert.equal(result.delivery, 'unconfirmed');
  assert.equal(result.focused, false);
  assert.equal(result.id, 'new');
});

test('a lost launch receipt never triggers a second submission', async () => {
  let attempts = 0;
  await assert.rejects(startProject(project, {...unrestricted, launchReceipt: () => undefined}, async () => { attempts++; throw new Error('timed out'); }),
    /same operation ID/);
  assert.equal(attempts, 1);
});

test('spoken families infer their provider and carry an exact model to Orca', async () => {
  for (const [name, agent, model] of [
    ['astra','codex','gpt-6.2-astra'], ['sol','codex','gpt-6.2-sol'], ['luna','codex','gpt-6-luna'],
    ['mythos','claude','claude-mythos-5-2'], ['fable','claude','claude-fable-5-2'],
    ['opus','claude','claude-opus-5-6'], ['sonnet','claude','claude-sonnet-5-6'], ['haiku','claude','claude-haiku-5-5'],
  ]) {
    const run = async args => {
      if (args[1] === 'list') return { agents: [{ paneKey: 'tab:leaf', orcaSessionId: 'new' }] };
      if (args[1] === 'show') throw new Error('no rename');
      assert.equal(args[args.indexOf('--agent') + 1], agent);
      assert.equal(args[args.indexOf('--model') + 1], model);
      return { outcome: { kind: 'terminal', paneKey: 'tab:leaf' } };
    };
    const result = await startProject({ ...project, agent: undefined, model: name.toUpperCase() },
      { ...unrestricted, active: () => false, launchReceipt: () => undefined }, run, () => 'different-model');
    assert.equal(result.requestedModel, model);
    assert.equal(result.observedModel, 'different-model');
  }
  assert.deepEqual(selectProjectModel(), { agent: 'codex' });
  assert.throws(() => selectProjectModel('codex', 'opus'), /conflicting provider/);
  assert.throws(() => selectProjectModel(undefined, 'typo'), /Unknown worker/);
});

test('a model observation must belong to this pane, provider and session', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-hook-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const identities = new DatabaseSync(join(dir, 'agent-identities.db'));
  const status = new DatabaseSync(join(dir, 'last-status.db'));
  const hook = { paneKey: 'a:b', source: 'codex', providerSession: { id: 'p' },
    hookEventName: 'UserPromptSubmit', payload: { model: 'gpt-6-luna' } };
  try {
    identities.exec("CREATE TABLE provider_links (execution_host,agent,provider_session_id,orca_session_id); INSERT INTO provider_links VALUES ('local','codex','p','session')");
    status.exec("CREATE TABLE rows (key PRIMARY KEY,value)");
    const save = () => status.prepare('INSERT OR REPLACE INTO rows VALUES (?,?)').run('entry\0a:b', JSON.stringify(hook));
    save();
    assert.equal(observedProjectModel('codex','a:b','session',dir), 'gpt-6-luna');
    assert.equal(observedProjectModel('claude','a:b','session',dir), undefined);
    assert.equal(observedProjectModel('codex','a:b','stale',dir), undefined);
    hook.hookEventName = 'SubagentStop';
    save();
    assert.equal(observedProjectModel('codex','a:b','session',dir), undefined);
  } finally {
    identities.close();
    status.close();
  }
});

// Shape of `orca worktree ps --json` observed on the host: the main checkout's automatic
// display name is its branch, while a detached scratch worktree inherits the repository name.
const roster = { truncated: false, worktrees: [
  { path: '/home/erin/nepeat', displayName: 'master', isArchived: false },
  { path: '/tmp/scratchpad/wt-cs8210', displayName: 'nepeat', isArchived: false },
  { path: '/srv/archive', displayName: 'archive', isArchived: false },
  { path: '/srv/old', displayName: 'old', isArchived: true },
] };
const workspace = '/home/erin/nepeat';

test('spoken versions and provider names select the exact model; mismatches never fall back', () => {
  for (const [spoken, agent, model] of [
    ['opus 5.5', 'claude', 'claude-opus-5-5'], ['Claude Opus 5.5', 'claude', 'claude-opus-5-5'],
    ['  OPUS-5.5 ', 'claude', 'claude-opus-5-5'], ['claude-opus-5-5', 'claude', 'claude-opus-5-5'],
    ['Opus 5.5', 'claude', 'claude-opus-5-5'], ['mythos 5.2', 'claude', 'claude-mythos-5-2'],
    ['gpt 6.2 sol', 'codex', 'gpt-6.2-sol'], ['Luna 6', 'codex', 'gpt-6-luna'], ['codex astra', 'codex', 'gpt-6.2-astra'],
    ['sonnet', 'claude', 'claude-sonnet-5-6'], ['Sonnet 5.5', 'claude', 'claude-sonnet-5-5'], ['Opus 5.6', 'claude', 'claude-opus-5-6'],
  ]) assert.deepEqual(selectProjectModel(undefined, spoken), { agent, model }, spoken);
  assert.deepEqual(selectProjectModel('claude', 'opus 5.5'), { agent: 'claude', model: 'claude-opus-5-5' });
  for (const wrong of ['opus 4.5', 'opus 5', 'Opus 5.5.1', 'haiku 4', 'luna 6.2'])
    assert.throws(() => selectProjectModel(undefined, wrong), /available only as version/, wrong);
  for (const conflict of ['claude sol', 'gpt opus 5.5'])
    assert.throws(() => selectProjectModel(undefined, conflict), /conflicting provider/, conflict);
  assert.throws(() => selectProjectModel('codex', 'Opus 5.5'), /conflicting provider/);
  for (const unknown of ['OpenS', 'opus sonnet', 'claude gpt sol', 'opus; rm -rf', '', 'claude', '5.5'])
    assert.throws(() => selectProjectModel(undefined, unknown), /Unknown worker/, unknown);
});

test('regression: "opus 5.5" launches Claude with the exact model instead of being rejected', async () => {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[1] === 'list') return { agents: [] };
    return { outcome: { kind: 'terminal', paneKey: 'tab:leaf', handle: 'term_x' } };
  };
  const result = await startProject({ ...project, agent: undefined, model: 'opus 5.5' },
    { ...unrestricted, active: () => false, launchReceipt: () => undefined }, run, () => 'claude-opus-5-5');
  const launch = commands.find(args => args[1] === 'launch');
  assert.equal(launch[launch.indexOf('--agent') + 1], 'claude');
  assert.equal(launch[launch.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(result.requestedModel, 'claude-opus-5-5');
});

test('an unavailable version or an unknown worker launches nothing', async () => {
  for (const model of ['opus 4.5', 'OpenS']) {
    let calls = 0;
    await assert.rejects(startProject({ ...project, agent: undefined, model }, { ...unrestricted, launchReceipt: () => undefined },
      async () => { calls++; return {}; }), /available only as version|Unknown worker/);
    assert.equal(calls, 0, model);
  }
});

test('regression: a voice handoff keeps the named worker as structured text for Sol', () => {
  assert.match(workerAssignment('Opus 5.5'), /Caller-assigned worker model: "Opus 5\.5" \(claude\)\. .*model "claude-opus-5-5"/);
  assert.match(workerAssignment('luna'), /model "gpt-6-luna"/);
  assert.match(workerAssignment('Opus 4.5'), /could not be selected: Opus is available only as version 5\.6 .* or 5\.5 .*Ask the caller before launching/);
  assert.match(workerAssignment('OpenS'), /"OpenS", which could not be selected.*Ask the caller/);
  assert.equal(workerAssignment(undefined), undefined);
  assert.equal(workerAssignment('  '), undefined);
});

test('regression: the spoken workspace name resolves to the current checkout, not a same-named scratch worktree', async () => {
  const run = async args => { assert.deepEqual(args, ['worktree', 'ps']); return roster; };
  for (const spoken of ['nepeat', 'name:nepeat', 'Nepeat', 'nepeat workspace', 'master'])
    assert.equal(await resolveWorktree(spoken, workspace, run), 'path:/home/erin/nepeat', spoken);
  assert.equal(await resolveWorktree('nepeat', workspace + '/', run), 'path:/home/erin/nepeat');
});

test('spoken references to the current workspace select the caller’s Orca worktree', async () => {
  for (const reference of ['current workspace', 'the current repository', 'this worktree']) {
    assert.equal(await resolveWorktree(reference, workspace, async () => assert.fail('unnecessary workspace list')), 'current');
  }
});

test('regression: no requested workspace keeps Orca current-directory discovery, even from a nested workspace', async () => {
  let calls = 0;
  const run = async () => { calls++; return roster; };
  for (const ws of [workspace, workspace + '/aislop/catbot-voice', undefined])
    for (const requested of [undefined, '', '  ']) assert.equal(await resolveWorktree(requested, ws, run), undefined);
  assert.equal(calls, 0);
});

test('regression: naming a nested current workspace selects its registered worktree root', async () => {
  const nested = workspace + '/aislop/catbot-voice';
  const run = async () => roster;
  // path:<nested dir> is selector_not_found on the host; the containing root resolves.
  for (const spoken of ['catbot-voice', 'nepeat', 'name:nepeat', nested, nested + '/', 'name:' + nested + '/src'])
    assert.equal(await resolveWorktree(spoken, nested, run), 'path:/home/erin/nepeat', spoken);
  await assert.rejects(resolveWorktree('catbot-voice', '/unregistered/catbot-voice', run), /not registered with Orca/);
  await assert.rejects(resolveWorktree('/unregistered/x', nested, run), /No Orca workspace contains/);
});

test('other workspace names must match exactly one live workspace; explicit selectors pass through', async () => {
  let calls = 0;
  const run = async args => { calls++; assert.deepEqual(args, ['worktree', 'ps']); return roster; };
  assert.equal(await resolveWorktree('archive', workspace, run), 'path:/srv/archive');
  assert.equal(await resolveWorktree('name:wt-cs8210', workspace, run), 'path:/tmp/scratchpad/wt-cs8210');
  assert.equal(await resolveWorktree('/srv/archive/', workspace, run), 'path:/srv/archive');
  calls = 0;
  for (const selector of ['path:/srv/archive', 'identity:wt2:local:abc', 'id:repo::/srv/x', 'branch:main', 'issue:12', 'current', 'active'])
    assert.equal(await resolveWorktree(selector, workspace, run), selector);
  assert.equal(calls, 0, 'explicit selectors are left to Orca');
  // Without the current workspace to prefer, "nepeat" fits two checkouts: ask instead of guessing.
  await assert.rejects(resolveWorktree('nepeat', undefined, run), /Several Orca workspaces match "nepeat".*Ask the caller/);
  await assert.rejects(resolveWorktree('old', workspace, run), /No Orca workspace is named "old"/);
  await assert.rejects(resolveWorktree('typo', workspace, run), /No Orca workspace is named/);
  await assert.rejects(resolveWorktree('archive', workspace, async () => ({ ...roster, truncated: true })), /incomplete/);
  await assert.rejects(resolveWorktree('archive', workspace, async () => { throw new Error('down'); }), /Could not list/);
});

test('launch uses the resolved workspace and an ambiguous workspace launches nothing', async () => {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[0] === 'worktree') return roster;
    if (args[1] === 'list') return { agents: [] };
    return { outcome: { kind: 'terminal', paneKey: 'tab:leaf' } };
  };
  const watches = { ...unrestricted, active: () => false, launchReceipt: () => undefined };
  await startProject({ ...project, worktree: 'nepeat' }, watches, run, undefined, workspace);
  let launch = commands.find(args => args[1] === 'launch');
  assert.equal(launch[launch.indexOf('--worktree') + 1], 'path:/home/erin/nepeat');
  commands.length = 0;
  await startProject({ ...project, worktree: undefined }, watches, run, undefined, workspace + '/aislop/catbot-voice');
  launch = commands.find(args => args[1] === 'launch');
  assert.ok(!launch.includes('--worktree'), 'Orca discovers the workspace from its current directory');
  assert.ok(!commands.some(args => args[0] === 'worktree'));
  commands.length = 0;
  await assert.rejects(startProject({ ...project, worktree: 'nepeat' }, watches, run), /Several Orca workspaces/);
  assert.ok(!commands.some(args => args[1] === 'launch'));
});

test('regression: the receipt grounds the launch workspace in Orca, and an unresolvable named workspace asks first', async () => {
  const watches = { ...unrestricted, active: () => false, launchReceipt: () => undefined };
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[0] === 'worktree') return roster;
    if (args[1] === 'list') return { agents: [{ paneKey: 'tab:leaf', orcaSessionId: 'new', worktreeId: 'repo::/home/erin/nepeat' }] };
    if (args[1] === 'show') throw new Error('no rename');
    return { outcome: { kind: 'terminal', paneKey: 'tab:leaf' } };
  };
  let result = await startProject({ ...project, worktree: undefined }, watches, run);
  assert.equal(result.workspace, '/home/erin/nepeat');
  assert.equal(result.requestedWorkspace, undefined);
  result = await startProject({ ...project, worktree: 'nepeat' }, watches, run, undefined, workspace);
  assert.equal(result.requestedWorkspace, 'nepeat');
  assert.equal(result.workspace, '/home/erin/nepeat');
  // A chat receipt carries the session ID; its workspace comes from one roster lookup.
  const chat = async args => args[1] === 'list'
    ? { agents: [{ orcaSessionId: 'chat1', worktreeId: 'repo::/srv/archive' }] }
    : args[1] === 'show' ? Promise.reject(new Error('x')) : { outcome: { kind: 'structured', sessionId: 'chat1' } };
  assert.equal((await startProject({ ...project, worktree: undefined }, watches, chat)).workspace, '/srv/archive');
  // Unconfirmed stays null rather than echoing the request.
  const blind = async args => args[1] === 'list' ? { agents: [] } : { outcome: { kind: 'structured', sessionId: 's' } };
  const unconfirmed = await startProject({ ...project, worktree: 'path:/srv/archive' }, watches, blind);
  assert.equal(unconfirmed.workspace, null);
  assert.equal(unconfirmed.requestedWorkspace, 'path:/srv/archive');
  // "KneePete" (a mishearing of the repository name) matches nothing: no launch, ask the caller.
  commands.length = 0;
  await assert.rejects(startProject({ ...project, worktree: 'KneePete' }, watches, run, undefined, workspace),
    /No Orca workspace is named "KneePete"\. Ask the caller/);
  assert.ok(!commands.some(args => args[1] === 'launch'));
});

test('the launcher enforces spoken choices across processes and replays without renaming or refocusing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-launch-'));
  const db = join(dir, 'watches.sqlite');
  const source = new Watches(db);
  const launcher = new Watches(db);
  t.after(async () => { launcher.close(); source.close(); await rm(dir, { recursive: true }); });
  source.beginWork(project.operationId, { at: 1 }, 'sol', 'driver', { worker: 'opus', workspace: 'archive' });
  const request = { ...project, agent: undefined, worktree: undefined };
  let title = 'Orca title';
  const launches = [];
  const run = async args => {
    if (args[0] === 'worktree') return roster;
    if (args[1] === 'launch') {
      launches.push(args);
      return { outcome: { kind: 'structured', sessionId: 'child' } };
    }
    if (args[1] === 'list') return { agents: [{ orcaSessionId: 'child', title }] };
    if (args[1] === 'show') return { kind: 'chat', orcaSessionId: 'child', places: [{ title }] };
    assert.equal(args[1], 'rename');
    title = args.at(-1);
    return {};
  };
  for (const change of [{ model: 'astra' }, { agent: 'codex' }, { worktree: 'nepeat' }, { operationId: 'typo' }]) {
    await assert.rejects(startProject({ ...request, ...change }, launcher, run, undefined, workspace));
  }
  assert.equal(launches.length, 0);
  const first = await startProject(request, launcher, run, undefined, workspace);
  assert.equal(first.title, project.title);
  assert.equal(launches[0][launches[0].indexOf('--agent') + 1], 'claude');
  assert.equal(launches[0][launches[0].indexOf('--model') + 1], 'claude-opus-5-6');
  assert.equal(launches[0][launches[0].indexOf('--worktree') + 1], 'path:/srv/archive');
  title = 'My new title';
  source.configure('unfocus', [], []);
  const replay = await startProject(request, launcher, run, undefined, workspace);
  assert.deepEqual(launches[1], launches[0]);
  assert.equal(replay.title, 'My new title');
  assert.equal(title, 'My new title');
  assert.equal(source.context().focus, null);
});

test('opening a pre-upgrade work database preserves past launch titles and new operation choices expire with the receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catbot-old-launch-'));
  const path = join(dir, 'watches.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE voice_work (operation TEXT PRIMARY KEY, spoken_at INTEGER NOT NULL, implicit_target TEXT,
    kind TEXT NOT NULL, session TEXT, title TEXT NOT NULL, model TEXT, status TEXT NOT NULL, note TEXT);
    INSERT INTO voice_work VALUES('legacy',0,NULL,'worker','id','My title',NULL,'queued',NULL)`);
  const store = new Watches(path);
  t.after(async () => { store.close(); db.close(); await rm(dir, { recursive: true }); });
  assert.equal(store.claimInitialLaunch({ operation: 'legacy', part: 1, title: 'x', brief: 'x' }), false);
  assert.equal(store.launchSelection('legacy').worker, null);
  // A still-running writer from before the upgrade can continue adding work.
  db.exec("INSERT INTO voice_work VALUES('old-writer',0,NULL,'driver','id','Voice',NULL,'submitted',NULL)");
  for (let i = 0; i <= 128; i++) store.beginWork(String(i), { at: i + 1 }, 'sol', 'driver', { worker: 'opus' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_selections').get().n, 128);
  assert.throws(() => store.launchSelection('0'), /expired/);
  assert.equal(store.launchSelection('128').worker, 'opus');
});
