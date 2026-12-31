import type { Card, Comparison, Paper } from '../../src/shared/types.js';
import { isReceipt } from '../../src/client/rules.js';
import type { Entry } from './papers.js';

export function suggestions(doc: Card, earlier: Entry[]) {
  if (!isReceipt(doc) || !doc.number || !doc.sender) return;
  const ids = earlier.flatMap(({ paper }) => isReceipt(paper) && !paper.digital &&
    paper.number === doc.number && paper.sender === doc.sender ? [paper.id] : []);
  return ids.length ? ids : undefined;
}

export function comparison(paper: Paper, digital: Paper): Comparison {
  const row = (doc: Paper) => ({
    number: doc.number, sender: doc.sender, date: doc.date, amount: doc.amount?.slice(3), currency: doc.amount?.slice(0, 3),
    lines: doc.lines?.length ? JSON.stringify(doc.lines.map(line => [line.name, line.quantity, line.amount.value])) : undefined,
  });
  const a = row(paper), b = row(digital);
  const differences = Object.entries(a).flatMap(([key, value]) => !value || value !== b[key as keyof typeof b] ? [key] : []);
  return { paper, digital, differences, token: `${paper.revision}:${digital.revision}` };
}
