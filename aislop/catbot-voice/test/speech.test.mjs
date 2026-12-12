import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speechText } from '../dist/speech.js';

test('speaks byte quantities in conversational units', () => {
  assert.equal(speechText('**1 GB** free, 2.5GB available, 64 GiB total.'),
    '1 gig free, 2.5 gigs available, 64 gigs total.');
  assert.equal(speechText('23 gibibytes of RAM'), '23 gigs of RAM');
  assert.equal(speechText('reported in GB at 10 Gb/s'), 'reported in gigabytes at 10 Gb/s');
});
