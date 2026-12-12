/**
 * Home API 2.9: the builder on the Home box (HOM-226, HOM-227), which learns devices for `connectors.build.start`.
 * The owner or an admin starts a build. Only the owner signs in, with "Let Home learn devices" on (off until the owner
 * switches it on), and reaches only the AI provider, PyPI and GitHub, never the home network. The owner signs in with
 * their own Claude plan or Anthropic API key; Home never draws paid extra usage. Without an AI signed in, only
 * ready-made connectors can be added.
 *
 * Owners and admins read it (`builder.status`); the switch, signing in and signing out are the owner's. An asker
 * below 2.9 hears nothing of it.
 */
import { z } from 'zod';
import { Label, Timestamp } from '../common.js';
import { Build } from './connectors.js';

/** The first minor that tells this person whether they can stop the current build. */
export const HOME_BUILD_CANCEL_MINOR = 11;

/** Earlier apps recognise only the general sign-in or build failure. */
export const HOME_CLIENT_CHECK_MINOR = 12;

/** How the owner pays for a build: their Claude subscription, or an Anthropic API key. */
export const BUILDER_SIGNIN_METHODS = ['subscription', 'api_key'] as const;
export const BuilderSigninMethod = z.enum(BUILDER_SIGNIN_METHODS);
export type BuilderSigninMethod = z.infer<typeof BuilderSigninMethod>;

/** The AI providers a Home box learns with. */
export const BUILDER_PROVIDERS = ['claude'] as const;
export const BuilderProvider = z.enum(BUILDER_PROVIDERS);
export type BuilderProvider = z.infer<typeof BuilderProvider>;

export const BuilderSigninId = z.string().regex(/^bs_[A-Za-z0-9_-]{8,40}$/);
export type BuilderSigninId = z.infer<typeof BuilderSigninId>;

/** The AI the builder uses: none, one signing in, one signed in, or one whose sign-in ran out (sign in again). */
export const BuilderAi = z.discriminatedUnion('state', [
  z.object({ state: z.literal('signed_out') }),
  z.object({ state: z.literal('signing_in'), signin: BuilderSigninId, method: BuilderSigninMethod }),
  z.object({
    state: z.literal('signed_in'),
    provider: BuilderProvider,
    method: BuilderSigninMethod,
    /** The account's own label (its email or the key's name) as the provider gives it; null when it gives none. */
    account: z.string().trim().min(1).max(120).nullable(),
    since: Timestamp,
  }),
  z.object({ state: z.literal('expired'), provider: BuilderProvider, method: BuilderSigninMethod }),
]);
export type BuilderAi = z.infer<typeof BuilderAi>;

/**
 * Why no build can start now: the switch is off, no AI is signed in, a build runs, or the box has less than 1.5 GiB
 * free (HOM-228).
 */
export const BUILDER_CANNOT = ['learning_off', 'signed_out', 'build_running', 'low_memory'] as const;
export const BuilderCannot = z.enum(BUILDER_CANNOT);
export type BuilderCannot = z.infer<typeof BuilderCannot>;

export const BuilderStatus = z.object({
  /** "Let Home learn devices", off until the owner switches it on. */
  learning: z.boolean(),
  ai: BuilderAi,
  /** The build that runs, or the last one; null before the first. */
  build: Build.nullable(),
  /** From 2.11, true for the owner and the admin who started the running build. No person id leaves Home. */
  canCancel: z.boolean().optional(),
  /** Null when a build may start now. */
  cannot: BuilderCannot.nullable(),
  /** The version of the AI client the builder runs, pinned in the signed Home release; null before the first. */
  client: Label.nullable(),
});
export type BuilderStatus = z.infer<typeof BuilderStatus>;

export const BuilderLearningSetInput = z.strictObject({ on: z.boolean() });
export type BuilderLearningSetInput = z.infer<typeof BuilderLearningSetInput>;

/** Start signing in: with a subscription the owner opens the provider's page and brings back its code. */
export const BuilderSigninStartInput = z.strictObject({ method: BuilderSigninMethod });
export type BuilderSigninStartInput = z.infer<typeof BuilderSigninStartInput>;

/**
 * Why signing in didn't work: a wrong code or key, an account without a plan that covers it (`no_plan`), one that
 * would draw paid extra usage (`extra_usage_only`: Home never does), the provider unreachable, or too slow.
 */
export const BUILDER_SIGNIN_PROBLEMS = [
  'wrong_code',
  'wrong_key',
  'no_plan',
  'extra_usage_only',
  'unreachable',
  'client_unverified',
  'timed_out',
] as const;
export const BuilderSigninProblem = z.enum(BUILDER_SIGNIN_PROBLEMS);
export type BuilderSigninProblem = z.infer<typeof BuilderSigninProblem>;

/**
 * A sign-in. `waiting`: for a subscription, open `url` and bring back the code it shows; for a key, send the key.
 * `checking`: the Home box checks it with the provider. Then `signed_in`, `failed` (with `problem`) or `cancelled`.
 */
export const BuilderSignin = z.object({
  signin: BuilderSigninId,
  method: BuilderSigninMethod,
  state: z.enum(['waiting', 'checking', 'signed_in', 'failed', 'cancelled']),
  /** The provider's sign-in page, for a subscription; null for a key. */
  url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .nullable(),
  until: Timestamp,
  problem: BuilderSigninProblem.nullable(),
});
export type BuilderSignin = z.infer<typeof BuilderSignin>;

/** The code the provider's page showed, as the owner copied it. */
export const BuilderSigninCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9#_-]{6,256}$/);
/** An Anthropic API key; write-only, never shown again or put in a backup. */
export const BuilderApiKey = z
  .string()
  .trim()
  .regex(/^sk-ant-[A-Za-z0-9_-]{20,200}$/);

export const BuilderSigninSubmitInput = z.union([
  z.strictObject({ signin: BuilderSigninId, code: BuilderSigninCode }),
  z.strictObject({ signin: BuilderSigninId, apiKey: BuilderApiKey }),
]);
export type BuilderSigninSubmitInput = z.infer<typeof BuilderSigninSubmitInput>;

export const BuilderSigninRef = z.strictObject({ signin: BuilderSigninId });
