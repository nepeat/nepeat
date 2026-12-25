/** How bytes get to a printer and back. Everything else about printing works with any implementation of this. */
export interface PrinterLink {
  name: string;
  send(data: Uint8Array): Promise<void>;
  /** Asks a question and returns the first bytes of the answer, or null when none comes in time. */
  ask(question: string): Promise<Uint8Array | null>;
  close(): Promise<void>;
}
