import { z } from 'zod';
import { builtInRules, readFactoryLabel } from '../shared/label-rules.js';
import { isFactoryField, LABEL_FIELDS, type LabelCode, type LabelReader, type SourcedFinding } from '../shared/labels.js';
import { plainNumber } from '../shared/units.js';
import type { ScriptRunner } from './script-runner.js';
import { scriptReaders } from './scripts.js';
import type { Queries } from './storage.js';

const LONGEST_READ_MS = 5000;

/** Every reader for one request, in the order they run. Readers that a person wrote go before the built-in rules. */
export const labelReaders = async (db: Queries, runner: ScriptRunner): Promise<LabelReader[]> => [
  ...(await scriptReaders(db, runner)),
  builtInRules,
];

const findingsOf = (codes: number) =>
  z
    .array(
      z.object({
        field: z.enum(LABEL_FIELDS),
        value: z.string().trim().min(1).max(200),
        codes: z.array(z.number().int().min(0).max(codes - 1)),
        note: z.string().max(200).optional(),
      }),
    )
    .max(50);

interface Outcome {
  findings: SourcedFinding[];
  problems: string[];
}

async function readWith(reader: LabelReader, codes: LabelCode[]): Promise<Outcome> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('It took too long')), LONGEST_READ_MS);
  });
  try {
    const found = findingsOf(codes.length).parse(await Promise.race([reader.read(codes), late]));
    const sources = [{ id: reader.id, name: reader.name }];
    return { findings: found.map(({ note, ...finding }) => ({ ...finding, ...(note && { note }), sources })), problems: [] };
  } catch (error) {
    // The message of a script can quote the label, so the person sees it but the log does not.
    console.error(`the label reader ${reader.id} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    const reason = error instanceof z.ZodError ? 'It gave an answer that makes no sense' : error instanceof Error ? error.message : 'It failed';
    return { findings: [], problems: [`${reader.name}: ${reason.slice(0, 200)}`] };
  } finally {
    clearTimeout(timer);
  }
}

/** Joins findings that agree. Values that differ all stay, so that a person can choose. */
export function joinFindings(findings: SourcedFinding[]): SourcedFinding[] {
  const joined = new Map<string, SourcedFinding>();
  for (const finding of findings) {
    const key = `${finding.field} ${isFactoryField(finding.field) ? finding.value : plainNumber(finding.value)}`;
    const known = joined.get(key);
    if (!known) {
      joined.set(key, finding);
      continue;
    }
    const isNew = ({ id }: { id: string }) => known.sources.every((source) => source.id !== id);
    joined.set(key, {
      ...known,
      codes: [...new Set([...known.codes, ...finding.codes])],
      sources: [...known.sources, ...finding.sources.filter(isNew)],
    });
  }
  return [...joined.values()];
}

/** Runs every reader. One that fails or hangs does not stop the others. */
export async function runReaders(readers: LabelReader[], codes: LabelCode[]): Promise<Outcome> {
  if (codes.length === 0) return { findings: [], problems: [] };
  const login = readFactoryLabel(codes);
  if (login) return login;
  const outcomes = await Promise.all(readers.map((reader) => readWith(reader, codes)));
  return {
    findings: joinFindings(outcomes.flatMap(({ findings }) => findings)),
    problems: outcomes.flatMap(({ problems }) => problems),
  };
}
