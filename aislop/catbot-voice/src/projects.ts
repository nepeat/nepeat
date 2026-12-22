import { orca } from './orca.js';
import { renameSession } from './rename.js';
import { publicProjectName } from './public-text.js';
import { milestoneInstructions } from './project-milestones.js';
import { launchId, type Room, type Watches } from './watches.js';
import { setTimeout as delay } from 'node:timers/promises';
import { observedProjectModel, selectProjectModel } from './project-models.js';
import { basename, isAbsolute, normalize } from 'node:path';

interface Project {
  operationId: string;
  part?: number;
  agent?: 'codex' | 'claude';
  model?: string;
  title: string;
  brief: string;
  worktree?: string;
}

interface Workspace { path?: string; displayName?: string; isArchived?: boolean }

const trim = (path: string) => normalize(path).replace(/(.)\/+$/, '$1');
const within = (path: string, root: string) => path === root || path.startsWith(root === '/' ? '/' : root + '/');

// Orca takes prefixed selectors only. A bare word is rejected (selector_not_found), and
// name:<word> can match an unrelated workspace whose automatic display name repeats the
// repository name. A path: selector must name a registered worktree root, not a directory
// inside one. With no workspace requested, Orca's own current-directory discovery applies.
// A spoken name of the current workspace selects the registered worktree containing it; any
// other name must match exactly one live workspace, and an ambiguous or unknown name asks.
export async function resolveWorktree(requested: string | undefined, workspace: string | undefined, run = orca) {
  const value = requested?.trim();
  if (!value) return undefined;
  if (/^(?:(?:the\s+)?current|this)\s+(?:workspace|worktree|repo(?:sitory)?|checkout)$/i.test(value)) return 'current';
  if (/^(?:path|identity|id|folder|branch|issue):\S/.test(value) || value === 'current' || value === 'active') return value;
  let name = value.startsWith('name:') ? value.slice(5).trim() : value;
  const path = isAbsolute(name) ? trim(name) : undefined;
  name = name.replace(/\s+(?:workspace|worktree|repo(?:sitory)?|checkout)$/i, '').trim();
  if (!name) throw new Error('Ask the caller which workspace to use.');
  let listing;
  try {
    listing = await run(['worktree', 'ps']);
  } catch {
    throw new Error('Could not list Orca workspaces to resolve ' + JSON.stringify(name) + '. Nothing was launched.');
  }
  if (listing?.truncated || !Array.isArray(listing?.worktrees)) {
    throw new Error('Orca returned an incomplete workspace list. Nothing was launched.');
  }
  const live = (listing.worktrees as Workspace[]).filter(w => !w.isArchived && w.path && isAbsolute(w.path))
    .map(w => ({ ...w, path: trim(w.path!) }));
  // The innermost registered worktree holding a directory.
  const containing = (dir: string) => live.filter(w => within(dir, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (path) {
    const root = containing(path);
    if (!root) throw new Error('No Orca workspace contains ' + JSON.stringify(path) + '. Ask the caller which workspace to use. Nothing was launched.');
    return 'path:' + root.path;
  }
  const same = (a?: string) => !!a && a.toLowerCase() === name.toLowerCase();
  const current = workspace && isAbsolute(workspace) ? trim(workspace) : undefined;
  const home = current ? containing(current) : undefined;
  if (current && (same(basename(current)) || (home && (same(basename(home.path)) || same(home.displayName))))) {
    if (!home) throw new Error('The current workspace is not registered with Orca. Omit the workspace to use Orca\'s default. Nothing was launched.');
    return 'path:' + home.path;
  }
  const matches = new Map(live.filter(w => same(w.displayName) || same(basename(w.path))).map(w => [w.path, w]));
  if (matches.size === 1) return 'path:' + [...matches.keys()][0];
  if (!matches.size) throw new Error('No Orca workspace is named ' + JSON.stringify(name) + '. Ask the caller which workspace to use. Nothing was launched.');
  throw new Error('Several Orca workspaces match ' + JSON.stringify(name) + ': ' + [...matches.keys()].join(', ') +
    '. Ask the caller which one to use. Nothing was launched.');
}

export async function startProject(project: Project, watches: Watches, run = orca, observe = observedProjectModel,
                                   workspace?: string, room?: Room) {
  const { operationId, title, brief, part = 1 } = project;
  const caller = watches.launchSelection(operationId, part);
  const launch = launchId(operationId, part);
  const { agent, model } = selectProjectModel(project.agent, caller.worker ?? project.model);
  if (caller.worker && project.model && selectProjectModel(project.agent, project.model).model !== model) {
    throw new Error('The worker conflicts with the caller’s selection. Nothing was launched.');
  }
  const requested = caller.workspace ?? project.worktree;
  const worktree = await resolveWorktree(requested, workspace, run);
  if (caller.workspace && project.worktree && project.worktree !== caller.workspace &&
      await resolveWorktree(project.worktree, workspace, run) !== worktree) {
    throw new Error('The workspace conflicts with the caller’s selection. Nothing was launched.');
  }
  // Claim before dispatch. Even a crash or lost reply must not rename a tab on replay.
  const initial = watches.claimInitialLaunch({ operation: operationId, part, title, brief, model }, room);
  const share = !!watches.launchReceipt(operationId);
  if (share && initial && part > 1) watches.requestLaunchReceipt(launch);
  // The installed Orca CLI passes this ID to agent.launchReplay on the first
  // submission as well as subsequent attempts. Only the first creates a tab.
  // Chats accept follow-ups from this headless service. Terminal agents do not. Without --focus the
  // chat opens in the background of its workspace.
  const args = ['agent', 'launch', '--agent', agent, '--surface', 'chat', '--retry-launch', launch];
  if (model) args.push('--model', model);
  if (worktree) args.push('--worktree', worktree);
  args.push('--prompt', brief + '\n\nVoice progress: During longer work, post short public updates in first person. ' +
    'Summarize the approach, an observed result, or what still needs checking at meaningful milestones so the caller can follow along.' +
    (share ? milestoneInstructions(launch) : ''));
  let result;
  try {
    result = await run(args, 60000);
  } catch {
    throw new Error('Orca did not confirm the launch. Inspect the roster; use the same operation ID, part and arguments for recovery.');
  }
  const outcome = result.outcome;
  // workspace is the checkout Orca reports for the new session, or null while unconfirmed.
  // Speech names a launch location only from this field.
  const receipt = { operationId, part, surface: outcome?.kind === 'structured' ? 'chat' : 'terminal', handle: outcome?.handle, delivery: result.prompt?.outcome ?? 'unconfirmed',
    ...(requested?.trim() && { requestedWorkspace: requested.trim() }), workspace: null as string | null,
    ...(model && { agent, requestedModel: model, observedModel: null as string | null }),
    ...(model && outcome?.kind === 'structured' && { modelNote: 'Orca accepted this model for the launch. It does not report which model a chat is running.' }) };
  const checkout = (row?: { worktreeId?: unknown }) => {
    const path = typeof row?.worktreeId === 'string' ? row.worktreeId.split('::').at(-1) : undefined;
    return path && isAbsolute(path) ? path : null;
  };
  let id = outcome?.kind === 'structured' ? outcome.sessionId : undefined;
  let listed = false;
  let rosterTitle: string | undefined;
  if (!id && outcome?.kind === 'terminal' && outcome.paneKey) {
    // The terminal receipt can precede the agent's first hook and stable ID.
    for (const wait of [0, 250, 750, 1500, 3000]) {
      if (wait) await delay(wait);
      try {
        const roster = await run(['agent', 'list']);
        const matches = roster.agents.filter((a: { paneKey?: string }) => a.paneKey === outcome.paneKey);
        if (!roster.truncated && matches.length === 1) {
          id = matches[0].orcaSessionId;
          receipt.workspace = checkout(matches[0]);
          rosterTitle = matches[0].title;
          listed = true;
        }
        if (id) break;
      } catch { /* The existing launch is still identified by its receipt. */ }
    }
  }
  if (!id) return { ...receipt, tracking: 'Inspect the existing launch by its handle. Do not launch again.' };
  if (!listed) {
    try {
      const roster = await run(['agent', 'list']);
      const row = roster.agents.find((a: { orcaSessionId?: string }) => a.orcaSessionId === id);
      receipt.workspace = checkout(row);
      rosterTitle = row?.title;
    } catch { /* The workspace stays unconfirmed. */ }
  }
  let displayTitle = rosterTitle || agent;
  let renamed = false;
  if (initial) {
    try {
      const named = await renameSession(id, title, run);
      displayTitle = named.title;
      renamed = true;
    } catch { /* Naming is optional after launch. */ }
  }
  watches.packSession(launch, id, renamed ? displayTitle : rosterTitle);
  if (model && outcome?.kind === 'terminal' && outcome.paneKey) {
    for (const wait of [0, 400, 1000]) {
      if (wait) await delay(wait);
      const observed = observe(agent, outcome.paneKey, id);
      if (observed) { receipt.observedModel = observed; break; }
    }
  }
  if (share && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    watches.confirmLaunch(launch, id, renamed ? publicProjectName(displayTitle) : '');
  }
  // Several agents from one request leave "it" ambiguous, so none of them keeps the focus.
  const context = watches.context();
  const siblings = new Set(watches.launches(operationId));
  const shared = watches.pack().some(a => siblings.has(a.launch) && a.launch !== launch);
  const focused = initial ? watches.active() && !shared : context.focus === id;
  if (initial && watches.active()) {
    watches.configure(focused ? 'focus' : 'watch', [id], [{ id, title: displayTitle, state: 'unknown', digest: '' }]);
    if (shared && watches.pack().some(a => siblings.has(a.launch) && a.session === context.focus)) watches.configure('unfocus', [], []);
  }
  return { ...receipt, id, title: renamed ? displayTitle : rosterTitle, focused };
}
