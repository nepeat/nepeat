import { useRef } from 'preact/hooks';
import { moveQuestion } from '../shared/move.js';
import type { Thing } from '../shared/types.js';
import { Dialog } from './dialog.js';

interface MoveQuestionProps {
  thing: Thing;
  to: Thing | null;
  onAnswer: (isYes: boolean) => void;
}

/** Nothing has the focus, so the Enter at the end of a scan does not answer it. */
export function MoveQuestion({ thing, to, onAnswer }: MoveQuestionProps) {
  const isAnswered = useRef(false);
  // The browser tells that a dialog was closed one frame later, which is too late for a scan that follows at once.
  const answer = (isYes: boolean) => {
    if (isAnswered.current) return;
    isAnswered.current = true;
    onAnswer(isYes);
  };
  return (
    <Dialog title={moveQuestion(thing, to) ?? ''} focusNothing onClose={() => answer(false)}>
      {(close) => (
        <div class="buttons sticky">
          <button
            type="button"
            onClick={() => {
              close();
              answer(false);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            onClick={() => {
              close();
              answer(true);
            }}
          >
            Move
          </button>
        </div>
      )}
    </Dialog>
  );
}
