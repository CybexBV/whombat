/**
 * Home API 2.39: media steps in scenes. A scene may hold a few ordered media steps besides the values it sets, or media
 * steps only: film night dims the attic lights, turns the projector on, lowers the screen and picks the projector's
 * HDMI input. Each step names the operator's players exactly as a rule's step does (`media-steps.ts`): the player's
 * key, one action it offers and the room the step expects it in.
 *
 * - **Steps.** At most `SCENE_MEDIA_STEPS_MAX`, in the order they run, naming at most `MEDIA_FAN_OUT_MAX` players
 *   together. Each pins its player's room (`room`), so a player that moved refuses rather than act elsewhere. A room's
 *   scene acts only in that room: every step pins the scene's room and never joins players of other rooms
 *   (`crossRoom`); only a whole home's scene reaches several rooms.
 * - **Grant.** A scene's media steps act only under the scene's media grant, which an owner or admin gives after
 *   reading its review (`media.review`, `media.grant` with `{ scene }`), as a rule's do. Without one that covers a
 *   step, the step refuses (`no_grant`) and the scene's values and other steps go on.
 * - **Who runs them.** A person's press runs them within the grant and within what that person may do themselves now
 *   (their role, the player's permission Off or Ask me), and a rule that applies the scene within the grant (an Ask me
 *   player refuses there, `needs_confirm`). A linked Whombat's screen, and an app below 2.39, apply the scene's values
 *   only: its media steps never run for an asker that can't show them, and a scene of media steps only is refused
 *   there (`sceneApplyRefusal`).
 * - **A yes, bound to what was shown.** A person's scene row says which steps ask them first (`asks`: the player is
 *   Ask me for them) and a digest of the steps as shown (`digest`). A press says yes by naming that digest (`confirm`);
 *   a missing or other digest is no yes, so those steps refuse (`needs_confirm`) while the rest go on.
 * - **Each step once, in order.** Values are sent first, then the media steps one after another, each once. A step
 *   after one that turned a player on or moved a screen waits at most `SCENE_MEDIA_READY_SECONDS` for that player to
 *   say it is ready, else refuses (`busy`); a step after one on the same player that didn't go refuses (`cancelled`).
 *   The answer comes within `SCENE_MEDIA_RUN_SECONDS`: a step not started by then refuses (`cancelled`) and is never
 *   sent later. Nothing is queued for an offline player. `scenes.apply` answers each step's outcome (`media`) as
 *   `media.act` would; the same request id answers the first answer again and sends nothing.
 *
 * Older apps never lose a step or cause one they can't show: below 2.39 a scene row comes without its media steps, a
 * scene of media steps only isn't listed (`media-scene-for-minor.ts`), an edit of a scene with media steps is refused
 * (`sceneEditRefusal`), a rule draft can't newly apply such a scene (`sceneMediaDraftRefusal`), and no input may carry
 * a scene's media step or a yes (`sceneMediaInputAt`).
 */
import { z } from 'zod';
import { RoomId } from '../common.js';
import type { HomeApiVersion } from '../version.js';
import type { HomeCallName } from './calls.js';
import { MEDIA_AFTER_SENDING, MEDIA_FAN_OUT_MAX, MediaAct, MediaKey, MediaRefusal } from './media-steps.js';
import type { HomeRole } from './people.js';

/** The minor of major 2 that brings media steps in scenes. */
export const HOME_MEDIA_SCENE_MINOR = 39;

/** The most media steps one scene holds. */
export const SCENE_MEDIA_STEPS_MAX = 8;
/** The longest a step waits for a player an earlier step of the same press turned on or moved to say it is ready. */
export const SCENE_MEDIA_READY_SECONDS = 30;
/** The longest one press's media steps take; a step not started by then refuses and is never sent later. */
export const SCENE_MEDIA_RUN_SECONDS = 60;

/** One media step of a scene: the operator's player, one action it offers and the room the step expects it in. */
export const SceneMediaStep = z.strictObject({
  player: MediaKey,
  act: MediaAct,
  /** The room the step expects the player in; it refuses rather than act in another. */
  room: RoomId,
});
export type SceneMediaStep = z.infer<typeof SceneMediaStep>;

/** The players a step names itself: its player, a group join's leader and members, a group leave's members. */
export function sceneMediaStepPlayers(step: SceneMediaStep): string[] {
  const named = [step.player];
  if (step.act.kind === 'group_join') named.push(step.act.leader, ...step.act.members);
  if (step.act.kind === 'group_leave') named.push(...step.act.members);
  return [...new Set(named)];
}

/** A scene's media steps, in the order they run. */
export const SceneMediaSteps = z
  .array(SceneMediaStep)
  .min(1)
  .max(SCENE_MEDIA_STEPS_MAX)
  .refine(
    (steps) => new Set(steps.flatMap(sceneMediaStepPlayers)).size <= MEDIA_FAN_OUT_MAX,
    'at most 16 players together',
  );
export type SceneMediaSteps = z.infer<typeof SceneMediaSteps>;

/**
 * A digest of a scene's media steps as the Home box shows them: the scene, its room, each step in order and each
 * named player's room and identity. It changes whenever any of those does. The same form as an operation review's.
 */
export const SceneMediaDigest = z.string().regex(/^[0-9a-f]{32}$/);
export type SceneMediaDigest = z.infer<typeof SceneMediaDigest>;

const StepIndex = z
  .int()
  .min(0)
  .max(SCENE_MEDIA_STEPS_MAX - 1);

/**
 * A scene's media steps as a person reads them in its row. `asks`: the steps whose player is Ask me for this person,
 * which run on a press only with their yes (`confirm` naming `digest`). `granted`: the scene's media grant covers every
 * step now; without it they refuse (`no_grant`) and the scene's values still apply.
 */
export const SceneMediaView = z
  .strictObject({
    steps: SceneMediaSteps,
    digest: SceneMediaDigest,
    asks: z.array(StepIndex).max(SCENE_MEDIA_STEPS_MAX),
    granted: z.boolean(),
  })
  .refine(
    (m) => m.asks.every((i, at) => i < m.steps.length && (at === 0 || (m.asks[at - 1] as number) < i)),
    'each step that asks once, in order',
  );
export type SceneMediaView = z.infer<typeof SceneMediaView>;

/**
 * Where a scene's media steps don't fit its room, as paths below `base`: in a room's scene a step pinned to another
 * room (`room`) or joining players of other rooms (`act.crossRoom`). A whole home's scene (`room: null`) may do both.
 */
export function sceneMediaRoomProblems(
  room: string | null,
  steps: readonly SceneMediaStep[] | undefined,
  base: readonly (string | number)[] = ['media'],
): (string | number)[][] {
  if (room === null || steps === undefined) return [];
  const out: (string | number)[][] = [];
  for (const [i, step] of steps.entries()) {
    if (step.room !== room) out.push([...base, i, 'room']);
    if (step.act.kind === 'group_join' && step.act.crossRoom) out.push([...base, i, 'act', 'crossRoom']);
  }
  return out;
}

/**
 * What an app offers about scenes' media steps on one Home box, at the minor agreed with it: below 2.39 nothing
 * (`older`: a scene is its values, and no scene editor offers a media step); else everyone sees a scene's media steps
 * and each press's outcomes, and owners and admins, who draft scenes, may put media steps in them (`edit`). Reviewing
 * and granting them is as `mediaView` says.
 */
export function sceneMediaView(
  minor: number,
  asker: { readonly role: HomeRole },
): { readonly view: 'older' } | { readonly view: 'shown'; readonly edit: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_MEDIA_SCENE_MINOR) return { view: 'older' };
  return { view: 'shown', edit: asker.role === 'owner' || asker.role === 'admin' };
}

/* A press ------------------------------------------------------------------------------------------------------- */

/** How one media step of a press went: `media.act`'s outcomes, at the step's place. */
export const SCENE_MEDIA_STATUSES = ['confirmed', 'sent', 'refused', 'failed'] as const;

/**
 * One media step of a press: sent and read back (`confirmed`), sent only (`sent`), not sent (`refused`, with why), or
 * gone wrong (`failed`, with why, `uncertain` when it was sent and may have acted).
 */
export const SceneMediaOutcome = z
  .strictObject({
    index: StepIndex,
    player: MediaKey,
    status: z.enum(SCENE_MEDIA_STATUSES),
    why: MediaRefusal.nullable(),
    uncertain: z.boolean(),
  })
  .refine(
    (o) => (o.why !== null) === (o.status === 'refused' || o.status === 'failed'),
    'why, when it didn’t go',
  )
  .refine((o) => !o.uncertain || o.status === 'failed', 'only a failure after sending is uncertain')
  .refine(
    (o) => o.status !== 'refused' || o.why === null || !MEDIA_AFTER_SENDING.includes(o.why),
    'a refusal sent nothing',
  );
export type SceneMediaOutcome = z.infer<typeof SceneMediaOutcome>;

/** Every media step of a press, in order, each once. */
export const SceneMediaOutcomes = z
  .array(SceneMediaOutcome)
  .min(1)
  .max(SCENE_MEDIA_STEPS_MAX)
  .refine((all) => all.every((o, at) => o.index === at), 'every step, in order');

/** Whether a press's outcome word fits its steps: `partly` if one didn't go, not `confirmed` if one was only sent. */
export function sceneApplyOutcomeFits(
  outcome: 'confirmed' | 'on_its_way' | 'partly',
  media: readonly Pick<SceneMediaOutcome, 'status'>[] | undefined,
): boolean {
  if (media === undefined) return true;
  if (media.some((m) => m.status === 'refused' || m.status === 'failed')) return outcome === 'partly';
  if (media.some((m) => m.status === 'sent')) return outcome !== 'confirmed';
  return true;
}

/**
 * The outcome word of a press from its values and media steps: `partly` when anything was refused, failed or not
 * confirmed; `on_its_way` when the rest is, or was only sent; else `confirmed`.
 */
export function sceneApplyOutcome(
  values: readonly { readonly outcome: 'confirmed' | 'on_its_way' | 'not_confirmed' | 'refused' }[],
  media: readonly Pick<SceneMediaOutcome, 'status'>[] = [],
): 'confirmed' | 'on_its_way' | 'partly' {
  if (
    values.some((v) => v.outcome === 'not_confirmed' || v.outcome === 'refused') ||
    media.some((m) => m.status === 'refused' || m.status === 'failed')
  ) {
    return 'partly';
  }
  if (values.some((v) => v.outcome === 'on_its_way') || media.some((m) => m.status === 'sent'))
    return 'on_its_way';
  return 'confirmed';
}

/* Who applies a scene -------------------------------------------------------------------------------------------- */

/** Who applies a scene: a person in an app at `minor`, a linked Whombat's screen at `minor`, or a rule's run. */
export type SceneApplier =
  | { readonly by: 'person'; readonly minor: number }
  | { readonly by: 'screen'; readonly minor: number }
  | { readonly by: 'rule' };

/**
 * Whether a scene's media steps run for this applier: for a person whose app shows them (2.39 on) and for a rule's
 * run, each within the scene's grant. Never from a linked Whombat's screen, which can't act on a player, and never for
 * an older app, which can't show them: those apply the scene's values only.
 */
export function sceneMediaRunsFor(applier: SceneApplier): boolean {
  if (applier.by === 'rule') return true;
  if (applier.by === 'screen') return false;
  return Number.isSafeInteger(applier.minor) && applier.minor >= HOME_MEDIA_SCENE_MINOR;
}

/**
 * `scenes.apply` of a scene that sets no value and whose media steps don't run for this applier: refused, since such
 * a press would do nothing it can show. An app below 2.39 hears `unsupported_version` (its person updates the app); a
 * screen hears the refusal it hears for a scene that isn't its own (`not_on_this_screen`). Null when the press goes.
 */
export function sceneApplyRefusal(
  scene: { readonly sets: readonly unknown[]; readonly media?: readonly unknown[] | null | undefined },
  applier: SceneApplier,
  homeBox: HomeApiVersion,
):
  | { code: 'unsupported_version'; homeBox: HomeApiVersion; whoMustUpdate: 'whombat' }
  | { code: 'not_controllable'; value: 'home.scene'; why: 'not_on_this_screen' }
  | null {
  if (scene.sets.length > 0 || !scene.media?.length || sceneMediaRunsFor(applier)) return null;
  return applier.by === 'screen'
    ? { code: 'not_controllable', value: 'home.scene', why: 'not_on_this_screen' }
    : { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
}

/* Older askers --------------------------------------------------------------------------------------------------- */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Where an input holds what only 2.39 sends: a scene draft's media steps (`media`) or a press's yes (`confirm`). Null
 * when it holds neither. An asker below 2.39 sending one is refused there (`invalid_input`), so it can never make a
 * scene act on a player.
 */
export function sceneMediaInputAt(call: HomeCallName, input: unknown): string | null {
  if (!isObject(input)) return null;
  if (call === 'scenes.draft' && input.media !== undefined) return 'media';
  if (call === 'scenes.apply' && input.confirm !== undefined) return 'confirm';
  return null;
}

/** The deepest a draft is searched for the scenes it applies; rule and flow bodies nest far less. */
const DEPTH_MAX = 32;
const SCENE_ID = /^hs_[a-z2-7]{16}$/;

/** Every scene a draft or a stored body applies, wherever it names one (`scene`), each once, in the order found. */
export function scenesNamedIn(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > DEPTH_MAX) return out;
  if (Array.isArray(value)) {
    for (const v of value) scenesNamedIn(v, depth + 1, out);
    return out;
  }
  if (!isObject(value)) return out;
  for (const [key, v] of Object.entries(value)) {
    if (key === 'scene' && typeof v === 'string' && SCENE_ID.test(v)) {
      if (!out.includes(v)) out.push(v);
    } else scenesNamedIn(v, depth + 1, out);
  }
  return out;
}

/**
 * A rule's, flow's or template's draft from an asker below 2.39 that newly applies a scene with media steps: refused
 * (`unsupported_version`), since the asker saw that scene without them and would add an effect it never showed. A
 * scene the stored body already applied stays as it was, so an older app may still edit around it. Null when the draft
 * may go on.
 */
export function sceneMediaDraftRefusal(
  draft: unknown,
  stored: unknown,
  scenesWithMedia: ReadonlySet<string>,
  askerMinor: number,
  homeBox: HomeApiVersion,
): { code: 'unsupported_version'; homeBox: HomeApiVersion; whoMustUpdate: 'whombat' } | null {
  if (askerMinor >= HOME_MEDIA_SCENE_MINOR || scenesWithMedia.size === 0) return null;
  const had = new Set(scenesNamedIn(stored));
  const adds = scenesNamedIn(draft).some((scene) => scenesWithMedia.has(scene) && !had.has(scene));
  return adds ? { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' } : null;
}

/** Whether a scene's stored media steps make it one an asker at `askerMinor` can't edit without losing them. */
export function sceneMediaNeedsMinor(
  media: readonly unknown[] | null | undefined,
  askerMinor: number,
): boolean {
  return (media?.length ?? 0) > 0 && askerMinor < HOME_MEDIA_SCENE_MINOR;
}
