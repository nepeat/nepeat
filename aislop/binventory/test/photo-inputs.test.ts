import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps file inputs in the photo picker and the GLB chooser only', () => {
  const inputs = globSync('src/client/**/*.{ts,tsx}').filter((path) =>
    /\btype\s*=\s*\{?\s*['"]file['"]|\.setAttribute\(['"]type['"],\s*['"]file['"]/.test(readFileSync(path, 'utf8')),
  );
  expect(inputs.sort()).toEqual(['src/client/photo-button.tsx', 'src/client/scan3d/adding.tsx']);
});
