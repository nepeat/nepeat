export interface Field {
  name: string;
  value: string;
  /** Hidden until asked for. */
  secret?: boolean;
  /** A check that failed. */
  bad?: boolean;
}

export interface Card {
  title: string;
  fields: Field[];
  /** The raw text holds something that must not be shown unasked. */
  secret?: boolean;
  /** An http address that the person may open. */
  link?: string;
}

export const field = (name: string, value: string, more: Omit<Field, 'name' | 'value'> = {}): Field => ({ name, value, ...more });
