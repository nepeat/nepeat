export const SCANNED = 1;
export const ATTRIBUTE_TYPES = ['boolean', 'text', 'number', 'date'] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

export interface Attribute {
  id: number;
  name: string;
  type: AttributeType;
  things: number;
}

export type AttributeValue = Omit<Attribute, 'things'> & { value: string };
export type AttributeEdit = Pick<Attribute, 'id'> & { value: string | null; keepAnyway?: boolean };
export type NewAttributeEdit = Pick<Attribute, 'name' | 'type'> & { value: string; keepAnyway?: boolean };
