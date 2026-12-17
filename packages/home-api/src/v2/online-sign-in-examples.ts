/**
 * Examples of Home API 2.42 in the made-up Juniper Court of 2.35's examples (`media-examples.ts`): Ivo, the owner,
 * signs the kitchen appliances' account in at home. The operator configured the provider's sign-in with its public
 * page; the user code, the handles, the revisions and every time are invented, and no provider was asked.
 * `examples.ts` puts these with the rest.
 */
import { MEDIA_CALL_EXAMPLES, MEDIA_REFS } from './media-examples.js';

const FIRST_CHECK = '2026-12-17T20:16:05+01:00';
const ENDS = '2026-12-17T20:21:00+01:00';
const SIGNED_IN = '2026-12-17T20:17:10+01:00';
const ACCOUNTS = MEDIA_CALL_EXAMPLES.online.output;
const KITCHEN = ACCOUNTS.accounts[0];

export const ONLINE_SIGN_IN_REFS = {
  handle: 'osi_k7m2q4w6e3r5t7y2u4i6o3p5a7s2d4f6',
  replaced: 'osi_z2x4c6v3b5n7m2l4k6j3h5g7f2d4s6a3',
  revision: 'b7c8d9e0f1a2b3c4d5e6f708192a3b4c',
  signedIn: '5d6e7f8091a2b3c4d5e6f708192a3b4c',
  account: MEDIA_REFS.kitchen,
  userCode: 'KQ7D-M4TX',
} as const;

/** The operator's setting that switches Home Connect's sign-in on for this Home box. */
export const ONLINE_SIGN_IN_SETTING = {
  provider: 'home_connect',
  verification: 'https://api.home-connect.com/security/oauth/device_verify',
} as const;

/** `online` at 2.42 on the home network, with the setting: Ivo may sign the account in here. */
export const ONLINE_WITH_SIGN_IN = {
  ...ACCOUNTS,
  revision: ONLINE_SIGN_IN_REFS.revision,
  on: true,
  providers: [{ provider: 'home_connect', offered: ['identify', 'monitor'], signIn: 'device' }],
} as const;

const start = {
  action: 'start',
  revision: ONLINE_SIGN_IN_REFS.revision,
  account: ONLINE_SIGN_IN_REFS.account,
  scopes: ['identify', 'monitor'],
} as const;
const check = { action: 'check', handle: ONLINE_SIGN_IN_REFS.handle } as const;
const cancel = { action: 'cancel', handle: ONLINE_SIGN_IN_REFS.handle } as const;

/** Every kind of answer of `online.signIn`, with the input that asks it. */
export const ONLINE_SIGN_IN_EXAMPLES = {
  start: {
    input: start,
    output: {
      status: 'started',
      handle: ONLINE_SIGN_IN_REFS.handle,
      account: ONLINE_SIGN_IN_REFS.account,
      provider: 'home_connect',
      scopes: ['identify', 'monitor'],
      userCode: ONLINE_SIGN_IN_REFS.userCode,
      verification: ONLINE_SIGN_IN_SETTING.verification,
      expires: ENDS,
      checkAfter: FIRST_CHECK,
    },
  },
  /** Ivo hasn't finished at the provider's page yet. */
  pending: {
    input: check,
    output: {
      status: 'pending',
      handle: ONLINE_SIGN_IN_REFS.handle,
      account: ONLINE_SIGN_IN_REFS.account,
      expires: ENDS,
      checkAfter: '2026-12-17T20:16:20+01:00',
      failure: null,
    },
  },
  /** The provider couldn't be reached for the last check: still pending, tried again only when checked. */
  pendingUnreachable: {
    input: check,
    output: {
      status: 'pending',
      handle: ONLINE_SIGN_IN_REFS.handle,
      account: ONLINE_SIGN_IN_REFS.account,
      expires: ENDS,
      checkAfter: '2026-12-17T20:16:40+01:00',
      failure: 'unreachable',
    },
  },
  signedIn: {
    input: check,
    output: {
      status: 'signed_in',
      revision: ONLINE_SIGN_IN_REFS.signedIn,
      account: {
        ...KITCHEN,
        status: 'active',
        granted: ['identify', 'monitor'],
        signedIn: SIGNED_IN,
      },
    },
  },
  denied: { input: check, output: { status: 'ended', account: ONLINE_SIGN_IN_REFS.account, why: 'denied' } },
  expired: {
    input: check,
    output: { status: 'ended', account: ONLINE_SIGN_IN_REFS.account, why: 'expired' },
  },
  cancelled: { input: cancel, output: { status: 'cancelled', account: ONLINE_SIGN_IN_REFS.account } },
  /** The provider said too many: nothing is pending, and Ivo may start again after `retryAt`. */
  rateLimited: {
    input: start,
    output: {
      status: 'failed',
      account: ONLINE_SIGN_IN_REFS.account,
      failure: 'rate_limited',
      retryAt: '2026-12-17T20:26:00+01:00',
    },
  },
  /** The operator configured no sign-in for the provider: the default. */
  notOffered: {
    input: start,
    output: { status: 'refused', why: 'not_offered', revision: ONLINE_SIGN_IN_REFS.revision },
  },
  stale: {
    input: start,
    output: { status: 'refused', why: 'stale', revision: ONLINE_SIGN_IN_REFS.signedIn },
  },
  /** Through the box's own Link: nothing is read or asked. */
  route: { input: start, output: { status: 'refused', why: 'route', revision: null } },
  /** A second start replaced it, or it ended already. */
  unknownHandle: {
    input: { action: 'check', handle: ONLINE_SIGN_IN_REFS.replaced },
    output: { status: 'refused', why: 'unknown_handle', revision: null },
  },
} as const;

export const ONLINE_SIGN_IN_CALL_EXAMPLES = {
  'online.signIn': ONLINE_SIGN_IN_EXAMPLES.start,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const ONLINE_SIGN_IN_REFUSED = [
  { call: 'online.signIn', input: { ...start, scopes: ['monitor', 'control'] }, why: 'read scopes only' },
  { call: 'online.signIn', input: { ...start, scopes: ['settings'] }, why: 'never settings' },
  { call: 'online.signIn', input: { ...start, scopes: [] }, why: 'a start asks for a scope' },
  { call: 'online.signIn', input: { ...start, scopes: ['monitor', 'monitor'] }, why: 'each scope once' },
  {
    call: 'online.signIn',
    input: { action: 'start', account: ONLINE_SIGN_IN_REFS.account, scopes: ['monitor'] },
    why: 'a start names the revision seen',
  },
  {
    call: 'online.signIn',
    input: { action: 'start', revision: ONLINE_SIGN_IN_REFS.revision, scopes: ['monitor'] },
    why: 'and an existing account',
  },
  {
    call: 'online.signIn',
    input: { ...start, provider: 'home_connect' },
    why: 'the provider is the account’s own',
  },
  { call: 'online.signIn', input: { ...start, clientId: 'invented-client' }, why: 'no client id comes in' },
  { call: 'online.signIn', input: { ...start, clientSecret: 'invented-secret' }, why: 'no secret comes in' },
  {
    call: 'online.signIn',
    input: { ...start, verification: 'https://example.com/verify' },
    why: 'the page is the operator’s, never the app’s',
  },
  { call: 'online.signIn', input: { ...check, deviceCode: 'invented-device-code' }, why: 'no device code' },
  { call: 'online.signIn', input: { ...check, userCode: ONLINE_SIGN_IN_REFS.userCode }, why: 'no user code' },
  {
    call: 'online.signIn',
    input: { action: 'check', handle: ONLINE_SIGN_IN_REFS.account },
    why: 'a handle, never an account',
  },
  {
    call: 'online.signIn',
    input: { action: 'check', handle: 'OSI_K7M2Q4W6E3R5T7Y2U4I6O3P5A7S2D4F6' },
    why: 'the handle exactly',
  },
  { call: 'online.signIn', input: { action: 'check' }, why: 'a check names its handle' },
  {
    call: 'online.signIn',
    input: { ...cancel, account: ONLINE_SIGN_IN_REFS.account },
    why: 'and only its handle',
  },
  { call: 'online.signIn', input: { ...check, action: 'poll' }, why: 'no other action' },
] as const satisfies readonly { call: 'online.signIn'; input: unknown; why: string }[];
