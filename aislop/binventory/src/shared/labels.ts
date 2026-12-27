/** A barcode found in a photo. The box is given in fractions of the photo, from 0 to 1. */
export type LabelCode = {
  text: string;
  gs1?: boolean;
  /** For example Code128 or DataMatrix. */
  format: string;
  box: { x: number; y: number; width: number; height: number };
};

export const FACTORY_FIELDS = ['factoryUsername', 'factoryPassword', 'factoryHostname'] as const;
export type FactoryField = (typeof FACTORY_FIELDS)[number];
export const isFactoryField = (field: string): field is FactoryField => FACTORY_FIELDS.some((each) => each === field);

/**
 * What a value on a label can be. `assetTag` is a number that the owner gave the unit, and `identifier` is any other
 * number that belongs to one unit only, such as a second serial number or a MAC address.
 */
export const LABEL_FIELDS = ['serialNumber', 'assetTag', 'identifier', 'partNumber', 'vendor', 'name', 'model', ...FACTORY_FIELDS] as const;
export type LabelField = (typeof LABEL_FIELDS)[number];

export type LabelFinding = {
  field: LabelField;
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

export const REQUIRED_FIELDS = ['serialNumber', 'partNumber', 'vendor'] as const satisfies readonly LabelField[];

/** A finding together with every reader that came to it. */
export type SourcedFinding = LabelFinding & { sources: { id: string; name: string }[] };

/** What a code that no reader could explain might be. Without a field it is of no use for the form. */
export type CodeGuess = { field: LabelField | null; text: string };
