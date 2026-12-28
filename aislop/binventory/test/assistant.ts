import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { startApp } from './helpers.js';
import { startPod } from './printing.js';

export const save = () => ({ save: true, key: randomUUID() });

type Connection = Awaited<ReturnType<typeof startAssistant>>;
export type Assistant = Connection['assistant'];

/** The app with an assistant that is connected to it. What it is refused comes back as `error`. */
export async function startAssistant() {
  const app = await startApp();
  const pod = await startPod(app);
  const connect = async (access = 'change') => {
    const response = await app.send('POST', '/api/assistants', { name: 'Workbench', access });
    const { token } = await response.json() as { token: string };
    return async <T = Record<string, unknown>>(name: string, args: object = {}): Promise<T & { error?: string }> => {
      const answer = await fetch(`${pod.address}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      expect(answer.status).toBe(200);
      const { result } = await answer.json() as { result: { content: { text: string }[]; isError: boolean } };
      const { data } = JSON.parse(result.content[0]!.text) as { data: T & { error?: string } };
      expect(result.isError).toBe('error' in data);
      return data;
    };
  };
  return {
    app, pod, connect,
    assistant: await connect(),
    close: async () => {
      await pod.stop();
      await app.close();
    },
  };
}
