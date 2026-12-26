import { moveQuestion } from '../shared/move.js';
import type { Thing } from '../shared/types.js';
import { Question } from './dialog.js';

interface MoveQuestionProps {
  thing: Thing;
  to: Thing | null;
  onAnswer: (isYes: boolean) => void;
}

export const MoveQuestion = ({ thing, to, onAnswer }: MoveQuestionProps) => (
  <Question question={moveQuestion(thing, to) ?? ''} yes="Move" isHarmless onAnswer={onAnswer} />
);
