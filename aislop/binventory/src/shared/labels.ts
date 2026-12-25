/** A barcode found in a photo. The box is given in fractions of the photo, from 0 to 1. */
export type LabelCode = {
  text: string;
  /** For example Code128 or DataMatrix. */
  format: string;
  box: { x: number; y: number; width: number; height: number };
};

export type LabelFinding = {
  /** `identifier` is any other number that belongs to one unit only, such as a second serial number or a MAC address. */
  field: 'serialNumber' | 'partNumber' | 'vendor' | 'identifier' | 'name' | 'model';
  value: string;
  /** Indexes of the codes the value came from. */
  codes: number[];
  note?: string;
};

/** Works out what the codes on a label mean. A person confirms every finding before it is used. */
export type LabelReader = {
  id: string;
  name: string;
  read(codes: LabelCode[]): Promise<LabelFinding[]>;
};

export type LabelField = LabelFinding['field'];
export const REQUIRED_FIELDS = ['serialNumber', 'partNumber', 'vendor'] as const satisfies readonly LabelField[];

/** A finding together with every reader that came to it. */
export type SourcedFinding = LabelFinding & { sources: { id: string; name: string }[] };

/** What a code that no reader could explain might be. Without a field it is of no use for the form. */
export type CodeGuess = { field: LabelField | null; text: string };
