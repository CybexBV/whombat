/**
 * Settings → Software development (Whombat docs/decisions/software.md): the switch, and which AI builds and reviews each
 * kind of coding work. Session ops too (`software.*`); a Whombat without them answers `unknown_op`.
 */
import { z } from 'zod';
import { Burrow } from '../domain/burrow.js';
import { CouncilProviderOption, CouncilSeatSetup } from '../domain/council.js';
import { SoftwareSetup, SoftwareSetupSaved, WorkKind } from '../domain/software.js';
import { EventId } from '../ids.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });

/** Where a saved model sits on the page, for marking one T3 Code can't run now. */
export const SoftwareModelPlace = z.discriminatedUnion('where', [
  z.object({ where: z.literal('builder'), kind: WorkKind }),
  z.object({ where: z.literal('fallback'), kind: WorkKind }),
  z.object({ where: z.literal('reviewer'), kind: WorkKind, index: z.number().int().min(0) }),
  z.object({ where: z.literal('council'), index: z.number().int().min(0) }),
]);
export type SoftwareModelPlace = z.infer<typeof SoftwareModelPlace>;

/**
 * The page: the switches, what is set, what T3 Code can run now (`options`; null when it isn't connected or can't be
 * reached, `t3` says which), the saved models it can't run now (`missing`; jobs take Default for them), the council T3
 * Code sits when none is set (`council`), and the repositories T3 Code's projects work in, for the finish lines.
 */
export const SoftwareResponse = z.object({
  on: z.boolean(),
  /** Whether projects run: the same as `on`. Kept for older apps. */
  projects: z.boolean(),
  /** Always true. Kept for older apps, which showed a switch of their own for projects. */
  projectsAllowed: z.boolean(),
  setup: SoftwareSetupSaved,
  options: z.array(CouncilProviderOption).nullable(),
  t3: z.enum(['ready', 'not_connected', 'unreachable']),
  missing: z.array(SoftwareModelPlace),
  council: z.array(CouncilSeatSetup),
  repos: z.array(z.string().max(200)).max(100),
});
export type SoftwareResponse = z.infer<typeof SoftwareResponse>;

export const SetSoftwareOnBody = z.strictObject({ on: z.boolean() });
export type SetSoftwareOnBody = z.infer<typeof SetSoftwareOnBody>;

export const SaveSoftwareBody = z.strictObject({
  setup: SoftwareSetup,
  /** A change previewed against a saved setup only applies while that setup is current. */
  expectedSetupHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type SaveSoftwareBody = z.input<typeof SaveSoftwareBody>;

export const softwareEndpoints = {
  get: endpoint({
    id: 'software.get',
    method: 'GET',
    path: '/burrows/:burrow/software',
    summary:
      'Settings → Software development: the switch and the projects switch, which AI builds and reviews each kind of coding work, the council when none is named, the standing rules, and what T3 Code can run now.',
    params: B,
    response: SoftwareResponse,
  }),
  setOn: endpoint({
    id: 'software.setOn',
    method: 'PUT',
    path: '/burrows/:burrow/software/on',
    summary:
      'Turn software development on or off (key burrow.manage). On also turns projects on where they may run (a Whombat that gets Beta updates); off turns projects off too, which pauses every project and keeps it as it is. 409 `not_connected` while T3 Code isn’t connected. Signs `burrow.software_changed` (System).',
    params: B,
    body: SetSoftwareOnBody,
    response: z.object({ burrow: Burrow, eventId: EventId.nullable() }),
  }),
  save: endpoint({
    id: 'software.save',
    method: 'PUT',
    path: '/burrows/:burrow/software',
    summary:
      'Keep Settings → Software development (key burrow.manage): each kind’s builder, reviewers, whether they must agree and its fallback; the council when none is named; the standing rules. A project keeps what it copied when its roadmap was approved. 400 (validation_failed) when a model is listed twice. Signs `burrow.software_setup_changed` (System).',
    params: B,
    body: SaveSoftwareBody,
    response: z.object({ setup: SoftwareSetupSaved, eventId: EventId.nullable() }),
  }),
} as const;
