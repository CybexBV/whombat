/**
 * A stand-in Home box for the owner's online accounts and their sign-in (Home API 2.35 and 2.42), for tests and the
 * visual harness: `online`, `online.set` and `online.signIn` over account rows it keeps in memory, the stand-in
 * provider (`fakeOnlineProvider.ts`) and the Home box's side of the sign-in (`fakeOnlineSignIn.ts`). Who asks, at which
 * minor and by which route is set on it (`as`), as a session would say. Every call is kept in `calls`.
 *
 * Nothing here is a real account or provider: the rows, codes and times are made up, and no address is called.
 */
import {
  HOME_ONLINE_SIGN_IN_MINOR,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeRole,
  type HomeRoute,
  ONLINE_ACCOUNTS_MAX,
  type OnlineAccountRow,
  type OnlineOutput,
  OnlineSetInput,
  type OnlineSetOutput,
  OnlineSignInInput,
  onlineRouteAllowed,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  createFakeOnlineProvider,
  FAKE_HOME_CONNECT_PAGE,
  type FakeOnlineProviderOptions,
} from './fakeOnlineProvider';
import { createFakeOnlineSignIn, fakeOnlineSignInAccountsOf } from './fakeOnlineSignIn';

/** The operator's setting that offers Home Connect's sign-in on the stand-in. */
export const FAKE_ONLINE_SIGN_IN_SETTING = {
  provider: 'home_connect',
  verification: FAKE_HOME_CONNECT_PAGE,
} as const;

export interface FakeOnlineHomeOptions {
  now?: () => number;
  rows: readonly OnlineAccountRow[];
  /** The box-wide switch. */
  on?: boolean;
  providers?: readonly Omit<ProviderRow, 'signIn'>[];
  /** The operator's sign-in settings: Home Connect's by default; `[]` offers none. */
  settings?: readonly unknown[];
  /** Who asks: the owner on the home network at 2.42 unless told otherwise. */
  person?: string;
  role?: HomeRole;
  route?: HomeRoute;
  minor?: number;
  provider?: Omit<FakeOnlineProviderOptions, 'now'>;
  random?: (bytes: number) => Uint8Array;
  /** Called before each answer; an answer can be held back to test a lost one. */
  before?: (call: HomeCallName, input: unknown) => void | Promise<void>;
}

type ProviderRow = Extract<OnlineOutput, { status: 'accounts' }>['providers'][number];

const revisionOf = (n: number) => n.toString(16).padStart(32, '0');

export function createFakeOnlineHome(options: FakeOnlineHomeOptions) {
  const now = options.now ?? (() => Date.now());
  let rows: OnlineAccountRow[] = options.rows.map((r) => ({ ...r }));
  let on = options.on ?? true;
  let sequence = 1;
  let revision: string | null = revisionOf(sequence);
  let settings: readonly unknown[] = options.settings ?? [FAKE_ONLINE_SIGN_IN_SETTING];
  let egress = true;
  let vault = true;
  const asker = {
    person: options.person ?? 'hp_owner',
    role: options.role ?? ('owner' as HomeRole),
    route: options.route ?? ('home_network' as HomeRoute),
    minor: options.minor ?? HOME_ONLINE_SIGN_IN_MINOR,
  };
  const providers = options.providers ?? [{ provider: 'home_connect', offered: ['identify', 'monitor'] }];
  const bump = () => {
    sequence += 1;
    revision = revisionOf(sequence);
    return revision;
  };
  const provider = createFakeOnlineProvider({ ...options.provider, now, random: options.random });
  const signIn = createFakeOnlineSignIn({
    now,
    provider,
    accounts: fakeOnlineSignInAccountsOf({ rows: () => rows, revision: () => revision, on: () => on, bump }),
    settings: () => settings,
    egress: () => egress,
    vault: () => vault,
    random: options.random,
  });
  const calls: { call: HomeCallName; input: unknown }[] = [];

  function online(): OnlineOutput {
    if (!onlineRouteAllowed(asker.route)) return { status: 'refused', why: 'route' };
    if (revision === null) return { status: 'unreadable' };
    const consentNow = (r: OnlineAccountRow): OnlineAccountRow =>
      r.revoked === null && r.on && Date.parse(r.consentUntil) <= now() ? { ...r, status: 'expired' } : r;
    return signIn.offered(
      {
        status: 'accounts',
        revision,
        on,
        accounts: rows.map(consentNow),
        providers: providers.map((p) => ({ ...p, offered: [...p.offered], signIn: 'not_offered' as const })),
      },
      asker.route,
      asker.minor,
    );
  }

  function set(input: OnlineSetInput): OnlineSetOutput {
    if (!onlineRouteAllowed(asker.route)) return { status: 'refused', why: 'route', revision: null };
    if (revision === null) return { status: 'refused', why: 'unreadable', revision: null };
    if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
    if (input.action === 'switch') {
      on = input.on;
      return { status: 'done', revision: bump(), account: null };
    }
    if (input.action === 'create') {
      if (rows.length >= ONLINE_ACCOUNTS_MAX) return { status: 'refused', why: 'too_many', revision };
      return { status: 'refused', why: 'scope_not_offered', revision };
    }
    const row = rows.find((r) => r.account === input.account);
    if (!row) return { status: 'refused', why: 'unknown_account', revision };
    if (input.action === 'forget') {
      if (!row.revoked) return { status: 'refused', why: 'not_revoked', revision };
      rows = rows.filter((r) => r !== row);
      return { status: 'done', revision: bump(), account: null };
    }
    if (row.revoked) return { status: 'refused', why: 'revoked', revision };
    const next: OnlineAccountRow =
      input.action === 'enable'
        ? { ...row, on: input.on, status: input.on ? (row.signedIn ? 'active' : 'needs_sign_in') : 'off' }
        : input.action === 'renew'
          ? { ...row, consentUntil: new Date(now() + input.days * 86_400_000).toISOString() }
          : {
              ...row,
              on: false,
              status: 'revoked',
              revoked: { at: new Date(now()).toISOString(), by: 'owner' },
            };
    rows = rows.map((r) => (r === row ? next : r));
    return { status: 'done', revision: bump(), account: next };
  }

  const api: HomeAppApi = {
    call: (async (call: HomeCallName, input: unknown) => {
      calls.push({ call, input });
      await options.before?.(call, input);
      switch (call) {
        case 'online':
          return online();
        case 'online.set':
          return set(OnlineSetInput.parse(input));
        case 'online.signIn':
          if (asker.minor < HOME_ONLINE_SIGN_IN_MINOR)
            throw new HomeBoxV2Error({ code: 'unknown_call', call });
          if (asker.role !== 'owner') throw new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' });
          return signIn.answer(OnlineSignInInput.parse(input), asker.person, asker.route);
        default:
          throw new HomeBoxV2Error({ code: 'unknown_call', call });
      }
    }) as <N extends HomeCallName>(call: N, input: HomeCallInput<N>) => Promise<HomeCallOutput<N>>,
  };

  return {
    api,
    provider,
    signIn,
    calls,
    /** The calls made of one name, in order. */
    callsOf: (name: HomeCallName) => calls.filter((c) => c.call === name).map((c) => c.input),
    /** Who asks now, as the next session would say. */
    as(next: Partial<typeof asker>) {
      Object.assign(asker, next);
    },
    rows: () => rows,
    revision: () => revision,
    /** A change made elsewhere: a new revision. */
    touch: bump,
    setOn(next: boolean) {
      on = next;
      bump();
    },
    setSettings(next: readonly unknown[]) {
      settings = next;
    },
    setEgress(next: boolean) {
      egress = next;
    },
    setVault(next: boolean) {
      vault = next;
    },
    /** Revokes an account elsewhere. */
    revoke(account: string) {
      rows = rows.map((r) =>
        r.account === account
          ? {
              ...r,
              on: false,
              status: 'revoked',
              revoked: { at: new Date(now()).toISOString(), by: 'owner' },
            }
          : r,
      );
      bump();
    },
  };
}

export type FakeOnlineHome = ReturnType<typeof createFakeOnlineHome>;
