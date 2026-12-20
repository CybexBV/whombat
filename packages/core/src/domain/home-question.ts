import { z } from 'zod';
import { ConversationId, PrincipalId } from '../ids.js';
import { HomeConnectorRequest } from './home-connector.js';

export * from './home-connector.js';

/** The app chooses an existing private Chat. No Home identifiers or permission travel with the question. */
export const HomeTopic = z.enum(['energy', 'device', 'control', 'rule']);
export type HomeTopic = z.infer<typeof HomeTopic>;
export const HomeQuestion = z
  .strictObject({
    topic: HomeTopic,
    chat: ConversationId,
    assistant: PrincipalId,
    /** A device question with a reviewed connector preview. Older apps still recognise the topic. */
    connector: HomeConnectorRequest.optional(),
  })
  .refine((q) => !q.connector || q.topic === 'device');

const days = z
  .array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']))
  .min(1)
  .max(7)
  .refine((list) => new Set(list).size === list.length)
  .optional();
const value = z.union([z.boolean(), z.number().finite()]);
const name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{M}\p{N} ’'.,()–-]+$/u);
const time = z.strictObject({
  on: z.literal('time'),
  at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  days,
});
const sun = z.strictObject({
  on: z.literal('sun'),
  event: z.enum(['sunrise', 'sunset']),
  offset: z.number().int().min(-240).max(240),
  days,
});

/** Inert suggestions for the one value picked in the app. No target, command, program or rule body. */
export const HomeProposal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('control'), value }),
  z.strictObject({
    kind: z.literal('rule'),
    name,
    when: z.discriminatedUnion('on', [time, sun]),
    value,
  }),
]);
export type HomeProposal = z.infer<typeof HomeProposal>;

/** The home's modes as a routine may name them. */
export const HomeRoutineMode = z.enum(['home', 'away', 'night', 'holiday']);
/**
 * A control the app listed in the question, by its place in that list (`c1` is the first). Only the app that asked
 * knows what it stands for.
 */
export const HomeRoutineControl = z.string().regex(/^c(?:[1-9]|[12]\d|3[0-2])$/);
/**
 * Parts of a request a routine can't do, so the person sees each one instead of a quietly shorter automation: arming
 * or disarming the alarm, locks, opening doors, gates, windows or valves, a phone message, cameras, media, a device
 * that wasn't listed, more steps than one automation takes, a condition the routine can't check, or anything else.
 */
export const HOME_ROUTINE_MISSING = [
  'alarm',
  'lock',
  'open',
  'notify',
  'camera',
  'media',
  'device',
  'more',
  'condition',
  'other',
] as const;
export const HomeRoutineMissing = z.enum(HOME_ROUTINE_MISSING);
export type HomeRoutineMissing = z.infer<typeof HomeRoutineMissing>;
const RoutineStep = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('set'), control: HomeRoutineControl, value }),
  z.strictObject({ do: z.literal('mode'), to: HomeRoutineMode }),
]);

/**
 * An inert suggestion for a new automation with several steps, for a question that listed several controls. The steps
 * name the listed controls only by their place; the app finds them again, Home drafts the automation and the person
 * saves it switched off. Each control and the mode at most once.
 */
export const HomeRoutine = z
  .strictObject({
    name,
    when: z.discriminatedUnion('on', [
      time,
      sun,
      z.strictObject({
        on: z.literal('presence'),
        who: z.enum(['everyone', 'anyone']),
        change: z.enum(['arrives', 'leaves']),
      }),
      z.strictObject({ on: z.literal('mode'), to: HomeRoutineMode }),
    ]),
    /** Not while the home's mode says guests are there. */
    unlessGuests: z.literal(true).optional(),
    steps: z.array(RoutineStep).min(1).max(16),
    missing: z.array(HomeRoutineMissing).max(HOME_ROUTINE_MISSING.length).optional(),
  })
  .refine(({ steps, missing = [] }) => {
    const controls = steps.flatMap((s) => (s.do === 'set' ? [s.control] : []));
    return (
      new Set(controls).size === controls.length &&
      steps.filter((s) => s.do === 'mode').length <= 1 &&
      new Set(missing).size === missing.length
    );
  });
export type HomeRoutine = z.infer<typeof HomeRoutine>;
