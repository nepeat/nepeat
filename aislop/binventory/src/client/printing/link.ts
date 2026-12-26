/** How bytes get to a printer and back. Everything else about printing works with any implementation of this. */
export interface PrinterLink {
  name: string;
  send(data: Uint8Array): Promise<void>;
  /**
   * Asks a question and returns the answer, or null when none comes in time. Without `isWhole` the first bytes are the
   * answer. With it, more are added until it is true or nothing more comes.
   */
  ask(question: string, isWhole?: (answer: Uint8Array) => boolean): Promise<Uint8Array | null>;
  close(): Promise<void>;
}
