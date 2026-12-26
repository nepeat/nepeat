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
  const isYes = useRef(false);
  return (
    <Dialog title={moveQuestion(thing, to) ?? ''} focusNothing onClose={() => onAnswer(isYes.current)}>
      {(close) => (
        <div class="buttons sticky">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            onClick={() => {
              isYes.current = true;
              close();
            }}
          >
            Move
          </button>
        </div>
      )}
    </Dialog>
  );
}
