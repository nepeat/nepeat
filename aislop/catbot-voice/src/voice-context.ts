import type { llm } from '@livekit/agents';
import { z } from 'zod';

export function recentDialogue(history: llm.ChatContext) {
  return history.items.flatMap(item =>
    item.type === 'message' && (item.role === 'user' || item.role === 'assistant') && item.textContent
      ? [{ role: item.role, text: item.textContent.slice(0, 750), interrupted: item.interrupted }] : []
  ).slice(-8);
}

export const handoffSchema = z.object({
  time: z.string().datetime(),
  from: z.string().max(100).optional(),
  recent: z.array(z.object({
    role: z.enum(['user', 'assistant']), text: z.string().max(750), interrupted: z.boolean().optional(),
  })).max(8),
  summary: z.string().max(600).optional(),
});

export type VoiceHandoff = z.infer<typeof handoffSchema>;
