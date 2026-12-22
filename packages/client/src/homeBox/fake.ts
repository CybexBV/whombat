/**
 * A made-up Home box on a made-up home network, for fixture mode, the phone's demo and tests: what this Whombat answers
 * to `homeBox.call` (docs/decisions/home.md). One Home box shows six letters (`KXQMTR` first); a wrong try or five
 * minutes give new ones, five wrong tries in a row make it wait a minute; the right letters pair it; unpairing makes it
 * show new letters again, as unpairing on either side does. Once paired and connected, it answers the read-only Home
 * section calls (`overview`, `room`, `devices`, `device`, `history`, `energy`, `compare`, `compare.homeIsRight`,
 * `settings`) against a live mutable made-up home and emits `HomeLiveMessage` updates to subscribed listeners. It speaks
 * Home API 1.1 too (`./fakeSetup`): what it reads, Compare's mapping and earlier days, the shadow week, Bring in three
 * ways, and its backups (which this Whombat keeps, paired or not) with the recovery code `KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQT`.
 */
import {
  answerForMinor,
  type CompareState,
  ControlInput,
  HOME_API,
  type HomeCallInput,
  type HomeCallName,
  type HomeError,
  type HomeLiveMessage,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_SECONDS,
  PAIR_TRIES_BEFORE_WAIT,
  type PairedBox,
  pairWaitSeconds,
  type Reading,
  type ValueId,
} from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { HomeBoxCallOutput } from '@whombat/protocol/session';
import { addFakeAccessDevices, type FakeAccessSetup } from './fakeAccess';
import { addFakeButtonDevices } from './fakeButtons';
import { createFakeControlState, fakeControl, fakeOverride, upgradeFakeHomeToControl } from './fakeControl';
import {
  addFakeExtraLights,
  buildCompare,
  buildDevicePage,
  buildDevicesList,
  buildEnergy,
  buildHistory,
  buildOverview,
  buildRoomPage,
  buildSettings,
  createFakeHomeState,
  type FakeHomeState,
} from './fakeHome';
import {
  buildFakeCompareDay,
  buildFakeImportPreview,
  buildFakeMapping,
  buildFakeShadowCheck,
  buildFakeShadowWeek,
  commitFakeImport,
  createFakeSetupState,
  FAKE_RECOVERY_CODE,
  type FakeHaProblem,
  mapFake,
  setFakeSources,
} from './fakeSetup';
import { type HomeBoxApi, homeBoxOutput } from './index';

export { addFakeManyRoutines, type FakeRoutineStory, isFakeRoutineStory } from './fakeManyRoutines';
export { FAKE_RECOVERY_CODE, type FakeHaProblem };

/**
 * The worlds: `waiting` (nothing paired, one Home box showing letters), `paired` (paired and connected), `paused`
 * (paired, with control paused by its owner at the start of the hour), `unreachable`
 * (paired, but the Home box was unpaired on its own side twelve minutes ago and shows letters again) and `none`
 * (nothing paired, no Home box showing letters).
 */
export const FAKE_HOME_BOX_WORLDS = ['waiting', 'paired', 'paused', 'unreachable', 'none'] as const;
export type FakeHomeBoxWorld = (typeof FAKE_HOME_BOX_WORLDS)[number];

export function isFakeHomeBoxWorld(value: unknown): value is FakeHomeBoxWorld {
  return (FAKE_HOME_BOX_WORLDS as readonly unknown[]).includes(value);
}

export interface FakeHomeBoxOptions {
  world?: FakeHomeBoxWorld;
  now?: () => Date;
  /** Who pairs, as Whombat names them in `pairedBy`. */
  owner?: string;
  /** The first letters its screen shows. */
  letters?: string;
  /** Why this Whombat's Home Assistant can't be read for Bring in; none by default. */
  haProblem?: FakeHaProblem;
  /** The Home API minor it speaks: 2 (it switches) by default, 1 for a Home box that only watches. */
  minor?: 1 | 2;
  /** Who asks a control, as Whombat names them; the owner by default. */
  asker?: () => string;
  /** How long a device takes to report back after a control, and each step a blind or valve moves. */
  controlTiming?: { reportMs: number; stepMs: number };
  /** Made-up lights added to the home's own seven, for a whole house's lights page; none by default. */
  extraLights?: number;
  /** Buttons to push and two plugs in the study (Home API 2.54, `./fakeButtons`); none by default. */
  buttons?: boolean;
  /** A gate, a garage door and a lock with what they are made of (`./fakeAccess`); none by default. */
  access?: FakeAccessSetup;
  /**
   * A home nobody has set up yet: its floors and rooms, without any device or a day compared with Home Assistant, so
   * whatever it holds later is what the person added (`createFakeDeviceSetup`).
   */
  empty?: boolean;
}

export interface FakeHomeBox {
  /** The session's answer to `homeBox.call`. */
  call(input: unknown): Promise<{ status: number; body: unknown }>;
  /** The letters its screen shows now; null while it is paired, waits or isn't on the network. */
  letters(): string | null;
  /** Unpairs it on the Home box's own side: it shows new letters and stops answering this Whombat. */
  unpairOnBox(): void;
  /** Takes it off the network (`false`) or puts it back. */
  setOnNetwork(on: boolean): void;
  /** Subscribe to live `HomeLiveMessage` events emitted by this made-up Home box. */
  subscribeLive?(listener: (message: HomeLiveMessage) => void): () => void;
  /** Mutate one value in the made-up home and emit a live `values` message to subscribers. */
  setValue?(valueId: ValueId, reading: Reading | null, compare?: CompareState): void;
  /** Emit an arbitrary `HomeLiveMessage` to subscribers (for live-update tests and demos). */
  emitLive?(message: HomeLiveMessage): void;
  /** The made-up home itself, for the move from Home Assistant's fake (`./fakeMigration`), which places devices. */
  readonly homeState?: FakeHomeState;
}

const EXAMPLE = CALL_EXAMPLES['box.status'].output;
const HANDLE = CALL_EXAMPLES['pair.begin'].output.waiting[0].box;
const ADDRESS = CALL_EXAMPLES['pair.begin'].output.waiting[0].address;

export function createFakeHomeBox(options: FakeHomeBoxOptions = {}): FakeHomeBox {
  const now = options.now ?? (() => new Date());
  const world = options.world ?? 'waiting';
  const ownerName = options.owner ?? EXAMPLE.pairedBy;
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  let seed = 7;
  const nextLetters = () => {
    let out = '';
    for (let i = 0; i < 6; i++) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      out += PAIR_LETTERS_ALPHABET[seed % PAIR_LETTERS_ALPHABET.length];
    }
    return out;
  };
  const minor = options.minor ?? 2;
  const switching = minor >= 2;
  const paired = (since: string, state: 'connected' | 'unreachable'): PairedBox => ({
    ...EXAMPLE,
    // It speaks the Home API minor its `settings` says.
    homeBox: { ...EXAMPLE.homeBox, api: { major: 1, minor } },
    pairedAt: iso(-3 * 86_400_000),
    pairedBy: ownerName,
    link: { state, since },
    mode: switching ? 'switching' : 'watching',
  });

  const homeState = createFakeHomeState(now);
  if (options.extraLights) addFakeExtraLights(homeState, options.extraLights);
  if (options.buttons) addFakeButtonDevices(homeState);
  if (options.access) addFakeAccessDevices(homeState, options.access);
  if (switching) upgradeFakeHomeToControl(homeState, ownerName);
  if (options.empty) {
    homeState.devices.splice(0);
    homeState.week.splice(0);
    homeState.differences.splice(0);
  }
  const control = createFakeControlState();
  if (world === 'paused') {
    const hour = new Date(now().getTime());
    hour.setMinutes(Math.max(0, hour.getMinutes() - 30), 0, 0);
    control.pause = { paused: true, since: hour.toISOString(), by: ownerName };
  }
  const asker = options.asker ?? (() => ownerName);
  const timing = options.controlTiming ?? { reportMs: 450, stepMs: 700 };
  const setup = createFakeSetupState(homeState, options.haProblem ?? null);
  const liveListeners = new Set<(message: HomeLiveMessage) => void>();
  const emit = (message: HomeLiveMessage) => {
    for (const listener of liveListeners) listener(message);
  };

  let pairing: PairedBox | null =
    world === 'paired' || world === 'paused'
      ? paired(iso(-3_600_000), 'connected')
      : world === 'unreachable'
        ? paired(iso(-12 * 60_000), 'unreachable')
        : null;
  /** Whether the Home box itself still keeps this Whombat's key; `unreachable` is one unpaired on its own side. */
  let boxPaired = world === 'paired' || world === 'paused';
  let onNetwork = world !== 'none';
  let shown = options.letters ?? 'KXQMTR';
  let shownAt = now().getTime();
  let waitingSince = iso();
  let wrong = 0;
  let rounds = 0;
  let waitUntil = 0;

  const showNew = () => {
    shown = nextLetters();
    shownAt = now().getTime();
  };
  const screenLetters = () => {
    if (boxPaired || !onNetwork || now().getTime() < waitUntil) return null;
    if (now().getTime() - shownAt >= PAIR_LETTERS_SECONDS * 1000) showNew();
    return shown;
  };
  const ok = (output: unknown) => ({ status: 200, body: { ok: true, api: HOME_API, output } });
  // What an asker at the Home box's own minor hears: below 1.2, nothing of control.
  const okAs = (call: string, output: unknown) =>
    ok(minor >= 2 ? output : answerForMinor(call as HomeCallName, output as never, minor));
  const refuse = (error: HomeError) => ({ status: 200, body: { ok: false, api: HOME_API, error } });
  const isError = (value: unknown): value is HomeError =>
    typeof value === 'object' && value !== null && 'code' in value;

  const answer = (call: string, input: Record<string, unknown>) => {
    switch (call) {
      case 'box.status':
        return ok(pairing ?? { paired: false });
      case 'pair.begin':
        if (pairing) return refuse({ code: 'already_paired' });
        return ok({
          waiting: screenLetters() !== null ? [{ box: HANDLE, address: ADDRESS, since: waitingSince }] : [],
        });
      case 'pair.prove': {
        if (pairing) return refuse({ code: 'already_paired' });
        if (input.box !== HANDLE || screenLetters() === null) return refuse({ code: 'no_box_waiting' });
        if (input.letters !== shown) {
          wrong += 1;
          if (wrong >= PAIR_TRIES_BEFORE_WAIT) {
            wrong = 0;
            rounds += 1;
            waitUntil = now().getTime() + pairWaitSeconds(rounds) * 1000;
            showNew();
            return refuse({ code: 'too_many_tries', until: new Date(waitUntil).toISOString() });
          }
          showNew();
          return refuse({ code: 'wrong_letters' });
        }
        wrong = 0;
        rounds = 0;
        boxPaired = true;
        pairing = { ...paired(iso(), 'connected'), pairedAt: iso() };
        emit({ kind: 'pairing', paired: true });
        return ok(pairing);
      }
      case 'unpair':
        if (!pairing) return refuse({ code: 'not_paired' });
        pairing = null;
        // The Home box hears it over the link and forgets this Whombat too, when it can be reached.
        if (onNetwork) {
          boxPaired = false;
          waitingSince = iso();
          showNew();
        }
        emit({ kind: 'pairing', paired: false });
        return ok({ unpaired: true });
      // The backups this Whombat keeps: answered by Whombat, paired or not.
      case 'backups':
        return ok({ backups: setup.backups.map((b) => ({ ...b })), place: true });
      case 'backups.delete': {
        const at = setup.backups.findIndex((b) => b.name === input.name);
        if (at < 0) return refuse({ code: 'not_found', what: 'backup' });
        setup.backups.splice(at, 1);
        return ok({ deleted: true });
      }
      default:
        break;
    }

    if (!pairing) return refuse({ code: 'not_paired' });
    if (pairing.link.state !== 'connected') return refuse({ code: 'unreachable', since: pairing.link.since });

    switch (call) {
      case 'overview': {
        const overview = buildOverview(homeState);
        return okAs(
          call,
          switching ? { ...overview, mode: 'switching', pause: { ...control.pause } } : overview,
        );
      }
      case 'room': {
        const res = buildRoomPage(homeState, String(input.room ?? ''));
        return isError(res) ? refuse(res) : okAs(call, res);
      }
      case 'devices':
        return okAs(call, buildDevicesList(homeState, input as HomeCallInput<'devices'>));
      case 'device': {
        const res = buildDevicePage(homeState, String(input.device ?? ''));
        return isError(res) ? refuse(res) : okAs(call, res);
      }
      case 'history': {
        const res = buildHistory(homeState, input as HomeCallInput<'history'>);
        return isError(res) ? refuse(res) : ok(res);
      }
      case 'energy':
        return okAs(call, buildEnergy(homeState));
      case 'compare': {
        const res = buildFakeCompareDay(homeState, typeof input.day === 'string' ? input.day : undefined);
        return isError(res) ? refuse(res) : ok(res);
      }
      case 'compare.homeIsRight': {
        const diffId = String(input.difference ?? '');
        const idx = homeState.differences.findIndex((d) => d.id === diffId);
        if (idx < 0) return refuse({ code: 'not_found', what: 'difference' });
        const existing = homeState.differences[idx] as (typeof homeState.differences)[number];
        const todayIdx = homeState.week.findIndex((d) => d.state === 'today');
        const wasUnexplained = existing.homeWasRight === null;
        const updated = { ...existing, homeWasRight: { by: ownerName, at: iso() } };
        homeState.differences[idx] = updated;
        if (todayIdx >= 0 && wasUnexplained) {
          const prev = homeState.week[todayIdx] as (typeof homeState.week)[number];
          homeState.week[todayIdx] = {
            ...prev,
            homeWasRight: prev.homeWasRight + 1,
            toExplain: Math.max(0, prev.toExplain - 1),
          };
        }
        const day = (homeState.week[todayIdx] ?? homeState.week[0]) as (typeof homeState.week)[number];
        const cmp = buildCompare(homeState);
        emit({
          kind: 'compare',
          toExplain: day.toExplain,
          values: cmp.values,
          cleanInARow: cmp.check.cleanInARow,
        });
        return ok({ difference: updated, day });
      }
      case 'settings': {
        const settings = buildSettings(homeState, pairing.homeBox.version ?? '0.1.0');
        const last = setup.backups.at(-1);
        return ok({
          ...settings,
          homeBox: { ...settings.homeBox, api: { major: 1, minor } },
          backups: {
            ...settings.backups,
            last: last ? { at: last.at, bytes: last.bytes } : null,
            recovery: setup.recovery,
          },
        });
      }
      case 'sources':
        return ok(setup.sources);
      case 'sources.set':
        return ok(setFakeSources(setup, input as unknown as HomeCallInput<'sources.set'>));
      case 'compare.mapping':
        return ok(buildFakeMapping(homeState, setup, input as HomeCallInput<'compare.mapping'>));
      case 'compare.map': {
        const res = mapFake(homeState, setup, (input as HomeCallInput<'compare.map'>).map ?? []);
        return isError(res) ? refuse(res) : ok(res);
      }
      case 'shadow.check':
        return ok(buildFakeShadowCheck(homeState, setup));
      case 'shadow.week':
        return ok(buildFakeShadowWeek(homeState));
      case 'recovery.written':
        setup.recovery = 'written';
        return ok({ recovery: 'written' });
      case 'backup.restore': {
        const backup = setup.backups.find((b) => b.name === input.name);
        if (!backup) return refuse({ code: 'not_found', what: 'backup' });
        if (input.recoveryCode !== FAKE_RECOVERY_CODE) return refuse({ code: 'wrong_recovery_code' });
        if (switching) {
          const since = iso();
          control.pause = { paused: true, since, by: 'Whombat Home' };
          emit({ kind: 'control', paused: true, since, by: 'Whombat Home' });
        }
        return ok({ restored: true, from: backup.at });
      }
      case 'import.preview': {
        const from = ((input as { from?: unknown }).from ?? { kind: 'home_assistant' }) as Parameters<
          typeof buildFakeImportPreview
        >[2];
        const res = buildFakeImportPreview(homeState, setup, from);
        return isError(res) ? refuse(res) : ok(res);
      }
      case 'import.commit': {
        const res = commitFakeImport(homeState, setup, String(input.preview ?? ''));
        if (isError(res)) return refuse(res);
        emit({ kind: 'changed', what: ['rooms', 'devices'] });
        return ok(res);
      }
      case 'pause':
        if (!switching) break;
        return ok({ ...control.pause });
      case 'pause.set': {
        if (!switching) break;
        const paused = input.paused === true;
        control.pause = { paused, since: iso(), by: asker() };
        emit({ kind: 'control', paused, since: iso(), by: asker() });
        return ok({ ...control.pause });
      }
      default:
        break;
    }
    return refuse({ code: 'unknown_call', call: call.slice(0, 64) });
  };

  /** A control, which takes its time: the device reports back, a blind moves. */
  const answerControl = async (raw: Record<string, unknown>) => {
    if (!pairing) return refuse({ code: 'not_paired' });
    if (pairing.link.state !== 'connected') return refuse({ code: 'unreachable', since: pairing.link.since });
    if (!switching) return refuse({ code: 'unknown_call', call: 'control' });
    const input = ControlInput.safeParse(raw);
    if (!input.success) return refuse({ code: 'invalid_input', paths: ['input'] });
    const res = await fakeControl(homeState, control, input.data, asker(), emit, timing);
    return isError(res) ? refuse(res) : ok(res);
  };

  return {
    async call(raw) {
      const input = (raw ?? {}) as { call?: unknown; input?: unknown };
      const call = typeof input.call === 'string' ? input.call : '';
      const args = (input.input ?? {}) as Record<string, unknown>;
      return call === 'control' ? answerControl(args) : answer(call, args);
    },
    letters: screenLetters,
    unpairOnBox() {
      if (!boxPaired) return;
      boxPaired = false;
      waitingSince = iso();
      showNew();
      if (pairing) {
        const since = iso();
        pairing = { ...pairing, link: { state: 'unreachable', since } };
        emit({ kind: 'link', state: 'unreachable', since });
      }
    },
    setOnNetwork(on) {
      onNetwork = on;
      if (pairing && boxPaired) {
        const since = iso();
        const state = on ? 'connected' : 'unreachable';
        pairing = { ...pairing, link: { state, since } };
        emit({ kind: 'link', state, since });
      }
    },
    subscribeLive(listener) {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    setValue(valueId, reading, compare) {
      const at = iso();
      for (const dev of homeState.devices) {
        const idx = dev.values.findIndex((v) => v.id === valueId);
        if (idx < 0) continue;
        const prev = dev.values[idx] as (typeof dev.values)[number];
        const nextCompare = compare ?? prev.compare;
        // Something other than Whombat changed it: what Whombat set last is overridden.
        const { value: after, overridden } = fakeOverride(prev, reading);
        dev.values[idx] = { ...after, reading, since: at, compare: nextCompare };
        emit({
          kind: 'values',
          at,
          changes: [
            {
              value: valueId,
              device: dev.id,
              reading,
              compare: nextCompare,
              ...(overridden && {
                overridden: {
                  request: overridden.request,
                  by: overridden.by,
                  at: overridden.at,
                  wanted: overridden.wanted,
                },
              }),
            },
          ],
        });
        return;
      }
    },
    emitLive: emit,
    homeState,
  };
}

/** The made-up Home box as the pages call it, where there is no session to carry the calls (the phone's demo world). */
export function fakeHomeBoxApi(box: FakeHomeBox): HomeBoxApi {
  return {
    async call(call, input) {
      const { body } = await box.call({ api: HOME_API, call, input });
      return homeBoxOutput(call, HomeBoxCallOutput.parse(body));
    },
    uploadImport: fakeHomeImportUpload,
  };
}

let fakeUploads = 0;

/** The made-up Whombat takes any zip: it reads it through, saying how far, and answers with an upload id. */
export async function fakeHomeImportUpload(
  input: { file: { size: number } },
  options: { onProgress?: (p: { sent: number; total: number }) => void } = {},
): Promise<{ upload: string }> {
  const { size } = input.file;
  options.onProgress?.({ sent: 0, total: size });
  options.onProgress?.({ sent: size, total: size });
  fakeUploads += 1;
  return { upload: `zip-${String(fakeUploads).padStart(6, '0')}` };
}
