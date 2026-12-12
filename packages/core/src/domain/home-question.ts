import { z } from 'zod';
import { ConversationId, PrincipalId } from '../ids.js';

/** The app chooses an existing private Chat. No Home identifiers or permission travel with the question. */
export const HomeTopic = z.enum(['energy', 'device', 'control', 'rule']);
export type HomeTopic = z.infer<typeof HomeTopic>;
export const HomeQuestion = z.strictObject({
  topic: HomeTopic,
  chat: ConversationId,
  assistant: PrincipalId,
});

const days = z
  .array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']))
  .min(1)
  .max(7)
  .refine((list) => new Set(list).size === list.length)
  .optional();
const value = z.union([z.boolean(), z.number().finite()]);

/** Inert suggestions for the one value picked in the app. No target, command, program or rule body. */
export const HomeProposal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('control'), value }),
  z.strictObject({
    kind: z.literal('rule'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[\p{L}\p{M}\p{N} ’'.,()–-]+$/u),
    when: z.discriminatedUnion('on', [
      z.strictObject({ on: z.literal('time'), at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), days }),
      z.strictObject({
        on: z.literal('sun'),
        event: z.enum(['sunrise', 'sunset']),
        offset: z.number().int().min(-240).max(240),
        days,
      }),
    ]),
    value,
  }),
]);
export type HomeProposal = z.infer<typeof HomeProposal>;
