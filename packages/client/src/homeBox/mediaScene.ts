/**
 * Players and screens in scenes (Home API 2.39, `docs/contracts/home-media.md` “Media in scenes”) in the apps: who sees
 * and edits a scene's player steps, the editor's form of them (read from the scene and written back exactly), what a
 * person may pick for a room's or the whole home's scene, what keeps the steps from being drafted, whether a press asks
 * first, and how each step of a press went. Pure: the web, the phone and their tests share it; `mediaScenesReact.ts`
 * presses and asks.
 *
 * - Only a Home box at 2.39 or later hears of a scene's player steps. Below it the apps offer none, never send `media`
 *   or `confirm`, and a scene is its values (`homeSceneMediaAccess`, `homeMediaScenesSpoken`).
 * - A step pins its player's room. A room's scene offers only that room's players and never lets players of other rooms
 *   join; a whole home's scene pins each step to the room its player is in when it's chosen.
 * - The form keeps each step exactly as the scene has it: its player, action and room. Nothing is filled in for the
 *   person or dropped, so renaming a scene keeps its steps.
 * - A press asks first when the scene's row says steps ask this person (`asks`). Only their yes sends `confirm`, the
 *   digest of the steps shown, and only for that press. A phone's home-screen widget never asks and never says yes.
 */

import { formatLocaleList } from '@whombat/core/i18n';
import {
  HOME_MEDIA_SCENE_MINOR,
  type HomeRole,
  MEDIA_FAN_OUT_MAX,
  type MediaActKind,
  MediaKey,
  type MediaRefusal,
  SCENE_MEDIA_STEPS_MAX,
  type SceneMediaOutcome,
  type SceneMediaStep,
  SceneMediaSteps,
  type SceneMediaView,
  type SceneRow,
  sceneMediaStepPlayers,
  sceneMediaView,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_MEDIA_SCENE_WORDS } from '../i18n/messages/homeMediaScenes';
import {
  type HomeMediaActForm,
  type HomeMediaChoice,
  type HomeMediaChoices,
  type HomeMediaNames,
  type HomeMediaWhy,
  homeBlankMediaAct,
  homeMediaActFormOf,
  homeMediaActInput,
  homeMediaActText,
  homeMediaKindsFor,
  homeMediaOfferProblem,
  homeMediaWords,
  NO_MEDIA_NAMES,
} from './mediaSteps';
import type { HomeViewOptions } from './when';

export type {
  SceneMediaOutcome,
  SceneMediaStep,
  SceneMediaView,
} from '@whombat/home-api/v2';
export {
  HOME_MEDIA_SCENE_MINOR,
  SCENE_MEDIA_READY_SECONDS,
  SCENE_MEDIA_RUN_SECONDS,
  SCENE_MEDIA_STEPS_MAX,
} from '@whombat/home-api/v2';

export function homeMediaSceneWords(locale?: string | null) {
  return clientTree(locale, HOME_MEDIA_SCENE_WORDS);
}
export type HomeMediaSceneWords = ReturnType<typeof homeMediaSceneWords>;

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/* Who sees what -------------------------------------------------------------------------------------------------- */

/** Whether a Home box speaking this minor of Home API 2 keeps player steps in scenes (2.39). */
export function homeMediaScenesSpoken(minor: number | null | undefined): boolean {
  return typeof minor === 'number' && Number.isSafeInteger(minor) && minor >= HOME_MEDIA_SCENE_MINOR;
}

export type HomeSceneMediaAccess =
  /** Below 2.39, or the minor isn't known yet: no player steps anywhere, no `media`, no `confirm`. */
  | { view: 'older' }
  /** Everyone sees a scene's player steps and how a press went; owners and admins put them in scenes (`edit`). */
  | { view: 'shown'; edit: boolean };

/**
 * What a page offers about scenes' player steps, as the contract's `sceneMediaView` decides: an unknown minor counts as
 * older and a role the app doesn't know yet as a member's, so nothing is offered that the Home box would refuse.
 */
export function homeSceneMediaAccess(
  minor: number | null | undefined,
  role: HomeRole | null | undefined,
): HomeSceneMediaAccess {
  const seen = sceneMediaView(typeof minor === 'number' ? minor : -1, { role: role ?? 'member' });
  return seen.view === 'older' ? { view: 'older' } : { view: 'shown', edit: seen.edit };
}

/* The form ------------------------------------------------------------------------------------------------------- */

/**
 * A scene's player step while the person fills it in. `room` is the room the step expects its player in: the scene's
 * room for a room's scene, the player's room when it was chosen for the whole home's; null until a player is chosen.
 */
export interface HomeSceneMediaStepForm {
  player: string | null;
  act: HomeMediaActForm | null;
  room: string | null;
}

/** A scene's player steps as the form holds them: the same players, actions and rooms, in order, nothing added. */
export function homeSceneMediaFormOf(
  media: Pick<SceneMediaView, 'steps'> | readonly SceneMediaStep[] | null | undefined,
): HomeSceneMediaStepForm[] {
  const steps = !media ? [] : 'steps' in media ? media.steps : media;
  return steps.map((s) => ({ player: s.player, act: homeMediaActFormOf(s.act), room: s.room }));
}

/** A new step: nothing chosen yet, pinned to the scene's room when it has one. */
export function homeBlankSceneMediaStep(sceneRoom: string | null): HomeSceneMediaStepForm {
  return { player: null, act: null, room: sceneRoom };
}

/**
 * The step with `player` chosen: pinned to the scene's room, or for the whole home's scene to the player's room now.
 * The action stays when the same player is chosen again; another player starts with no action, since an input, a
 * station or a volume chosen for one player means nothing for another.
 */
export function homeSceneMediaPick(
  step: HomeSceneMediaStepForm,
  player: Pick<HomeMediaChoice, 'player' | 'room'>,
  sceneRoom: string | null,
): HomeSceneMediaStepForm {
  const same = step.player === player.player;
  return { player: player.player, act: same ? step.act : null, room: sceneRoom ?? player.room };
}

/**
 * A first action of a kind for the step's player, as the rule editor starts one (`homeBlankMediaAct`). Joining
 * players together never starts across rooms: a room's scene never may, and the whole home's only when the person
 * picks players of other rooms themselves.
 */
export function homeBlankSceneMediaAct(
  kind: MediaActKind,
  player?: Pick<HomeMediaChoice, 'player' | 'volume' | 'group' | 'may'> | null,
): HomeMediaActForm {
  return homeBlankMediaAct(kind, player);
}

/** The steps with the one at `from` moved to `to` (both kept within the list). */
export function homeSceneMediaMove<T>(steps: readonly T[], from: number, to: number): T[] {
  const out = [...steps];
  if (from < 0 || from >= out.length) return out;
  const at = Math.max(0, Math.min(out.length - 1, to));
  const [moved] = out.splice(from, 1);
  out.splice(at, 0, moved as T);
  return out;
}

/** Whether another step may be added: at most `SCENE_MEDIA_STEPS_MAX`. */
export function homeSceneMediaMayAdd(steps: readonly unknown[] | null | undefined): boolean {
  return (steps?.length ?? 0) < SCENE_MEDIA_STEPS_MAX;
}

/* What a person may pick ----------------------------------------------------------------------------------------- */

/**
 * The players a step may pick: those that offer the person something now, only the scene's room's for a room's scene,
 * and always the one the step names already (kept as it is, even when it moved or Home doesn't list it now).
 */
export function homeSceneMediaPlayers(
  choices: HomeMediaChoices,
  sceneRoom: string | null,
  current: string | null,
): HomeMediaChoice[] {
  return choices.players.filter(
    (p) => p.player === current || (p.may !== null && (sceneRoom === null || p.room === sceneRoom)),
  );
}

/** The kinds of action a step on this player may take: those it offers now, and the step's own. */
export function homeSceneMediaKinds(
  player: HomeMediaChoice | null,
  current: MediaActKind | null,
): MediaActKind[] {
  return homeMediaKindsFor(player, current);
}

/**
 * The players that may join `leader` in a step: in a room's scene only that room's, in the whole home's any room's
 * (the step then reaches across rooms, which only owners and admins save). Never a projection screen or the leader.
 */
export function homeSceneJoinChoices(
  leader: string | null,
  choices: HomeMediaChoices,
  sceneRoom: string | null,
): HomeMediaChoice[] {
  return choices.players.filter(
    (p) =>
      p.player !== leader && p.kind !== 'projection_screen' && (sceneRoom === null || p.room === sceneRoom),
  );
}

/* What keeps the steps from being drafted ------------------------------------------------------------------------ */

/**
 * Why a scene's player steps can't be drafted, beside the step (`media.<n>`) or the list (`media`): a step's own reasons
 * as a rule's (`HomeMediaWhy`); more than eight steps (`too_many`); in a room's scene a player of another room
 * (`wrong_room`) or players of other rooms joining (`cross_room`); more than 16 players together (`fan_out`); a player
 * that moved since the step was set up (`moved`), which the Home box refuses to keep.
 */
export type HomeSceneMediaWhy = HomeMediaWhy | 'too_many' | 'wrong_room' | 'cross_room' | 'fan_out' | 'moved';

export interface HomeSceneMediaProblem {
  /** `media` for the whole list, `media.<n>` for a step. */
  at: string;
  why: HomeSceneMediaWhy;
}

export interface HomeSceneMediaContext {
  /** The scene's room; null for the whole home's scene. */
  sceneRoom: string | null;
  /** The Home box's minor, when known: below 2.39 any step is refused here (`newer_home`). */
  minor?: number | null;
  /** The players Home lists to the person now; without them only the steps' own shape is checked. */
  choices?: HomeMediaChoices | null;
}

/**
 * The player steps as `scenes.draft` takes them (`media`), exactly as the person left them, or what keeps them. No
 * steps: `media` is absent, which the Home box reads as a scene without player steps.
 */
export function homeSceneMediaInput(
  steps: readonly HomeSceneMediaStepForm[] | null | undefined,
  ctx: HomeSceneMediaContext,
): { media: SceneMediaStep[] | undefined; problems: HomeSceneMediaProblem[] } {
  const problems: HomeSceneMediaProblem[] = [];
  if (!steps?.length) return { media: undefined, problems };
  if (ctx.minor !== undefined && ctx.minor !== null && !homeMediaScenesSpoken(ctx.minor))
    return { media: undefined, problems: [{ at: 'media', why: 'newer_home' }] };
  if (steps.length > SCENE_MEDIA_STEPS_MAX) problems.push({ at: 'media', why: 'too_many' });
  const out: SceneMediaStep[] = [];
  steps.forEach((s, i) => {
    const at = `media.${i}`;
    const step = stepInput(s, ctx);
    if ('why' in step) problems.push({ at, why: step.why });
    else out.push(step.step);
  });
  if (!problems.length && new Set(out.flatMap(sceneMediaStepPlayers)).size > MEDIA_FAN_OUT_MAX)
    problems.push({ at: 'media', why: 'fan_out' });
  if (problems.length) return { media: undefined, problems };
  const parsed = SceneMediaSteps.safeParse(out);
  if (!parsed.success) return { media: undefined, problems: [{ at: 'media', why: 'media_act' }] };
  return { media: parsed.data, problems };
}

function stepInput(
  s: HomeSceneMediaStepForm,
  ctx: HomeSceneMediaContext,
): { step: SceneMediaStep } | { why: HomeSceneMediaWhy } {
  if (!s.player || !MediaKey.safeParse(s.player).success || !s.room) return { why: 'pick_player' };
  const read = homeMediaActInput(s.act);
  if ('why' in read) return read;
  const act = read.act;
  if (ctx.sceneRoom !== null && s.room !== ctx.sceneRoom) return { why: 'wrong_room' };
  const choice = ctx.choices?.player(s.player) ?? null;
  if (ctx.sceneRoom !== null && act.kind === 'group_join') {
    if (act.crossRoom) return { why: 'cross_room' };
    const elsewhere = [act.leader, ...act.members].some((p) => {
      const room = ctx.choices?.player(p)?.room;
      return room !== undefined && room !== ctx.sceneRoom;
    });
    if (elsewhere) return { why: 'cross_room' };
  }
  if (choice && choice.room !== s.room) return { why: 'moved' };
  const offer = homeMediaOfferProblem(act, choice);
  if (offer) return { why: offer };
  return { step: { player: s.player, act, room: s.room } };
}

/** The nearest of a rule's step's reasons, for an editor that doesn't say a scene step's own. */
export function homeSceneMediaFormWhy(why: HomeSceneMediaWhy): HomeMediaWhy | 'too_many' {
  switch (why) {
    case 'too_many':
    case 'fan_out':
      return 'too_many';
    case 'wrong_room':
    case 'cross_room':
    case 'moved':
      return 'media_not_offered';
    default:
      return why;
  }
}

/** What keeps a scene's player steps from being drafted, in words. */
export function homeSceneMediaProblemText(why: HomeSceneMediaWhy, o: HomeViewOptions = {}): string {
  const w = homeMediaSceneWords(o.locale).why;
  return fill(w[why], { max: why === 'fan_out' ? MEDIA_FAN_OUT_MAX : SCENE_MEDIA_STEPS_MAX });
}

/* Reading a scene ------------------------------------------------------------------------------------------------ */

/**
 * What a scene's button and editor say of its player steps for this person: whether it has some, whether a press asks
 * them first, and whether the steps wait for an owner's or admin's approval. `label` is the button's extra words for
 * screen readers (and a tooltip); null for a scene without player steps.
 */
export interface HomeSceneMediaBadge {
  media: boolean;
  asks: boolean;
  waits: boolean;
  label: string | null;
}

export function homeSceneMediaBadge(
  row: Pick<SceneRow, 'media'> | null | undefined,
  o: HomeViewOptions = {},
): HomeSceneMediaBadge {
  const media = row?.media;
  if (!media) return { media: false, asks: false, waits: false, label: null };
  const w = homeMediaSceneWords(o.locale).button;
  const asks = media.asks.length > 0;
  const waits = !media.granted;
  const parts = [w.media, ...(asks ? [w.asks] : []), ...(waits ? [w.waits] : [])];
  return { media: true, asks, waits, label: parts.join(' · ') };
}

/**
 * The notes under a scene with player steps on its page or in its editor after saving: that the steps wait for
 * approval (with Review for owners and admins at 2.39), and which automations apply the scene, since they run its
 * steps too. Null fields say nothing.
 */
export interface HomeSceneMediaNotes {
  waits: string | null;
  granted: string | null;
  usedBy: string | null;
  /** Owners and admins may open the review and grant (`media.review` with `{ scene }`). */
  review: boolean;
}

export function homeSceneMediaNotes(
  row: Pick<SceneRow, 'media' | 'usedBy'>,
  ctx: { minor: number | null | undefined; role: HomeRole | null | undefined },
  o: HomeViewOptions = {},
): HomeSceneMediaNotes {
  const access = homeSceneMediaAccess(ctx.minor, ctx.role);
  if (!row.media || access.view === 'older')
    return { waits: null, granted: null, usedBy: null, review: false };
  const w = homeMediaSceneWords(o.locale).saved;
  return {
    waits: row.media.granted ? null : w.waits,
    granted: row.media.granted ? w.granted : null,
    usedBy: row.usedBy.length ? w.usedBy(row.usedBy.length) : null,
    review: access.edit,
  };
}

/* A press -------------------------------------------------------------------------------------------------------- */

/**
 * How a press goes: at once (`press`, never with a yes), or after asking the person about the steps that ask them
 * (`ask`), whose yes names `digest`. Below 2.39, without player steps, or from a phone's home-screen widget, a press
 * never asks and never says yes.
 */
export type HomeScenePressPlan =
  | { kind: 'press' }
  | { kind: 'ask'; digest: string; asks: readonly number[]; steps: readonly SceneMediaStep[] };

export function homeScenePressPlan(
  row: Pick<SceneRow, 'media'> | null | undefined,
  ctx: { minor: number | null | undefined; widget?: boolean },
): HomeScenePressPlan {
  const media = row?.media;
  if (ctx.widget || !homeMediaScenesSpoken(ctx.minor) || !media || !media.asks.length)
    return { kind: 'press' };
  return { kind: 'ask', digest: media.digest, asks: [...media.asks], steps: media.steps };
}

/**
 * `scenes.apply`'s input for one press: `confirm` only with the person's yes, only to a Home box at 2.39 or later, and
 * only as the digest they were shown.
 */
export function homeSceneApplyInput(
  scene: string,
  request: string,
  confirm: string | null | undefined,
  minor: number | null | undefined,
): { scene: string; request: string; confirm?: string } {
  return confirm && homeMediaScenesSpoken(minor) ? { scene, request, confirm } : { scene, request };
}

/** The question a press asks: the scene's steps in order, the ones that ask marked, and the three answers. */
export interface HomeSceneAskView {
  title: string;
  lead: string;
  steps: { index: number; text: string; roomName: string | null; asks: boolean }[];
  yes: string;
  without: string;
  cancel: string;
  /** Said when the steps changed while the question was open, so they are shown again. */
  changed: string | null;
  once: string;
}

export function homeSceneAskView(
  ask: { name: string; steps: readonly SceneMediaStep[]; asks: readonly number[]; changed?: boolean },
  names: HomeMediaNames = NO_MEDIA_NAMES,
  o: HomeViewOptions = {},
): HomeSceneAskView {
  const w = homeMediaSceneWords(o.locale).ask;
  return {
    title: fill(w.title, { scene: ask.name }),
    lead: w.lead(ask.asks.length),
    steps: ask.steps.map((s, index) => ({
      index,
      text: homeMediaActText(s.player, s.act, names, o),
      roomName: names.room(s.room),
      asks: ask.asks.includes(index),
    })),
    yes: w.yes,
    without: w.without,
    cancel: w.cancel,
    changed: ask.changed ? w.changed : null,
    once: w.once,
  };
}

/* How a press went ----------------------------------------------------------------------------------------------- */

export type HomeSceneMediaStatus = 'done' | 'on_its_way' | 'not_done' | 'failed' | 'may_have_acted';

export interface HomeSceneMediaOutcomeView {
  index: number;
  player: string;
  /** The step in a few words when the steps are known (“Turn Attic projector on”), else the player's name. */
  text: string;
  status: HomeSceneMediaStatus;
  /** “Done”, “On its way”, “Not done: …”, “Didn’t work: …”, “May have acted: …”. */
  statusText: string;
  why: MediaRefusal | null;
  /** `ok` it went, `warn` it may have acted, `bad` it didn't go. */
  tone: 'ok' | 'warn' | 'bad';
}

/** A step's outcome as one word: done, on its way, not done, failed, or failed after sending (may have acted). */
export function homeSceneMediaStatus(
  o: Pick<SceneMediaOutcome, 'status' | 'uncertain'>,
): HomeSceneMediaStatus {
  switch (o.status) {
    case 'confirmed':
      return 'done';
    case 'sent':
      return 'on_its_way';
    case 'refused':
      return 'not_done';
    case 'failed':
      return o.uncertain ? 'may_have_acted' : 'failed';
  }
}

/**
 * Each player step of a press, in order, as a list draws it. `steps` are the scene's steps as the press's row had them,
 * when known; a step is never told as done unless the Home box said so.
 */
export function homeSceneMediaOutcomes(
  media: readonly SceneMediaOutcome[] | null | undefined,
  steps: readonly SceneMediaStep[] | null | undefined,
  names: HomeMediaNames = NO_MEDIA_NAMES,
  o: HomeViewOptions = {},
): HomeSceneMediaOutcomeView[] {
  if (!media?.length) return [];
  const w = homeMediaSceneWords(o.locale).outcome;
  const refused = homeMediaWords(o.locale).refused;
  return media.map((m) => {
    const step = steps?.[m.index];
    const status = homeSceneMediaStatus(m);
    const why = m.why ? refused[m.why] : '';
    return {
      index: m.index,
      player: m.player,
      text:
        step && step.player === m.player
          ? homeMediaActText(step.player, step.act, names, o)
          : (names.player(m.player) ?? m.player),
      status,
      statusText: fill(w[status], { why }),
      why: m.why,
      tone:
        status === 'done' || status === 'on_its_way' ? 'ok' : status === 'may_have_acted' ? 'warn' : 'bad',
    };
  });
}

/**
 * The players of a press's steps that didn't go (refused, or failed without acting) and those that may have acted, each
 * once in the steps' order; and the one reason they share, when they all share one worth saying.
 */
export function homeSceneMediaMissed(
  media: readonly Pick<SceneMediaOutcome, 'player' | 'status' | 'why' | 'uncertain'>[] | null | undefined,
): {
  notDone: string[];
  unsure: string[];
  shared: 'needs_confirm' | 'no_grant' | 'offline' | 'permission_off' | null;
} {
  const notDone: string[] = [];
  const unsure: string[] = [];
  const whys = new Set<MediaRefusal>();
  for (const m of media ?? []) {
    if (m.status === 'failed' && m.uncertain) {
      if (!unsure.includes(m.player)) unsure.push(m.player);
    } else if (m.status === 'refused' || m.status === 'failed') {
      if (!notDone.includes(m.player)) notDone.push(m.player);
      // A step after one that didn't go is cancelled: that reason is the earlier step's.
      if (m.why && m.why !== 'cancelled')
        whys.add(m.why === 'grant_expired' || m.why === 'grant_revoked' ? 'no_grant' : m.why);
    }
  }
  const only = whys.size === 1 ? [...whys][0] : null;
  const shared =
    only === 'needs_confirm' || only === 'no_grant' || only === 'offline' || only === 'permission_off'
      ? only
      : null;
  return { notDone, unsure, shared };
}

/** Players by name, the first `most` named and the rest counted, as the locale joins a list. */
export function homeSceneMediaPlayersText(
  players: readonly string[],
  name: (player: string) => string | null,
  o: HomeViewOptions & { most?: number } = {},
): string {
  const w = homeMediaSceneWords(o.locale).line;
  const most = Math.max(1, o.most ?? players.length);
  const shown = players.slice(0, most).map((p) => name(p) ?? p);
  const more = players.length - shown.length;
  return formatLocaleList(more > 0 ? [...shown, fill(w.more, { count: more })] : shown, o.locale);
}
