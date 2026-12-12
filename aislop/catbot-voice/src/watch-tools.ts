import { orca, sessions } from './orca.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { workerFamilies } from './project-models.js';
import { startProject } from './projects.js';
import { renameSession } from './rename.js';
import { followUpUnavailable, sendPrompt } from './session-address.js';
import { Watches } from './watches.js';

const store = new Watches(process.argv[2]);
// Sol's workspace, used when no other workspace is named and to resolve its spoken name.
const workspace = process.argv[3] || undefined;
const server = new McpServer({ name: 'catbot-orca', version: '1.0.0' });
const sessionId = z.string().uuid().describe('Bare Orca session UUID from the roster');
const text = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }] });
server.registerTool('list_sessions', {
  description: 'Get the live local Orca roster, voice focus, and watch settings.', annotations: { readOnlyHint: true },
}, async () => text({ ...store.context(), live: (await sessions()).map(({id,title,state}) => ({id,title,state})) }));

server.registerTool('set_watches', {
  description: 'Persist voice watch settings. Focus selects a target and watches it. Stop disables all watches. All restores automatic discovery.',
  inputSchema: { action: z.enum(['focus','watch','mute','unfocus','stop','all']), ids: z.array(sessionId).optional() },
}, async ({ action, ids }) => {
  const live = ['focus','watch','all'].includes(action) ? await sessions() : [];
  store.configure(action, ids ?? [], live);
  return text(store.context());
});

server.registerTool('rename_session', {
  description: 'Give one live Orca session a short, speakable title. Routing and watches use its stable ID.',
  inputSchema: { id: sessionId, title: z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u) },
}, async ({id,title}) => {
  const result = await renameSession(id, title);
  store.updateTitle(result.id, result.title);
  return text(result);
});

server.registerTool('read_session', {
  description: 'Read recent conversation entries for one Orca session without waking it.', annotations: { readOnlyHint: true },
  inputSchema: { id: sessionId },
}, async ({id}) => text(await orca(['agent','read','orca_session_id:'+id,'--limit','5'])));

server.registerTool('start_project', {
  description: 'Start a new persistent work session with the project brief as its first prompt. Reuse the supplied operation ID on retries. Report delivery from the receipt.',
  inputSchema: {
    operationId: z.string().regex(/^\d{13}-[a-f0-9]{32}$/).describe('Exact project launch ID from the current voice turn metadata'),
    title: z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
      .describe('Short, public project name suitable for a Discord speaker label. Omit personal details, credentials and prompt excerpts.'),
    brief: z.string().trim().min(1).describe('Standalone caller request with relevant context, constraints and deliverables'),
    agent: z.enum(['codex','claude']).optional().describe('Explicitly requested provider. The model selects its provider when omitted.'),
    model: z.string().trim().min(1).max(100).optional().describe('Worker the caller named, as spoken: a family (' + workerFamilies + '), optionally with provider and version such as "Claude Opus 5.5", or an exact model ID. Never substitute another. Omit for provider default.'),
    worktree: z.string().trim().min(1).optional().describe('Omit for the current workspace. Otherwise the workspace name or absolute path the caller gave, or an Orca selector such as path:<absolute path>.'),
  },
}, async project => {
  let receipt;
  try { receipt = await startProject(project, store, undefined, undefined, workspace); }
  catch (error) {
    store.workReceipt(project.operationId, null, project.title, null, 'launch unconfirmed');
    throw error;
  }
  const identified = 'id' in receipt ? receipt : undefined;
  store.workReceipt(project.operationId, identified?.id ?? null, identified?.title ?? project.title,
    receipt.observedModel ?? null, 'launch · prompt ' + receipt.delivery);
  return text(receipt);
});

server.registerTool('send_prompt', {
  description: 'Queue one caller-requested prompt in a single live Orca session’s mailbox. Report delivery as queued, not read. ' +
    'If follow-ups are unavailable, say so; never retry, relaunch the brief or type into a terminal instead. After an uncertain error, check before any retry.',
  inputSchema: { operationId: z.string().describe('projectLaunchId from the current request'),
    source: z.enum(['implicit','identified']).describe('Implicit means focus, recent or sole session. Identified means the caller specified the target.'),
    id: sessionId, prompt: z.string().trim().min(1) },
}, async ({id,prompt,operationId,source}) => {
  store.verifyTarget(operationId, id, source);
  let receipt;
  try { receipt = await sendPrompt(id, prompt); }
  catch (error) {
    const status = error instanceof Error && error.message === followUpUnavailable ? 'not sent' : 'delivery unconfirmed';
    store.workReceipt(operationId, id, 'Orca session', null, status);
    throw error;
  }
  store.workReceipt(operationId, id, 'Orca session', null, receipt.delivery);
  return text(receipt);
});

await server.connect(new StdioServerTransport());
