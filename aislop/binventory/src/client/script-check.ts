import { parse, type AnyNode, type ObjectExpression, type ReturnStatement } from 'acorn';
import { FIELD_NAMES } from '../shared/scripts.js';

export interface Mistake {
  from: number;
  to: number;
  line: number;
  message: string;
}

const START = "(function (codes) { 'use strict';\n";
const FIELDS = Object.keys(FIELD_NAMES);

const isNode = (value: unknown): value is AnyNode => typeof (value as AnyNode | null)?.type === 'string';

/** Every return of the script itself, and not those of functions inside it. */
function returnsOf(node: AnyNode): ReturnStatement[] {
  if (node.type === 'ReturnStatement') return [node];
  if (/Function/.test(node.type)) return [];
  return Object.values(node).flat().filter(isNode).flatMap(returnsOf);
}

const isWrongType = (node: AnyNode): boolean =>
  (node.type === 'Literal' && node.value !== null && typeof node.value !== 'string') || node.type === 'ObjectExpression';

function mistakesIn({ properties }: ObjectExpression): { node: AnyNode; message: string }[] {
  return properties.flatMap((property) => {
    if (property.type !== 'Property' || property.computed) return [];
    const { key, value } = property;
    const name = key.type === 'Identifier' ? key.name : String((key as { value?: unknown }).value);
    if (!FIELDS.includes(name)) return [{ node: key, message: `“${name}” is not a field. Use ${FIELDS.join(', ')}` }];
    const values = value.type === 'ArrayExpression' ? value.elements.filter((each) => each !== null) : [value];
    return values.filter(isWrongType).map((node) => ({ node, message: `${name} must be text or a list of texts` }));
  });
}

/** Finds what is wrong with a script without running it. */
export function checkScript(source: string): Mistake[] {
  const at = (from: number, to: number, message: string): Mistake => {
    const start = Math.max(0, Math.min(from - START.length, source.trimEnd().length - 1));
    const end = Math.min(Math.max(to - START.length, start + 1), source.length);
    return { from: start, to: end, line: source.slice(0, start).split('\n').length, message };
  };
  try {
    const { body } = parse(`${START}${source}\n})`, { ecmaVersion: 2024 });
    const [statement] = body;
    if (statement?.type !== 'ExpressionStatement' || statement.expression.type !== 'FunctionExpression') return [];
    return returnsOf(statement.expression.body).flatMap(({ argument }) => {
      if (argument?.type === 'ObjectExpression') {
        return mistakesIn(argument).map(({ node, message }) => at(node.start, node.end, message));
      }
      if (argument?.type !== 'ArrayExpression' && !(argument?.type === 'Literal' && argument.value !== null)) return [];
      return [at(argument.start, argument.end, 'Return null or an object')];
    });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const { pos } = error as SyntaxError & { pos: number };
    const word = /^[\w$]*/.exec(source.slice(pos - START.length))![0];
    const isAtEnd = pos - START.length >= source.trimEnd().length;
    const message = error.message.replace(/ \(\d+:\d+\)$/, '');
    return [at(pos, pos + word.length, isAtEnd ? 'The script ends too early. Is a bracket or quote missing?' : message)];
  }
}
