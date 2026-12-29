/** Japanese and Chinese letters, with their punctuation and wide forms. The label fonts have none of them. */
const EASTERN = /[\p{Script=Han}\p{Script=Bopomofo}\u3001-\u30ff\u31f0-\u33ff\uff01-\uff9f\uffe0-\uffe6]/u;
/** No line starts with one of these, or ends with one of those below. */
const NOT_FIRST = /^[)\]},.:;!?…%、。，．・：；！？）］｝〕〉》」』】’”ー々〻゛゜ゝゞヽヾぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ～〜℃]/;
const NOT_LAST = /[([{（［｛〔〈《「『【‘“]$/;
const CLOSED = /[、。，．・：；！？）］｝〕〉》」』】]$/;

export const isEastern = (text: string) => EASTERN.test(text);

const segments = (text: string, granularity: 'grapheme' | 'word') =>
  Array.from(new Intl.Segmenter('ja', { granularity }).segment(text), ({ segment }) => segment);

/** Letters that take several characters, such as one with a mark of its own, stay whole. */
export const lettersOf = (text: string) => isEastern(text) ? segments(text, 'grapheme') : [...text];

/** Whether a line may end here without a hyphen. */
export function canPart(before: string, after: string): boolean {
  const [last, first] = [[...before].at(-1) ?? '', [...after][0] ?? ''];
  return (isEastern(last) || isEastern(first)) && !NOT_FIRST.test(after) && !NOT_LAST.test(before);
}

interface Word {
  text: string;
  /** What stands before it in a line. */
  gap: '' | ' ';
}

/** A dictionary also cuts loanwords into pieces, such as ルー and ター. */
const isLoanword = (before: string, after: string) => /[ァ-ヺー]$/.test(before) && /^[ァ-ヺ]/.test(after) &&
  (/^.{1,2}$/.test(after) || /(^|[^ァ-ヺー]).{1,2}$/.test(before));

export const joined = (words: Word[]) => words.map(({ gap, text }) => gap + text).join('');

/** Japanese and Chinese words have no spaces between them. One of a single letter, such as a particle, stays with its neighbor. */
export function wordsOf(text: string): Word[] {
  return text.split(/\s+/).filter(Boolean).flatMap((whole) => {
    const words: string[] = [];
    for (const word of isEastern(whole) ? segments(whole, 'word') : [whole]) {
      const before = words.at(-1);
      const isAlone = (text: string) => lettersOf(text).length === 1 && !NOT_LAST.test(text);
      const belongs = (before: string) => !CLOSED.test(before) && (isAlone(word) || (words.length === 1 && isAlone(before)) || isLoanword(before, word));
      if (before !== undefined && (!canPart(before, word) || belongs(before))) {
        words[words.length - 1] += word;
      } else {
        words.push(word);
      }
    }
    return words.map((text, at): Word => ({ text, gap: at === 0 ? ' ' : '' }));
  });
}
