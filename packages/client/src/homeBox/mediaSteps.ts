/**
 * An automation's step on a local media player or display (Home API 2.35, `docs/contracts/home-media.md`) in the
 * editors: its form, read from the rule and written back exactly, what the person may pick for it (the players Home
 * lists with what each offers them), what keeps it from being drafted, and the step in Home's own words. Pure: the web
 * and the phone share it.
 *
 * A step names the operator's player and one action, and may pin the room it expects the player in. The form keeps
 * every field as the rule has it: a step without a room stays without one, a screen move without a position stays
 * without one, and nothing is ever filled in for the person or dropped. A media step acts only with an owner's or
 * admin's grant for the rule, which the Home box checks at every run; the editor never grants anything.
 */

import { formatLocaleList } from '@whombat/core/i18n';
import {
  HOME_MEDIA_MINOR,
  MEDIA_VOLUME_STEP_MAX,
  MediaAct,
  type MediaActKind,
  type MediaGroupRow,
  MediaKey,
  type MediaMay,
  type MediaPlayerRow,
  type MediaRemoteKey,
  type RuleDo,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_MEDIA_WORDS } from '../i18n/messages/homeMedia';
import type { HomeViewOptions } from './when';

export type { MediaAct, MediaActKind, MediaRemoteKey } from '@whombat/home-api/v2';
export { HOME_MEDIA_MINOR, MEDIA_FAN_OUT_MAX, MEDIA_VOLUME_STEP_MAX } from '@whombat/home-api/v2';

export function homeMediaWords(locale?: string | null) {
  return clientTree(locale, HOME_MEDIA_WORDS);
}
export type HomeMediaWords = ReturnType<typeof homeMediaWords>;

/** A rule's media step as the Home box keeps it. */
export type HomeMediaStep = Extract<RuleDo, { do: 'media' }>;

/** Whether a Home box speaking this minor of Home API 2 takes media steps and the media calls (2.35). */
export function homeMediaSpoken(minor: number | null | undefined): boolean {
  return typeof minor === 'number' && Number.isSafeInteger(minor) && minor >= HOME_MEDIA_MINOR;
}

/* The form ------------------------------------------------------------------------------------------------------- */

/** An action while the person fills it in: a value may still be empty (null). */
export type HomeMediaActForm =
  | { kind: 'set_volume'; percent: number | null }
  | { kind: 'step_volume'; direction: 'up' | 'down'; stepPct: number | null }
  | { kind: 'set_mute'; muted: boolean }
  | { kind: 'select_source'; source: string | null }
  | { kind: 'tune_radio'; preset: string | null }
  | { kind: 'group_join'; leader: string | null; members: string[]; crossRoom: boolean }
  | { kind: 'group_leave'; members: string[] }
  | { kind: 'group_volume'; group: string | null; percent: number | null }
  | { kind: 'display_power'; on: boolean }
  /** `positionPct` absent: all the way (or a stop); null while the person types one. */
  | { kind: 'screen_power'; move: 'deploy' | 'retract' | 'stop'; positionPct?: number | null }
  | { kind: 'remote_action'; key: MediaRemoteKey | null };

/**
 * A media step's form. `room` is the room the step expects the player in, or null when the rule doesn't pin one (it
 * then acts wherever the player is): never filled in for an existing step.
 */
export interface HomeMediaStepForm {
  do: 'media';
  player: string | null;
  act: HomeMediaActForm | null;
  room: string | null;
}

/** An action's form, field by field as the rule has it. */
export function homeMediaActFormOf(act: MediaAct): HomeMediaActForm {
  switch (act.kind) {
    case 'group_join':
      return { kind: 'group_join', leader: act.leader, members: [...act.members], crossRoom: act.crossRoom };
    case 'group_leave':
      return { kind: 'group_leave', members: [...act.members] };
    case 'screen_power':
      return act.positionPct === undefined
        ? { kind: 'screen_power', move: act.move }
        : { kind: 'screen_power', move: act.move, positionPct: act.positionPct };
    default:
      return { ...act };
  }
}

/** A media step's form from the rule: the same player, action and room, nothing added. */
export function homeMediaStepFormOf(step: HomeMediaStep): HomeMediaStepForm {
  return { do: 'media', player: step.player, act: homeMediaActFormOf(step.act), room: step.room ?? null };
}

/** A new step: nothing chosen yet. */
export function homeBlankMediaStep(): HomeMediaStepForm {
  return { do: 'media', player: null, act: null, room: null };
}

/**
 * A first action of a kind for a player: what it can take, starting where it is now when that is known (its volume,
 * its group), else empty for the person to fill in. A remote key, an input or a station is never chosen for them.
 */
export function homeBlankMediaAct(
  kind: MediaActKind,
  player?: Pick<HomeMediaChoice, 'player' | 'volume' | 'group' | 'may'> | null,
): HomeMediaActForm {
  const ceiling = player?.may?.maxVolume ?? 100;
  const volume = player?.volume ?? null;
  const fits = volume !== null && volume <= ceiling ? volume : null;
  switch (kind) {
    case 'set_volume':
      return { kind, percent: fits };
    case 'step_volume':
      return { kind, direction: 'up', stepPct: 5 };
    case 'set_mute':
      return { kind, muted: true };
    case 'select_source':
      return { kind, source: null };
    case 'tune_radio':
      return { kind, preset: null };
    case 'group_join':
      return { kind, leader: player?.player ?? null, members: [], crossRoom: false };
    case 'group_leave':
      return { kind, members: player ? [player.player] : [] };
    case 'group_volume':
      return { kind, group: player?.group ?? null, percent: fits };
    case 'display_power':
      return { kind, on: true };
    case 'screen_power':
      return { kind, move: 'deploy' };
    case 'remote_action':
      return { kind, key: null };
  }
}

/* What a person may pick ----------------------------------------------------------------------------------------- */

/** A player a step may name, with what Home says the person may ask of it now (`may`, null: nothing). */
export interface HomeMediaChoice {
  player: string;
  name: string;
  room: string;
  roomName: string | null;
  kind: MediaPlayerRow['kind'];
  volume: number | null;
  group: string | null;
  may: MediaMay | null;
}

export interface HomeMediaChoices {
  players: readonly HomeMediaChoice[];
  groups: readonly { group: string; name: string }[];
  player(key: string): HomeMediaChoice | null;
}

/** The players and groups as Home lists them now, each player's room by name where `roomName` knows it. */
export function homeMediaChoices(
  rows: readonly MediaPlayerRow[],
  groups: readonly Pick<MediaGroupRow, 'group' | 'name'>[] | null,
  roomName: (id: string) => string | null = () => null,
): HomeMediaChoices {
  const players = rows.map(
    (r): HomeMediaChoice => ({
      player: r.player,
      name: r.name,
      room: r.room,
      roomName: roomName(r.room),
      kind: r.kind,
      volume: r.volume,
      group: r.group,
      may: r.may,
    }),
  );
  const by = new Map(players.map((p) => [p.player, p] as const));
  return {
    players,
    groups: (groups ?? []).map((g) => ({ group: g.group, name: g.name })),
    player: (key) => by.get(key) ?? null,
  };
}

/** The players a step may pick: those that offer the person something now, and the one the step names already. */
export function homeMediaPickable(choices: HomeMediaChoices, current: string | null): HomeMediaChoice[] {
  return choices.players.filter((p) => p.may !== null || p.player === current);
}

/**
 * The kinds of action a step on this player may take: those it offers now, and the step's own kind, which is always
 * kept. Unknown player: only the step's own.
 */
export function homeMediaKindsFor(
  player: HomeMediaChoice | null,
  current: MediaActKind | null,
): MediaActKind[] {
  const offered: MediaActKind[] = player?.may ? [...player.may.acts] : [];
  if (current && !offered.includes(current)) offered.push(current);
  return offered;
}

/* What keeps a step from being drafted --------------------------------------------------------------------------- */

/**
 * Why a media step can't be drafted: no player (`pick_player`), an action not filled in (`media_act`), one the player
 * doesn't offer the person now or an input, station or key it doesn't list (`media_not_offered`), a volume outside 0 to
 * 100 or above its ceiling (`out_of_range`), or a Home box older than 2.35 (`newer_home`).
 */
export type HomeMediaWhy = 'pick_player' | 'media_act' | 'media_not_offered' | 'out_of_range' | 'newer_home';

const percentOut = (n: number | null | undefined) =>
  typeof n === 'number' && (!Number.isInteger(n) || n < 0 || n > 100);

/** The action as the Home box takes it, exactly as the person left it, or why not. */
export function homeMediaActInput(form: HomeMediaActForm | null): { act: MediaAct } | { why: HomeMediaWhy } {
  if (!form) return { why: 'media_act' };
  if (form.kind === 'set_volume' || form.kind === 'group_volume') {
    if (percentOut(form.percent)) return { why: 'out_of_range' };
  }
  if (form.kind === 'screen_power' && percentOut(form.positionPct)) return { why: 'out_of_range' };
  if (
    form.kind === 'step_volume' &&
    typeof form.stepPct === 'number' &&
    (!Number.isInteger(form.stepPct) || form.stepPct < 1 || form.stepPct > MEDIA_VOLUME_STEP_MAX)
  )
    return { why: 'out_of_range' };
  const parsed = MediaAct.safeParse(form);
  return parsed.success ? { act: parsed.data } : { why: 'media_act' };
}

/**
 * Whether `act` is one the player offers the person now: its kind, its input, station or key, and a volume at most
 * its ceiling. A player Home doesn't list now, or offers nothing, isn't checked here: the Home box's review says it.
 */
export function homeMediaOfferProblem(act: MediaAct, player: HomeMediaChoice | null): HomeMediaWhy | null {
  const may = player?.may;
  if (!may) return null;
  if (!may.acts.includes(act.kind)) return 'media_not_offered';
  switch (act.kind) {
    case 'select_source':
      return may.sources.some((s) => s.source === act.source) ? null : 'media_not_offered';
    case 'tune_radio':
      return may.presets.some((p) => p.preset === act.preset) ? null : 'media_not_offered';
    case 'remote_action':
      return may.keys.includes(act.key) ? null : 'media_not_offered';
    case 'set_volume':
    case 'group_volume':
      return act.percent > may.maxVolume ? 'out_of_range' : null;
    default:
      return null;
  }
}

/**
 * A media step as `rules.draft` takes it, or why not. With `minor` a Home box older than 2.35 refuses it here; with
 * `choices` an action the player doesn't offer the person now is told beside the step.
 */
export function homeMediaStepInput(
  step: HomeMediaStepForm,
  ctx: { minor?: number | null; choices?: HomeMediaChoices | null } = {},
): { step: HomeMediaStep } | { why: HomeMediaWhy } {
  if (ctx.minor !== undefined && ctx.minor !== null && !homeMediaSpoken(ctx.minor))
    return { why: 'newer_home' };
  if (!step.player || !MediaKey.safeParse(step.player).success) return { why: 'pick_player' };
  const read = homeMediaActInput(step.act);
  if ('why' in read) return read;
  const offer = homeMediaOfferProblem(read.act, ctx.choices?.player(step.player) ?? null);
  if (offer) return { why: offer };
  return {
    step: {
      do: 'media',
      player: step.player,
      act: read.act,
      ...(step.room !== null ? { room: step.room } : {}),
    },
  };
}

/**
 * Where the step's player is now when that isn't the room the step expects: the step won't act there. Null when the
 * step expects no room, the player isn't listed, or it is where the step expects it.
 */
export function homeMediaMoved(
  step: Pick<HomeMediaStepForm, 'player' | 'room'>,
  choices: HomeMediaChoices | null | undefined,
): { now: string; expected: string } | null {
  if (!step.player || step.room === null || !choices) return null;
  const p = choices.player(step.player);
  return p && p.room !== step.room ? { now: p.room, expected: step.room } : null;
}

/* The step in words ---------------------------------------------------------------------------------------------- */

/** The names a media step is said with: the operator's names where Home lists them, else the keys themselves. */
export interface HomeMediaNames {
  player(key: string): string | null;
  room(id: string): string | null;
  source(player: string, key: string): string | null;
  preset(player: string, key: string): string | null;
  group(key: string): string | null;
}

export const NO_MEDIA_NAMES: HomeMediaNames = {
  player: () => null,
  room: () => null,
  source: () => null,
  preset: () => null,
  group: () => null,
};

/** The names from `media`'s rows and groups, and the rooms' names where the page knows them. */
export function homeMediaNames(
  rows: readonly Pick<MediaPlayerRow, 'player' | 'name' | 'may'>[],
  groups: readonly Pick<MediaGroupRow, 'group' | 'name'>[] | null,
  roomName: (id: string) => string | null = () => null,
): HomeMediaNames {
  const players = new Map(rows.map((r) => [r.player, r] as const));
  const groupNames = new Map((groups ?? []).map((g) => [g.group, g.name] as const));
  return {
    player: (key) => players.get(key)?.name ?? null,
    room: roomName,
    source: (player, key) => players.get(player)?.may?.sources.find((s) => s.source === key)?.name ?? null,
    preset: (player, key) => players.get(player)?.may?.presets.find((p) => p.preset === key)?.name ?? null,
    group: (key) => groupNames.get(key) ?? null,
  };
}

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/** The players of a list by name, joined as the locale joins a list. */
function listText(keys: readonly string[], names: HomeMediaNames, o: HomeViewOptions): string {
  return formatLocaleList(
    keys.map((k) => names.player(k) ?? k),
    o.locale,
  );
}

/** One action on a player in a few words: “Set Den speaker to 30%”. Every value is said as the step has it. */
export function homeMediaActText(
  player: string,
  act: MediaAct,
  names: HomeMediaNames = NO_MEDIA_NAMES,
  o: HomeViewOptions = {},
): string {
  const w = homeMediaWords(o.locale).step;
  const p = names.player(player) ?? player;
  switch (act.kind) {
    case 'set_volume':
      return fill(w.set_volume, { player: p, percent: act.percent });
    case 'step_volume':
      return fill(act.direction === 'up' ? w.step_up : w.step_down, { player: p, step: act.stepPct });
    case 'set_mute':
      return fill(act.muted ? w.mute : w.unmute, { player: p });
    case 'select_source':
      return fill(w.select_source, { player: p, source: names.source(player, act.source) ?? act.source });
    case 'tune_radio':
      return fill(w.tune_radio, { player: p, preset: names.preset(player, act.preset) ?? act.preset });
    case 'group_join':
      return fill(act.crossRoom ? w.group_join_rooms : w.group_join, {
        members: listText(act.members, names, o),
        leader: names.player(act.leader) ?? act.leader,
      });
    case 'group_leave':
      return fill(w.group_leave, { members: listText(act.members, names, o) });
    case 'group_volume':
      return fill(w.group_volume, {
        group: names.group(act.group) ?? act.group,
        percent: act.percent,
        player: p,
      });
    case 'display_power':
      return fill(act.on ? w.power_on : w.power_off, { player: p });
    case 'screen_power':
      if (act.move === 'stop') return fill(w.stop, { player: p });
      if (act.positionPct === undefined)
        return fill(act.move === 'deploy' ? w.deploy : w.retract, { player: p });
      return fill(act.move === 'deploy' ? w.deploy_to : w.retract_to, {
        player: p,
        position: act.positionPct,
      });
    case 'remote_action':
      return fill(w.key, { player: p, key: homeMediaWords(o.locale).keys[act.key] });
  }
}

/**
 * A media step in a few words, with the room it expects the player in when it pins one. With `grant` it says that it
 * acts only with an owner's or admin's grant, for where the step is shown as a suggestion.
 */
export function homeMediaStepText(
  step: Pick<HomeMediaStep, 'player' | 'act' | 'room'>,
  names: HomeMediaNames = NO_MEDIA_NAMES,
  o: HomeViewOptions & { grant?: boolean } = {},
): string {
  const w = homeMediaWords(o.locale).step;
  const said = homeMediaActText(step.player, step.act, names, o);
  const text = step.room ? fill(w.inRoom, { text: said, room: names.room(step.room) ?? step.room }) : said;
  return o.grant ? fill(w.grant, { text }) : text;
}
