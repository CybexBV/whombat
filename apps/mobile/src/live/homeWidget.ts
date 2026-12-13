/**
 * The phone's home-screen widget for a Whombat Home box (docs/decisions/home.md): the person's favourites with their
 * state and All lights off, one tap each. Pure, so it is unit-tested.
 *
 * A Home box at Home API 2.13 (docs/design-handoff/home-everywhere/) gives the widget only its own expiring view of the
 * shown lights and blinds (`targets.shared`): neutral labels (Light 1, Blind 1), their state, when it was read, and
 * nothing a tap does beyond opening the app, where the person checks the latest reading before changing anything. Once
 * that view expires the widget says to open Home. On iPhone the widget stays off until the App Group is provisioned on
 * the app and its extensions and a signed build was checked on a real iPhone (`homeWidgetIosAvailable`).
 *
 * The widget only draws what the app last wrote (`HomeWidgetSnapshot`), and it can't talk to the Home box itself: the
 * person's sealed session lives in the app. So a tap opens the app at the Home box's page with a link that names the
 * tile (`?widget=<tile>&key=<key>`), and the app does what that tile says in the session it already has. The key is a
 * random secret only the app and its own widget know (the app's private storage on Android, the app group on iPhone),
 * so another app or a web page can open a Home box's page but can never make a tap do anything. What a tap does is read
 * from the saved snapshot, never from the link.
 */
import { formatHomeReading } from '@whombat/client/home-box';
import { homeHouseholdWords, householdSpoken, sharedScreenView } from '@whombat/client/home-box-app';
import { mobileTranslator } from '../i18n/translate';

/** The Home API minor that brings favourites and lights off; an older Home box gets no widget. */
export const HOME_WIDGET_MINOR = 8;
/** Tiles a small or medium widget shows; a large one shows `HOME_WIDGET_TILES_MAX`. */
export const HOME_WIDGET_TILES_SMALL = 4;
export const HOME_WIDGET_TILES_MAX = 8;
/** What the snapshot's shape is, so a newer widget can tell an older app's. */
export const HOME_WIDGET_VERSION = 1;

/** Whether the Home box speaks a Home API with favourites and lights off (2.8 or later in major 2). */
export function homeWidgetSpeaks(api: { major: number; minor: number } | null | undefined): boolean {
  return api?.major === 2 && api.minor >= HOME_WIDGET_MINOR;
}

/** Whether the widget shows the Home box's shared view instead of the person's favourites (2.13 or later in major 2). */
export function homeWidgetShared(api: { major: number; minor: number } | null | undefined): boolean {
  return api?.major === 2 && householdSpoken(api.minor);
}

/** The shared view the widget reads: the home's lights and blinds, as a wall display reads them. */
export const HOME_WIDGET_SHARED_REF = 'homebox:lights';

/**
 * What this iPhone build may do with the Home widget: whether it is switched on, the App Group the app and the widget
 * extension each carry, and whether a signed build was checked on a real iPhone.
 */
export interface HomeWidgetIosAccess {
  enabled: boolean;
  appGroup: string | null;
  extensionGroup: string | null;
  signedDeviceChecked: boolean;
}

/**
 * This build's iPhone widget: off. It stays off until the App Group is provisioned with Apple for the app, its share
 * extension and the widget, and a signed build was checked on a physical iPhone (a saved time, refresh, sign-out,
 * revoked access, an expired snapshot and VoiceOver). The pictures in the design are previews, not proof of either. The
 * app works on iPhone without it.
 */
export const HOME_WIDGET_IOS_ACCESS: HomeWidgetIosAccess = {
  enabled: false,
  appGroup: null,
  extensionGroup: null,
  signedDeviceChecked: false,
};

/** The iPhone widget may be used: switched on, checked on a signed iPhone, and the app and widget share one App Group. */
export function homeWidgetIosAvailable(access: HomeWidgetIosAccess | null | undefined): boolean {
  return (
    access?.enabled === true &&
    access.signedDeviceChecked === true &&
    !!access.appGroup &&
    access.appGroup === access.extensionGroup
  );
}

/** Whether the app may write the Home widget's snapshot on this platform: always on Android, on iPhone only when allowed. */
export function homeWidgetWritable(
  platform: string,
  access: HomeWidgetIosAccess | null = HOME_WIDGET_IOS_ACCESS,
): boolean {
  return platform !== 'ios' || homeWidgetIosAvailable(access);
}

/** What an iPhone screen shows for the widget: in-app fallback until entitlements and signed-device check pass. */
export interface HomeWidgetIosFallback {
  available: boolean;
  fallback: 'app' | 'widget';
  title: string;
  detail: string;
  /** Design preview fixtures only; never written to a device store unless `available` is true. */
  fixtures: HomeWidgetIosFixtures;
}

export interface HomeWidgetIosFixtures {
  ready: HomeWidgetSnapshot;
  pending: HomeWidgetSnapshot;
  unconfirmed: HomeWidgetSnapshot;
  expired: HomeWidgetSnapshot;
}

/** Deterministic iPhone widget preview fixtures (never written while entitlements/signed check are incomplete). */
export function homeWidgetIosFixtures(
  locale?: string | null,
  now: number = Date.parse('2026-12-12T21:01:30Z'),
): HomeWidgetIosFixtures {
  const base = { box: 'box_ios_fixture', boxName: 'Home', key: 'i'.repeat(43), locale: locale ?? null, now };
  const makePage = (
    targets: HomeWidgetSharedRead['page']['targets'],
    expiresOffsetMs: number,
  ): HomeWidgetSharedRead => ({
    receivedAt: now,
    page: {
      privacy: 'shared',
      expires: new Date(now + expiresOffsetMs).toISOString(),
      targets,
      next: null,
    },
  });
  return {
    ready: homeWidgetSharedSnapshot({
      ...base,
      shared: makePage(
        [
          {
            target: 'ht_g4nxa73wsyfkcazv',
            revision: 7,
            kind: 'light',
            power: 'on',
            percent: null,
            basis: 'measured',
            result: 'confirmed',
            end: null,
            controls: ['power'],
          },
          {
            target: 'ht_blindblindaaaaaa',
            revision: 1,
            kind: 'blind',
            power: 'unknown',
            percent: 60,
            basis: 'measured',
            result: 'confirmed',
            end: null,
            controls: ['position'],
          },
        ],
        600_000,
      ),
    }),
    pending: homeWidgetSharedSnapshot({
      ...base,
      shared: makePage(
        [
          {
            target: 'ht_g4nxa73wsyfkcazv',
            revision: 7,
            kind: 'light',
            power: 'on',
            percent: null,
            basis: 'measured',
            result: 'pending',
            end: null,
            controls: [],
          },
        ],
        600_000,
      ),
    }),
    unconfirmed: homeWidgetSharedSnapshot({
      ...base,
      shared: makePage(
        [
          {
            target: 'ht_g4nxa73wsyfkcazv',
            revision: 7,
            kind: 'light',
            power: 'on',
            percent: null,
            basis: 'measured',
            result: 'not_confirmed',
            end: null,
            controls: ['power'],
          },
        ],
        600_000,
      ),
    }),
    expired: homeWidgetSharedSnapshot({
      ...base,
      shared: makePage(
        [
          {
            target: 'ht_g4nxa73wsyfkcazv',
            revision: 7,
            kind: 'light',
            power: 'on',
            percent: null,
            basis: 'measured',
            result: 'confirmed',
            end: null,
            controls: ['power'],
          },
        ],
        -1_000,
      ),
    }),
  };
}

/** Entitlement-aware iPhone widget status: falls back to the app whenever provisioning or device verification is absent. */
export function homeWidgetIosFallback(
  access: HomeWidgetIosAccess | null | undefined = HOME_WIDGET_IOS_ACCESS,
  locale?: string | null,
  now?: number,
): HomeWidgetIosFallback {
  const w = homeHouseholdWords(locale);
  const available = homeWidgetIosAvailable(access);
  return {
    available,
    fallback: available ? 'widget' : 'app',
    title: available ? w.widget.title : w.widget.iphoneTitle,
    detail: available ? w.widget.intro : w.widget.iphoneOff,
    fixtures: homeWidgetIosFixtures(locale, now),
  };
}

/** A reading as the Home box sends it (only what the widget reads of it). */
export type HomeWidgetReading =
  | { kind: 'number'; value: number; unit: string }
  | { kind: 'on'; on: boolean }
  | { kind: 'open'; open: boolean }
  | { kind: 'presence'; present: boolean }
  | { kind: 'state'; state: string }
  | { kind: 'colour'; hue: number; saturation: number };

/** One of the person's favourites as `favourites` answers it (only what the widget reads of it). */
export type HomeWidgetFavourite =
  | {
      kind: 'value';
      value: string;
      device: string;
      deviceName: string;
      name: string;
      roomName: string | null;
      reading: HomeWidgetReading | null;
      control: { word: string; range: { kind: string } } | null;
    }
  | { kind: 'scene'; scene: string; name: string; roomName: string | null };

/** What a tap does: switch a value, set a scene, switch off every light, or nothing beyond opening Home. */
export type HomeWidgetAct =
  | { call: 'control'; device: string; control: string; value: boolean; to: 'on' | 'off' | 'open' | 'closed' }
  | { call: 'scenes.apply'; scene: string }
  | { call: 'lights.off' };

export interface HomeWidgetTile {
  /** The tile's name in links: `v:<value>`, `s:<scene>` or `lights`. */
  id: string;
  name: string;
  /** The room, when it has one. */
  place: string | null;
  /** What it is now (“On”, “21,5 °C”), or “Scene”. */
  state: string;
  /** Drawn as switched on (a light that is on, a door that is open). */
  on: boolean;
  /** What a tap does, said for screen readers. */
  hint: string;
  /** The link a tap opens. */
  url: string;
  /** What the app does on that tap; null only opens Home. */
  act: HomeWidgetAct | null;
}

/** What the app writes for the widget, and the widget draws as it is. */
export interface HomeWidgetSnapshot {
  v: typeof HOME_WIDGET_VERSION;
  box: string;
  boxName: string;
  /** The secret a tap's link must carry. */
  key: string;
  /** When the states were read (epoch ms). */
  updatedAt: number;
  locale: string | null;
  /** Opens the Home box's page (the header, and any tile with nothing to do). */
  open: string;
  /** Said when there are no favourites. */
  empty: string;
  tiles: HomeWidgetTile[];
  lightsOff: HomeWidgetTile;
  /**
   * When a shared view runs out (epoch ms, this phone's clock); favourites have none. The native widget shows no tiles
   * from then on and redraws itself at that moment, so an old reading never stays up while the app isn't running.
   */
  expiresAt?: number;
}

const SCHEME = 'whombat://homebox/';
const KEY = /^[A-Za-z0-9_-]{32,64}$/;

/** The Home box's page. */
export function homeWidgetOpenUrl(box: string): string {
  return `${SCHEME}${encodeURIComponent(box)}`;
}

/** Target state bound into a toggle tile's tap link so a stale widget never issues the opposite command. */
export type HomeWidgetTargetState = 'on' | 'off' | 'open' | 'closed';
const TARGET_STATES = new Set<string>(['on', 'off', 'open', 'closed']);

/** The link of one tile: the Home box's page, naming the tile, carrying the key and (for toggles) its target state. */
export function homeWidgetTapUrl(box: string, id: string, key: string, to?: HomeWidgetTargetState): string {
  const base = `${homeWidgetOpenUrl(box)}?widget=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`;
  return to ? `${base}&to=${to}` : base;
}

/** A tap from the widget in a link that opened the app, or null when the link isn't one. */
export function parseHomeWidgetTap(
  url: string | null | undefined,
): { box: string; id: string; key: string; to?: HomeWidgetTargetState } | null {
  if (!url?.startsWith(SCHEME)) return null;
  const rest = url.slice(SCHEME.length).split('#')[0] ?? '';
  const at = rest.indexOf('?');
  if (at < 0) return null;
  let box: string;
  try {
    box = decodeURIComponent(rest.slice(0, at).replace(/\/+$/, ''));
  } catch {
    return null;
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(box)) return null;
  const query = new URLSearchParams(rest.slice(at + 1));
  const id = query.get('widget');
  const key = query.get('key');
  const to = query.get('to');
  if (!id || !key || id.length > 300 || !KEY.test(key)) return null;
  if (to !== null && !TARGET_STATES.has(to)) return null;
  return to ? { box, id, key, to: to as HomeWidgetTargetState } : { box, id, key };
}

/** A new secret for the widget's links: 32 random bytes, base64url. */
export function newHomeWidgetKey(random: (bytes: Uint8Array) => Uint8Array = defaultRandom): string {
  const bytes = random(new Uint8Array(32));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (const b of bytes) out += alphabet[b & 63];
  return out;
}

function defaultRandom(bytes: Uint8Array): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) throw new Error('No secure random source for the widget key');
  return c.getRandomValues(bytes);
}

/** The two strings are the same, compared without stopping at the first difference. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The tile's id for a favourite. */
export function homeWidgetTileId(row: HomeWidgetFavourite): string {
  return row.kind === 'value' ? `v:${row.value}` : `s:${row.scene}`;
}

/**
 * What one tap on a favourite does: a scene is set; a value that switches (on/off, open/closed) goes to the other side
 * of what the widget shows, so a tap never does more than the tile says. Unknown states, numbers, states, colours and
 * read-only values only open Home, where the person picks.
 */
export function homeWidgetActOf(row: HomeWidgetFavourite): HomeWidgetAct | null {
  if (row.kind === 'scene') return { call: 'scenes.apply', scene: row.scene };
  const range = row.control?.range.kind;
  if (!row.control || (range !== 'on' && range !== 'open')) return null;
  if (range === 'on') {
    if (row.reading?.kind !== 'on') return null;
    const on = row.reading.on;
    return {
      call: 'control',
      device: row.device,
      control: row.control.word,
      value: !on,
      to: on ? 'off' : 'on',
    };
  }
  if (row.reading?.kind !== 'open') return null;
  const open = row.reading.open;
  return {
    call: 'control',
    device: row.device,
    control: row.control.word,
    value: !open,
    to: open ? 'closed' : 'open',
  };
}

function isOn(row: HomeWidgetFavourite): boolean {
  if (row.kind === 'scene' || !row.reading) return false;
  if (row.reading.kind === 'on') return row.reading.on;
  if (row.reading.kind === 'open') return row.reading.open;
  return false;
}

export interface HomeWidgetInput {
  box: string;
  boxName: string;
  key: string;
  rows: readonly HomeWidgetFavourite[];
  locale?: string | null;
  now?: number;
}

/** The snapshot the widget draws: the first eight favourites in the person's order, and All lights off. */
export function homeWidgetSnapshot(input: HomeWidgetInput): HomeWidgetSnapshot {
  const { t } = mobileTranslator(input.locale);
  const rows = input.rows.slice(0, HOME_WIDGET_TILES_MAX);
  const deviceNames = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === 'value') deviceNames.set(row.deviceName, (deviceNames.get(row.deviceName) ?? 0) + 1);
  }
  const open = homeWidgetOpenUrl(input.box);
  const tiles = rows.map((row): HomeWidgetTile => {
    const id = homeWidgetTileId(row);
    const act = homeWidgetActOf(row);
    const name =
      row.kind === 'scene'
        ? row.name
        : (deviceNames.get(row.deviceName) ?? 0) > 1
          ? `${row.deviceName} · ${row.name}`
          : row.deviceName;
    const state =
      row.kind === 'scene'
        ? t('homeWidget.scene')
        : formatHomeReading(row.reading as Parameters<typeof formatHomeReading>[0], input.locale);
    const hint = !act
      ? t('homeWidget.hint.show')
      : act.call === 'scenes.apply'
        ? t('homeWidget.hint.scene')
        : act.call === 'control'
          ? t(
              act.to === 'on'
                ? 'homeWidget.hint.on'
                : act.to === 'off'
                  ? 'homeWidget.hint.off'
                  : act.to === 'open'
                    ? 'homeWidget.hint.open'
                    : 'homeWidget.hint.close',
            )
          : t('homeWidget.lightsOffHint');
    return {
      id,
      name,
      place: row.roomName,
      state,
      on: isOn(row),
      hint,
      url: act
        ? homeWidgetTapUrl(input.box, id, input.key, act.call === 'control' ? act.to : undefined)
        : open,
      act,
    };
  });
  return {
    v: HOME_WIDGET_VERSION,
    box: input.box,
    boxName: input.boxName,
    key: input.key,
    updatedAt: input.now ?? Date.now(),
    locale: input.locale ?? null,
    open,
    empty: t('homeWidget.empty'),
    tiles,
    lightsOff: {
      id: 'lights',
      name: t('homeWidget.lightsOff'),
      place: null,
      state: '',
      on: false,
      hint: t('homeWidget.lightsOffHint'),
      url: homeWidgetTapUrl(input.box, 'lights', input.key),
      act: { call: 'lights.off' },
    },
  };
}

/** The Home box's shared view as `targets.shared` answered it, and when this phone read it. */
export interface HomeWidgetSharedRead {
  page: NonNullable<Parameters<typeof sharedScreenView>[0]['page']>;
  /** When this phone received it (epoch ms). */
  receivedAt: number;
}

export interface HomeWidgetSharedInput {
  box: string;
  boxName: string;
  key: string;
  /** The last read of the shared view, or null before one (or after Home refused it). */
  shared: HomeWidgetSharedRead | null;
  locale?: string | null;
  now?: number;
}

/**
 * The snapshot of a Home box at 2.13: its shared view's lights and blinds with neutral labels, their state and when it
 * was read, every tap only opening the app; no names, places, favourites or commands. An expired or missing view has
 * no tiles and says to open Home. The shape is the favourites' (`v` 1), so the widget draws it as it always has.
 */
export function homeWidgetSharedSnapshot(input: HomeWidgetSharedInput): HomeWidgetSnapshot {
  const w = homeHouseholdWords(input.locale);
  const now = input.now ?? Date.now();
  const open = homeWidgetOpenUrl(input.box);
  const view = sharedScreenView({
    kind: 'wall',
    page: input.shared?.page ?? null,
    receivedAt: input.shared?.receivedAt ?? null,
    localNow: now,
    o: { locale: input.locale ?? null },
  });
  const tileState = (t: (typeof view.tiles)[number]): string => {
    const qualify = (note: string) => (t.value === w.shared.unknown ? note : `${t.value} · ${note}`);
    if (t.pending) return qualify(w.shared.waiting);
    if (t.result === 'not_confirmed') return qualify(w.shared.notConfirmed);
    if (t.basis === 'inferred') return qualify(w.shared.estimated);
    return t.value;
  };
  const tiles = view.tiles.slice(0, HOME_WIDGET_TILES_MAX).map(
    (t): HomeWidgetTile => ({
      id: `t:${t.target}`,
      name: t.label,
      place: null,
      state: tileState(t),
      on: t.lit,
      hint: t.hint,
      url: open,
      act: null,
    }),
  );
  return {
    v: HOME_WIDGET_VERSION,
    box: input.box,
    // The native widget draws no time of its own: the header says when Home was read, so a saved reading is never
    // taken for a current one.
    boxName: view.stamp ? `${input.boxName} · ${view.stamp}` : input.boxName,
    key: input.key,
    updatedAt: view.state === 'ready' && input.shared ? input.shared.receivedAt : now,
    locale: input.locale ?? null,
    open,
    empty: w.shared.expired,
    tiles,
    // Where favourites had All lights off: Open Home, which only opens the app for a fresh read.
    lightsOff: {
      id: 'open',
      name: w.act.openHome,
      place: null,
      state: '',
      on: false,
      hint: w.widget.intro,
      url: open,
      act: null,
    },
    ...(tiles.length && input.shared ? { expiresAt: Date.parse(input.shared.page.expires) } : {}),
  };
}

/**
 * The snapshot to save instead when the saved one's shared view ran out: the same without its tiles, saying to open
 * Home. Null when there is nothing to change. For an app start or return, so a widget written before the app was
 * stopped is put right as soon as the app runs again.
 */
export function homeWidgetRunOut(saved: string | null | undefined, now: number): string | null {
  const snapshot = readHomeWidgetSnapshot(saved);
  if (!snapshot || snapshot.expiresAt === undefined || snapshot.expiresAt > now || !snapshot.tiles.length)
    return null;
  const { expiresAt: _ranOut, ...rest } = snapshot;
  return JSON.stringify({ ...rest, tiles: [] } satisfies HomeWidgetSnapshot);
}

/** A saved snapshot read back from the phone, or null when there is none or it isn't one. */
export function readHomeWidgetSnapshot(json: string | null | undefined): HomeWidgetSnapshot | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as Partial<HomeWidgetSnapshot> | null;
    if (
      !value ||
      value.v !== HOME_WIDGET_VERSION ||
      typeof value.box !== 'string' ||
      typeof value.key !== 'string' ||
      !KEY.test(value.key) ||
      !Array.isArray(value.tiles) ||
      !value.lightsOff ||
      (value.expiresAt !== undefined && !Number.isFinite(value.expiresAt))
    )
      return null;
    return value as HomeWidgetSnapshot;
  } catch {
    return null;
  }
}

/**
 * The tile a tap names, from the snapshot the app saved: only when the link carries that snapshot's key and names its
 * Home box. Null for anything else, which then only opens the Home box's page.
 */
export function homeWidgetTapOf(
  saved: HomeWidgetSnapshot | null,
  tap: { box: string; id: string; key: string; to?: HomeWidgetTargetState },
): HomeWidgetTile | null {
  if (!saved || saved.box !== tap.box || !sameSecret(saved.key, tap.key)) return null;
  if (tap.id === saved.lightsOff.id) return saved.lightsOff;
  const tile = saved.tiles.find((t) => t.id === tap.id && t.act) ?? null;
  if (!tile?.act) return null;
  // Toggle controls carry the exact target state shown on the widget tile; if the saved state changed meanwhile, open
  // Home instead of issuing the opposite command.
  if (tile.act.call === 'control' && tap.to !== tile.act.to) return null;
  return tile;
}

/** The Home API call for a tap, with the request id that makes it safe to send again. */
export function homeWidgetCall(
  act: HomeWidgetAct,
  request: string,
):
  | { call: 'control'; input: { device: string; control: string; value: boolean; request: string } }
  | { call: 'scenes.apply'; input: { scene: string; request: string } }
  | { call: 'lights.off'; input: { where: { home: true }; request: string } } {
  switch (act.call) {
    case 'control':
      return {
        call: 'control',
        input: { device: act.device, control: act.control, value: act.value, request },
      };
    case 'scenes.apply':
      return { call: 'scenes.apply', input: { scene: act.scene, request } };
    case 'lights.off':
      return { call: 'lights.off', input: { where: { home: true }, request } };
  }
}

/** What the app says once a tap is done, in plain words. */
export function homeWidgetDoneText(
  tile: HomeWidgetTile,
  answer: { failed?: readonly unknown[] } | null,
  locale?: string | null,
): string {
  const { t, tp } = mobileTranslator(locale);
  const act = tile.act;
  if (!act || act.call === 'lights.off') {
    const failed = answer?.failed?.length ?? 0;
    return failed > 0 ? tp('homeWidget.done.lightsFailed', failed) : t('homeWidget.done.lightsOff');
  }
  if (act.call === 'scenes.apply') return t('homeWidget.done.scene', { name: tile.name });
  return t(`homeWidget.done.${act.to}`, { name: tile.name });
}

/**
 * The favourites with the readings a `values` live message brought; the same array when none of them changed, so an
 * unchanged widget isn't written again.
 */
export function homeWidgetWithValues<R extends HomeWidgetFavourite>(
  rows: readonly R[],
  changes: readonly { value: string; reading: HomeWidgetReading | null }[],
): readonly R[] {
  const byValue = new Map(changes.map((c) => [c.value, c.reading]));
  let changed = false;
  const next = rows.map((row) => {
    if (row.kind !== 'value' || !byValue.has(row.value)) return row;
    const reading = byValue.get(row.value) ?? null;
    if (JSON.stringify(reading) === JSON.stringify(row.reading)) return row;
    changed = true;
    return { ...row, reading };
  });
  return changed ? next : rows;
}
