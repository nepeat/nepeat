import { readFile } from 'node:fs/promises';

export function memorySnapshot(meminfo: string) {
  const gigabytes = (field: string) => {
    const match = meminfo.match(new RegExp('^' + field + ':\\s+(\\d+) kB$', 'm'));
    if (!match) throw new Error('Memory reading unavailable');
    return Math.round(Number(match[1]) * 1024 / 1e8) / 10;
  };
  return { availableGB: gigabytes('MemAvailable'), freeGB: gigabytes('MemFree'), totalGB: gigabytes('MemTotal') };
}

export async function hostMemory() {
  try { return memorySnapshot(await readFile('/proc/meminfo', 'utf8')); }
  catch { return { error: 'Could not read current host memory.' }; }
}
