/** Servers from the hosts service: a Mac's screen (`hosts.screen`). */

import { z } from 'zod';
import { coreTranslator } from '../i18n/catalog.js';
import { utf8ByteLength } from '../text/utf8.js';
import { Id } from './hosts-fields.js';
import { HostMacHelper, HostMacScreen } from './hosts-platforms.js';

/* A Mac's screen (`hosts.screen`, Whombat macos-servers.md) -------------------------------------------- */

/**
 * What `hosts.screen` does on a Mac: `status`; `look` (a screenshot); by position `click`, `drag`, `scroll`, `type`,
 * `keys`; `unlock` (types the Mac's own password the agent keeps); `password` (types it into a macOS password prompt
 * that is in front, never into anything else); the screen account (`account.set`,
 * `account.check`, `account.clear`); and by name through Whombat Helper (`ui.apps`, `ui.list`, `ui.press`, `ui.set`,
 * `ui.menu`, `ui.focus`, `ui.open`, `ui.action` (an element's own named action, “Play”), `ui.quit`), and the Mac's maps
 * (`map.geocode`: places for addresses, `map.snapshot`: a map picture; docs/archive/implementation/macos/findmy.md).
 */
export const HOST_SCREEN_OPS = [
  'status',
  'look',
  'click',
  'drag',
  'scroll',
  'type',
  'keys',
  'unlock',
  'password',
  'account.set',
  'account.check',
  'account.clear',
  'ui.apps',
  'ui.list',
  'ui.press',
  'ui.set',
  'ui.menu',
  'ui.focus',
  'ui.open',
  'ui.action',
  'ui.quit',
  'map.geocode',
  'map.snapshot',
] as const;
export const HostScreenOp = z.enum(HOST_SCREEN_OPS);
export type HostScreenOp = z.infer<typeof HostScreenOp>;

/**
 * The ops that only read the Mac's state: `status`, which the hosts service checks at operator and doesn't audit. Every
 * other op is an owner's at admin: a look and the two UI lists too, since a screenshot and other apps' fields show the
 * person's whole desktop (the hosts service audits those three with the op and the app only).
 */
export const HOST_SCREEN_READ_OPS: readonly HostScreenOp[] = ['status'];

/**
 * How long a screen step may take end to end, in ms: `password` and `unlock` type the Mac's password one checked key at
 * a time (the hosts service gives them 60 s and answers within 65 s), every other step 30 s (35 s with the socket).
 */
export function hostScreenTimeoutMs(op: HostScreenOp): number {
  return op === 'password' || op === 'unlock' ? 70_000 : 35_000;
}

/** Why a screen step didn't work, as the Mac's agent says (`HostScreenResult.code`); `hostScreenProblemText` words it. */
export const HOST_SCREEN_CODES = [
  'invalid_request',
  'unsupported',
  'no_screen',
  'no_account',
  'sign_in_failed',
  'no_helper',
  'no_access',
  /** The screen account isn't an administrator: the Mac can't type its password into an admin prompt by itself. */
  'not_admin',
  'not_found',
  'locked',
  'no_prompt',
  'busy',
  'timeout',
  'failed',
] as const;
export const HostScreenCode = z.enum(HOST_SCREEN_CODES);
export type HostScreenCode = z.infer<typeof HostScreenCode>;

/**
 * What the hosts service takes in a screen step (its own table): text in characters, the account in bytes (Apple's
 * sign-in takes at most 63 of each), positions in the screen's pixels.
 */
export const HOST_SCREEN_LIMITS = {
  /** `ui.set`'s value. */
  text: 10_000,
  /** `type`: typed key by key through Screen Sharing, so shorter. */
  typeText: 2000,
  keys: 500,
  /** `app`, `window` and `name`. */
  name: 200,
  /** One role or a comma list of them. */
  role: 64,
  target: 2048,
  /** `ui.menu`: at most this many items, each at most `name` long. */
  path: 8,
  /** `x`, `y`, `toX`, `toY`: 0 up to this. */
  position: 16_384,
  /** `dx`, `dy`: this many steps either way. */
  scroll: 50,
  /** `look`'s `maxW` (0: full size). */
  width: 8192,
  /** `ui.list`'s most elements (300 when not asked). */
  list: 1000,
  /** The account's user and password, each in UTF-8 bytes. */
  accountBytes: 63,
  /** `map.geocode`: at most this many addresses, each at most `query` characters. */
  queries: 8,
  query: 300,
  /** `map.snapshot`: at most this many pins, a picture of `mapSide` points a side at most (64 at least). */
  pins: 20,
  mapSide: 1600,
} as const;

/** The longest text `ui.set` takes (`type` takes `HOST_SCREEN_LIMITS.typeText`). */
export const HOST_SCREEN_TEXT_MAX = HOST_SCREEN_LIMITS.text;
/** The most elements `ui.list` answers (300 when not asked). */
export const HOST_SCREEN_LIST_MAX = HOST_SCREEN_LIMITS.list;

const L = HOST_SCREEN_LIMITS;
const Px = z.number().int().min(0).max(L.position);
const ScreenName = z.string().min(1).max(L.name);
const Lat = z.number().min(-90).max(90);
const Lon = z.number().min(-180).max(180);
/** A map's span: its shorter side in metres, from a street to half the earth. */
const SpanM = z.number().min(50).max(20_000_000);
const MapSide = z.number().int().min(64).max(L.mapSide);
const AccountPart = z
  .string()
  .min(1)
  .refine((v) => utf8ByteLength(v) <= L.accountBytes, {
    message: `At most ${L.accountBytes} bytes.`,
  });

/**
 * `hosts.screen`'s body: only the fields its op takes, within the hosts service's limits (`HOST_SCREEN_LIMITS`).
 * Positions are the screen's own pixels (`screenW` × `screenH` of a look), `account` only with `account.set` (the
 * Mac's password goes to the Mac and is never kept by Whombat: a secret op).
 */
export const HostScreenBody = z
  .strictObject({
    op: HostScreenOp,
    x: Px.optional(),
    y: Px.optional(),
    toX: Px.optional(),
    toY: Px.optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    clicks: z.number().int().min(1).max(3).optional(),
    dx: z.number().int().min(-L.scroll).max(L.scroll).optional(),
    dy: z.number().int().min(-L.scroll).max(L.scroll).optional(),
    text: z.string().max(L.text).optional(),
    /** `cmd+q`, `return`, `cmd+shift+4`, `tab tab space`. */
    keys: z.string().min(1).max(L.keys).optional(),
    /** `look`: scaled down to at most this width (0: full size). */
    maxW: z.number().int().min(0).max(L.width).optional(),
    format: z.enum(['png', 'jpeg']).optional(),
    /** `ui.*`: an app's name or bundle id; absent: the app in front. */
    app: ScreenName.optional(),
    window: ScreenName.optional(),
    name: ScreenName.optional(),
    /** button, checkbox, switch, text_field, menu_item, link, tab, row, popup, radio or any (a comma list too). */
    role: z.string().min(1).max(L.role).optional(),
    index: z.number().int().min(0).max(1000).optional(),
    /** `ui.menu`: the menu bar path, `["File", "Save…"]`. */
    path: z.array(ScreenName).min(1).max(L.path).optional(),
    limit: z.number().int().min(1).max(L.list).optional(),
    /** `ui.open`: `accessibility`, an app's name or an https address. */
    target: z.string().min(1).max(L.target).optional(),
    account: z.strictObject({ user: AccountPart, password: AccountPart }).optional(),
    /** `ui.action`: the element's own action, by its name (“Play”, “Directions”). */
    action: ScreenName.optional(),
    /** `map.geocode`: the addresses to find, in order. */
    queries: z.array(z.string().min(1).max(L.query)).min(1).max(L.queries).optional(),
    /** `map.snapshot`: the places to pin (their points come back in order). */
    pins: z
      .array(z.strictObject({ lat: Lat, lon: Lon }))
      .max(L.pins)
      .optional(),
    /** `map.snapshot`: the map's centre and span; absent, the map fits the pins. */
    lat: Lat.optional(),
    lon: Lon.optional(),
    spanM: SpanM.optional(),
    /** `map.snapshot`: the picture's size in points, and 1 or 2 pixels a point. */
    w: MapSide.optional(),
    h: MapSide.optional(),
    scale: z.union([z.literal(1), z.literal(2)]).optional(),
    dark: z.boolean().optional(),
    /** `look`: only this part of the screen, in its pixels (cut before `maxW` scales it). */
    crop: z.strictObject({ x: Px, y: Px, w: Px.min(1), h: Px.min(1) }).optional(),
  })
  .superRefine((b, ctx) => {
    const need = (...fields: (keyof typeof b)[]) => {
      for (const f of fields)
        if (b[f] === undefined) ctx.addIssue({ code: 'custom', path: [f], message: `${b.op} needs ${f}.` });
    };
    if (b.op === 'click') need('x', 'y');
    if (b.op === 'drag') need('x', 'y', 'toX', 'toY');
    if (b.op === 'scroll' && b.dx === undefined && b.dy === undefined) need('dy');
    if (b.op === 'type') need('text');
    if (b.op === 'type' && b.text !== undefined && [...b.text].length > L.typeText)
      ctx.addIssue({
        code: 'too_big',
        origin: 'string',
        maximum: L.typeText,
        inclusive: true,
        path: ['text'],
        message: `type takes at most ${L.typeText} characters.`,
      });
    if (b.op === 'keys') need('keys');
    if (b.op === 'ui.press') need('name');
    if (b.op === 'ui.set') need('text');
    if (b.op === 'ui.menu') need('path');
    if (b.op === 'ui.focus') need('app');
    if (b.op === 'ui.open') need('target');
    if (b.op === 'ui.action') need('name', 'action');
    if (b.op === 'ui.quit') need('app');
    if (b.op === 'map.geocode') need('queries');
    if (b.op === 'map.snapshot') {
      need('w', 'h');
      const centred = b.lat !== undefined && b.lon !== undefined && b.spanM !== undefined;
      if (!centred && !b.pins?.length)
        ctx.addIssue({
          code: 'custom',
          path: ['pins'],
          message: 'map.snapshot needs pins, or lat, lon and spanM.',
        });
    }
    // The Mac types its own password: nothing typed comes along with the step.
    if (b.op === 'password' && b.text !== undefined)
      ctx.addIssue({ code: 'custom', path: ['text'], message: 'password types the Mac’s own password.' });
    if (b.op === 'account.set') need('account');
    else if (b.account !== undefined)
      ctx.addIssue({ code: 'custom', path: ['account'], message: 'Only account.set takes an account.' });
  });
export type HostScreenBody = z.infer<typeof HostScreenBody>;

/**
 * An element on a Mac's screen as Whombat Helper reads it: `id` is good for one list only; the position and
 * size are the screen's pixels (an element on another display lies beyond them).
 */
export const HostUiElement = z.object({
  id: z.string().max(200),
  role: z.string().max(100),
  subrole: z.string().max(100).nullable(),
  title: z.string().max(400).nullable(),
  description: z.string().max(400).nullable(),
  value: z.string().max(400).nullable(),
  identifier: z.string().max(400).nullable(),
  enabled: z.boolean(),
  focused: z.boolean(),
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int(),
  h: z.number().int(),
  actions: z.array(z.string().max(100)).max(30),
  app: z.string().max(200).nullable(),
  window: z.string().max(300).nullable(),
});
export type HostUiElement = z.infer<typeof HostUiElement>;

/** An app running on a Mac, with its windows' titles. */
export const HostUiApp = z.object({
  name: z.string().max(200),
  bundleId: z.string().max(200).nullable(),
  pid: z.number().int(),
  active: z.boolean(),
  windows: z.array(z.string().max(300)).max(100),
});
export type HostUiApp = z.infer<typeof HostUiApp>;

/** A place the Mac's geocoder found for an address: about `accuracyM` metres. */
export const HostMapPlace = z.object({
  lat: z.number(),
  lon: z.number(),
  accuracyM: z.number().nonnegative(),
});
export type HostMapPlace = z.infer<typeof HostMapPlace>;

/** Where a pin falls in a map picture, in the points the picture was asked in. */
export const HostMapPoint = z.object({ x: z.number(), y: z.number() });
export type HostMapPoint = z.infer<typeof HostMapPoint>;

/** The largest screenshot `hosts.screen` answers (base64 characters). */
export const HOST_SCREEN_IMAGE_MAX = 12_000_000;

/**
 * `hosts.screen`'s answer: `ok` with what the op gives back (a `look`'s picture as base64 with its size and the screen's,
 * `ui.list`'s elements, `ui.apps`' apps, the element pressed or set, the screen's state after `status`, `unlock` and
 * the account steps), or `ok: false` with the Mac's own reason (`code`, `message`: `not_found` lists up to ten names that
 * came close). `message` comes with a step that worked too, when the Mac has something to add (“The Mac locks again
 * when this screen session ends.”); `screenMessageText` makes it fit to show. `auditId`: the hosts service's audit
 * line of a step.
 */
export const HostScreenResult = z.object({
  server: Id,
  op: HostScreenOp,
  ok: z.boolean(),
  code: HostScreenCode.optional(),
  message: z.string().max(2000).optional(),
  imageB64: z.string().max(HOST_SCREEN_IMAGE_MAX).optional(),
  format: z.enum(['png', 'jpeg']).optional(),
  /** The picture's size. */
  w: z.number().int().nonnegative().optional(),
  h: z.number().int().nonnegative().optional(),
  /** The screen's size in pixels: what positions count in. */
  screenW: z.number().int().nonnegative().optional(),
  screenH: z.number().int().nonnegative().optional(),
  elements: z.array(HostUiElement).max(HOST_SCREEN_LIST_MAX).optional(),
  apps: z.array(HostUiApp).max(200).optional(),
  element: HostUiElement.optional(),
  status: HostMacScreen.optional(),
  helper: HostMacHelper.optional(),
  truncated: z.boolean().optional(),
  /** `map.geocode`: a place for each address, in order; null where the Mac found none. */
  places: z.array(HostMapPlace.nullable()).max(L.queries).optional(),
  /** `map.snapshot`: where each pin is in the picture, in the asked points; null where it falls outside. */
  points: z.array(HostMapPoint.nullable()).max(L.pins).optional(),
  /** `map.snapshot`: the region drawn (its centre and its shorter side in metres). */
  lat: z.number().optional(),
  lon: z.number().optional(),
  spanM: z.number().optional(),
  auditId: z.string().max(200).optional(),
});
export type HostScreenResult = z.infer<typeof HostScreenResult>;

/** `hosts.screenLook`'s query: a screenshot at most `maxW` wide (full size when absent), PNG unless JPEG is asked. */
export const HostScreenLookQuery = z.object({
  maxW: z.coerce.number().int().min(64).max(HOST_SCREEN_LIMITS.width).optional(),
  format: z.enum(['png', 'jpeg']).optional(),
});
export type HostScreenLookQuery = z.infer<typeof HostScreenLookQuery>;

/** The longest note of the Mac's own that Whombat shows (a person's sentence or two). */
export const HOST_SCREEN_MESSAGE_SHOWN_MAX = 300;

/**
 * The Mac's own words about a step (`HostScreenResult.message`), fit to show: one line, without control characters,
 * with curly apostrophes and at most `HOST_SCREEN_MESSAGE_SHOWN_MAX` characters; null when it says nothing.
 */
export function screenMessageText(message: string | null | undefined): string | null {
  if (!message) return null;
  const line = message
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\w)'(\w)/g, '$1’$2');
  if (!line) return null;
  if (line.length <= HOST_SCREEN_MESSAGE_SHOWN_MAX) return line;
  const cut = line.slice(0, HOST_SCREEN_MESSAGE_SHOWN_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > HOST_SCREEN_MESSAGE_SHOWN_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/**
 * Why a screen step didn't work, in a sentence a person reads: `server` is the Mac's name. When the Mac said why a step
 * failed (“The password prompt is still there after typing the password: the Mac may have refused it.”), its own
 * words come through; `not_found` adds the Mac's own list of close names when there is one.
 */
export function hostScreenProblemText(
  code: HostScreenCode,
  server: string,
  message?: string | null,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const said = screenMessageText(message);
  switch (code) {
    // The Mac's own words first where it gave some (“something else answered on Screen Sharing's port”, “nobody is
    // signed in”), then what the person can do.
    case 'no_screen':
      // The Mac's own words may already say how to switch it on: then they're enough.
      if (said && /System Settings/.test(said)) return said;
      return tr.t('hostScreen.no_screen', { said: said ?? tr.t('hostScreen.no_screen.off', { server }) });
    case 'no_account':
    case 'sign_in_failed':
    case 'not_admin':
      return tr.t(`hostScreen.${code}`, { server });
    case 'not_found': {
      const none = tr.t('hostScreen.not_found', { server });
      return said ? `${none} ${said}` : none;
    }
    case 'no_helper':
    case 'no_access':
    case 'locked':
    case 'no_prompt':
    case 'busy':
    case 'timeout':
    case 'unsupported':
    case 'invalid_request':
    case 'failed':
      return said ?? tr.t(`hostScreen.${code}`, { server });
  }
}

export const HostSnapshot = z.object({
  name: z.string(),
  created: z.string().optional(),
  description: z.string().optional(),
  parent: z.string().optional(),
  memory: z.boolean().optional(),
  current: z.boolean().optional(),
  sizeBytes: z.number().optional(),
});
export type HostSnapshot = z.infer<typeof HostSnapshot>;
