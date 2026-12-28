import { z } from 'zod';

export const assistantInput = z.strictObject({
  name: z.string().regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, 'Use printable characters only.').trim().min(1).max(50),
  access: z.enum(['look', 'change']),
});

export type AssistantInput = z.infer<typeof assistantInput>;

export interface AssistantQuestion {
  name: string;
  redirectUri: string;
  person: string;
  households: { id: number; name: string }[];
  current: number;
}

export interface AssistantToken extends AssistantInput {
  id: number;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  revokedAt: number | null;
}
