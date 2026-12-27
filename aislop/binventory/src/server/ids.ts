import { randomInt } from 'node:crypto';
import { ID_CHARACTERS, ID_LENGTH, isWholeId } from '../shared/codes.js';

/** An ID that nobody can guess. Whether its start is free is for the database to say. */
export function randomId(): string {
  for (;;) {
    const id = Array.from({ length: ID_LENGTH }, () => ID_CHARACTERS[randomInt(ID_CHARACTERS.length)]).join('');
    if (isWholeId(id)) return id;
  }
}
