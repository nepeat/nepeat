import { expect, it, vi } from 'vitest';
import { confirmedLabelOf, forgetLabel, proposalFor, rememberLabel, rememberProposal } from '../../src/client/label-follow-up.js';

it('keeps the script offer in this tab when storage is full after saving the item', () => {
  vi.stubGlobal('sessionStorage', {
    getItem: () => null,
    setItem: () => { throw new Error('Storage full'); },
    removeItem: () => {},
  });
  try {
    const codes = [{ text: 'Example', format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } }];
    const label = { codes, values: [], usedClaude: true };
    const proposal = { name: 'Example', source: 'return null', sample: 'Example' };
    rememberLabel('ITM-001', label);
    expect(confirmedLabelOf('ITM-001')).toEqual(label);
    rememberProposal('ITM-001', proposal);
    expect(proposalFor('ITM-001')).toEqual(proposal);
    forgetLabel();
    expect(confirmedLabelOf('ITM-001')).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
