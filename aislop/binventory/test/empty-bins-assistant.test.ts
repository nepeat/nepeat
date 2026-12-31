import { expect, it } from 'vitest';
import { save, startAssistant } from './assistant.js';

it('previews and saves hideWhenEmpty, resolves exact codes and omits hidden bins from browsing', async () => {
  const { assistant, close } = await startAssistant();
  try {
    const add = { things: [{ type: 'bin', name: 'Expedition', hideWhenEmpty: true }] };
    const preview = await assistant<{ digest: string }>('add', add);
    expect(preview).toMatchObject({ preview: true, added: [{ hideWhenEmpty: true, hidden: true }] });
    const saved = await assistant<{ added: { code: string }[] }>('add', { ...add, ...save(), digest: preview.digest });
    const { code } = saved.added[0]!;
    expect(await assistant('find', { places: true })).toMatchObject({ things: [] });
    expect(await assistant('find', { query: 'expedition' })).toMatchObject({ things: [] });
    expect(await assistant('find', { query: code })).toMatchObject({ things: [{ code, hidden: true }] });
    expect(await assistant('look', { code })).toMatchObject({ code, hidden: true, hideWhenEmpty: true, contents: [] });
    const edit = { edits: [{ code, patch: { hideWhenEmpty: false } }] };
    const change = await assistant<{ digest: string }>('edit', edit);
    expect(change).toMatchObject({ edited: [{ from: { hideWhenEmpty: true }, to: { hideWhenEmpty: false } }] });
    await assistant('edit', { ...edit, ...save(), digest: change.digest });
    expect(await assistant('find', { query: 'expedition' })).toMatchObject({ things: [{ code }] });
  } finally {
    await close();
  }
});
