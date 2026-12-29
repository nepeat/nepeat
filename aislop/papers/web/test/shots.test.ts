import { expect, it } from 'vitest';
import { affected, select } from '@aislop/frontend/shots/selection';
import { options } from '@aislop/frontend/shots/shot-options';
import { areas, pages, tours } from '../dev/tours.js';

it('selects Papers areas and all tours for shared changes', () => {
  const names = (files: string[]) => affected(files, pages, areas);
  expect(names(['src/client/paper.tsx'])).toEqual(['postal', 'papers']);
  expect(names(['dev/mock/catalog.ts'])).toEqual(['all']);
  expect(names(['test/repairs.test.ts'])).toEqual([]);
  expect(names(['src/client/paper.tsx', 'aislop/frontend/styles.css'])).toEqual(['all']);
  expect(names(['aislop/pnpm-lock.yaml'])).toEqual(['all']);
  expect(select(tours, Object.keys(areas), areas)).toHaveLength(Object.values(tours).flat().length);
});

it('accepts the same device names, crop, engine and comparison options on Papers', () => {
  const flags = options(['reader.page', '--base', 'HEAD^', '--sizes', 'closed,open,desktop', '--crop', '.paper', '--webkit']);
  expect(select(tours, flags.names, areas).map(step => step.name)).toEqual(['reader.page']);
  expect(flags).toMatchObject({ base: 'HEAD^', wanted: ['closed', 'open', 'desktop'], crop: '.paper', webkit: true });
  expect(options(['--check']).demo).toBe(true);
});
