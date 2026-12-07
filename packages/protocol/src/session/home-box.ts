/**
 * Whombat Home session operation envelope (docs/decisions/home.md): one shared request (`homeBox.call`) carrying
 * `@whombat/home-api`'s `HomeCall` in and `HomeAnswer` out. Kept in `@whombat/protocol` without adding a dependency on
 * `@whombat/home-api`; `packages/home-api/test/names.test.ts` checks the two shapes stay identical.
 */
import { z } from 'zod';

const HomeApiVersionShape = z.object({
  major: z.number().int().min(1).max(65_535),
  minor: z.number().int().min(0).max(65_535),
});

const HomeTimestamp = z.iso.datetime({ offset: true });
const WhoMustUpdate = z.enum(['whombat', 'home_box']);

const HomeErrorShape = z.discriminatedUnion('code', [
  z.object({ code: z.literal('not_paired') }),
  z.object({ code: z.literal('unreachable'), since: HomeTimestamp }),
  z.object({
    code: z.literal('unsupported_version'),
    homeBox: HomeApiVersionShape,
    whoMustUpdate: WhoMustUpdate,
  }),
  z.object({ code: z.literal('unknown_call'), call: z.string().max(64) }),
  z.object({ code: z.literal('owners_only') }),
  z.object({
    code: z.literal('not_found'),
    what: z.enum(['room', 'device', 'value', 'difference', 'preview', 'backup']),
  }),
  z.object({ code: z.literal('invalid_input'), paths: z.array(z.string().max(120)).max(8) }),
  z.object({ code: z.literal('no_box_waiting') }),
  z.object({ code: z.literal('wrong_letters') }),
  z.object({ code: z.literal('too_many_tries'), until: HomeTimestamp }),
  z.object({ code: z.literal('already_paired') }),
  z.object({ code: z.literal('expired') }),
  z.object({ code: z.literal('busy'), until: HomeTimestamp }),
  z.object({
    code: z.literal('home_assistant'),
    problem: z.enum(['not_connected', 'unreachable', 'refused', 'not_admin', 'no_knx']),
  }),
  z.object({ code: z.literal('too_big') }),
  z.object({
    code: z.literal('import_source'),
    source: z.enum(['github', 'upload']),
    problem: z.enum(['unreadable', 'not_found', 'too_big', 'no_config']),
  }),
  z.object({ code: z.literal('wrong_recovery_code') }),
]);

/** Input of `homeBox.call`: matches `@whombat/home-api` `HomeCall`. */
export const HomeBoxCallInput = z.object({
  api: HomeApiVersionShape,
  lang: z.enum(['en', 'nl']),
  call: z.string().regex(/^[a-z][a-zA-Z]{0,31}(?:\.[a-z][a-zA-Z]{0,31}){0,2}$/),
  input: z.unknown(),
});
export type HomeBoxCallInput = z.infer<typeof HomeBoxCallInput>;

/** Output of `homeBox.call`: matches `@whombat/home-api` `HomeAnswer`. */
export const HomeBoxCallOutput = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), api: HomeApiVersionShape, output: z.unknown() }),
  z.object({ ok: z.literal(false), api: HomeApiVersionShape, error: HomeErrorShape }),
]);
export type HomeBoxCallOutput = z.infer<typeof HomeBoxCallOutput>;
