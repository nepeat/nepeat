import { afterEach, expect, it, vi } from 'vitest';

const port = vi.hoisted(() => ({ on: vi.fn(), postMessage: vi.fn() }));
vi.mock('node:worker_threads', () => ({ parentPort: port }));

afterEach(() => vi.restoreAllMocks());

it('charges script time to the worker CPU, not time waiting to be scheduled', async () => {
  await import('../src/server/script-worker.js');
  const [, run] = port.on.mock.calls[0]!;
  const job = { source: 'return { vendor: codes[0].text }', codes: [{ text: 'Example', format: 'Code128' }] };
  let elapsed = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (elapsed += 120));
  const clock = typeof process.threadCpuUsage === 'function' ? 'threadCpuUsage' : 'cpuUsage';
  const cpu = vi.spyOn(process, clock).mockReturnValue({ user: 0, system: 0 });
  run(job);
  expect(port.postMessage).toHaveBeenLastCalledWith({ ok: true, value: { vendor: 'Example' } });
  cpu.mockReturnValueOnce({ user: 0, system: 0 }).mockReturnValue({ user: 90_000, system: 11_000 });
  run(job);
  expect(port.postMessage).toHaveBeenLastCalledWith({ ok: false, error: 'It took longer than 100 ms' });
});
