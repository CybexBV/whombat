/**
 * The Home box's side of `online.signIn` (Home API 2.41) for the demo Home box, tests and the visual harness, over the
 * stand-in provider (`fakeOnlineProvider.ts`). It makes the contract's own checks in the contract's order
 * (`onlineSignInStartCheck`, `onlineSignInHandleCheck`), reads the provider's answers as a Home box's drivers must
 * (`onlineSignInShown`, `onlineSignInAfterAsk`), keeps one sign-in at a time in memory for the owner who started it,
 * and asks the provider only for a start or a check: nothing polls, retries or waits to be sent.
 *
 * Signing in is off unless the stand-in's operator configured it (`settings`), as on a real Home box. The device code
 * stays here; no answer carries it, and only the start's answer carries the user code and the page.
 */
import {
  HOME_ONLINE_SIGN_IN_MINOR,
  type HomeRoute,
  ONLINE_SCOPES,
  type OnlineAccountRow,
  type OnlineOutput,
  type OnlineProvider,
  type OnlineScope,
  type OnlineSignIn,
  type OnlineSignInAccount,
  type OnlineSignInInput,
  type OnlineSignInOutput,
  type OnlineSignInPending,
  type OnlineSignInRefusal,
  onlineSignInAfterAsk,
  onlineSignInHandleCheck,
  onlineSignInOffer,
  onlineSignInShown,
  onlineSignInStartCheck,
} from '@whombat/home-api/v2';
import type { FakeOnlineProvider } from './fakeOnlineProvider';

/** The accounts a sign-in reads and, once signed in, changes. */
export interface FakeOnlineSignInAccounts {
  /** The accounts' revision now; null when the stored accounts can't be read. */
  revision(): string | null;
  /** The box-wide switch. */
  on(): boolean;
  /** One account as the Home box holds it now; null when there is none. */
  account(id: string): OnlineSignInAccount | null;
  /** Records the account signed in with what the provider granted: the new revision and the row; null when gone. */
  signedIn(
    id: string,
    granted: readonly OnlineScope[],
    at: string,
  ): { revision: string; account: OnlineAccountRow } | null;
}

export interface FakeOnlineSignInBox {
  now(): number;
  accounts: FakeOnlineSignInAccounts;
  provider: FakeOnlineProvider;
  /** The operator's sign-in settings (`OnlineSignInSetting`); none, the default, offers no sign-in. */
  settings?: () => readonly unknown[] | null;
  /** Whether the box lets the drivers reach the provider now. */
  egress?: () => boolean;
  /** Whether the drivers' vault keeps a secret now (`not_saved` when it can't). */
  vault?: () => boolean;
  random?: (bytes: number) => Uint8Array;
}

const REFUSED_WITHOUT_REVISION: ReadonlySet<OnlineSignInRefusal> = new Set([
  'route',
  'unreadable',
  'unknown_handle',
]);
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function platformRandom(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** 160 random bits as a handle: `osi_` and 32 base32 letters. */
function handleOf(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return `osi_${out.slice(0, 32)}`;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function createFakeOnlineSignIn(box: FakeOnlineSignInBox) {
  const random = box.random ?? platformRandom;
  const settings = box.settings ?? (() => null);
  const egress = box.egress ?? (() => true);
  const vault = box.vault ?? (() => true);
  let pending: (OnlineSignInPending & { deviceCode: string }) | null = null;
  let starts: number[] = [];

  const boxNow = (route: HomeRoute) => ({
    now: box.now(),
    route,
    on: box.accounts.on(),
    egress: egress(),
    settings: settings(),
  });

  function refuse(why: OnlineSignInRefusal): OnlineSignInOutput {
    return {
      status: 'refused',
      why,
      revision: REFUSED_WITHOUT_REVISION.has(why) ? null : box.accounts.revision(),
    } as OnlineSignInOutput;
  }

  function start(input: Extract<OnlineSignInInput, { action: 'start' }>, person: string, route: HomeRoute) {
    const now = box.now();
    starts = starts.filter((at) => now - at < 3_600_000);
    const checked = onlineSignInStartCheck(input, {
      ...boxNow(route),
      revision: box.accounts.revision(),
      account: box.accounts.account(input.account),
      startsLastHour: starts.length,
    });
    if (checked.do === 'refuse') return refuse(checked.why);
    // A start that passes replaces the sign-in held, and counts against the hour's starts.
    pending = null;
    starts.push(now);
    const asked = box.provider.authorize(checked.scopes);
    const failed = (
      failure: 'unreachable' | 'timeout' | 'provider_error' | 'rate_limited' | 'rejected' | 'bad_response',
      retryAt: string | null = null,
    ): OnlineSignInOutput => ({ status: 'failed', account: input.account, failure, retryAt });
    if (asked.kind === 'unreachable' || asked.kind === 'timeout') return failed(asked.kind);
    if (asked.kind === 'http') {
      if (asked.status === 429)
        return failed(
          'rate_limited',
          asked.retryAfterSeconds ? iso(now + asked.retryAfterSeconds * 1000) : null,
        );
      if (asked.status >= 500) return failed('provider_error');
      return failed(asked.status >= 400 ? 'rejected' : 'bad_response');
    }
    const shown = onlineSignInShown(asked.body, checked.setting, now);
    const deviceCode = asked.body.device_code;
    if (!shown || typeof deviceCode !== 'string') return failed('bad_response');
    const account = box.accounts.account(input.account);
    if (!account) return failed('bad_response');
    pending = {
      handle: handleOf(random(20)),
      person,
      account: input.account,
      provider: account.provider,
      scopes: checked.scopes,
      expires: shown.expires,
      checkAfter: shown.checkAfter,
      intervalMs: shown.intervalMs,
      failure: null,
      deviceCode,
    };
    return {
      status: 'started',
      handle: pending.handle,
      account: pending.account,
      provider: pending.provider,
      scopes: [...checked.scopes],
      userCode: shown.userCode,
      verification: shown.verification,
      expires: iso(shown.expires),
      checkAfter: iso(shown.checkAfter),
    } satisfies OnlineSignInOutput;
  }

  function onHandle(
    input: Extract<OnlineSignInInput, { action: 'check' | 'cancel' }>,
    person: string,
    route: HomeRoute,
  ) {
    const held = pending;
    const checked = onlineSignInHandleCheck(input, {
      ...boxNow(route),
      person,
      pending: held,
      account: held ? box.accounts.account(held.account) : null,
    });
    if (checked.do === 'refuse' || !held)
      return refuse(checked.do === 'refuse' ? checked.why : 'unknown_handle');
    const pendingAnswer = (p: OnlineSignInPending): OnlineSignInOutput => ({
      status: 'pending',
      handle: p.handle,
      account: p.account,
      expires: iso(p.expires),
      checkAfter: iso(Math.min(p.checkAfter, p.expires)),
      failure: p.failure,
    });
    switch (checked.do) {
      case 'cancel':
        pending = null;
        return { status: 'cancelled', account: held.account } satisfies OnlineSignInOutput;
      case 'end':
        pending = null;
        return { status: 'ended', account: held.account, why: checked.why } satisfies OnlineSignInOutput;
      case 'wait':
        return pendingAnswer(held);
      case 'ask': {
        const now = box.now();
        const { answer, granted } = box.provider.token(held.deviceCode);
        const next = onlineSignInAfterAsk(answer, held, now);
        if (next.next === 'pending') {
          pending = {
            ...held,
            checkAfter: next.checkAfter,
            intervalMs: next.intervalMs,
            failure: next.failure,
          };
          return pendingAnswer(pending);
        }
        pending = null;
        if (next.next === 'end')
          return { status: 'ended', account: held.account, why: next.why } satisfies OnlineSignInOutput;
        if (!vault())
          return { status: 'ended', account: held.account, why: 'not_saved' } satisfies OnlineSignInOutput;
        const done = box.accounts.signedIn(held.account, granted, iso(now));
        if (!done)
          return {
            status: 'ended',
            account: held.account,
            why: 'account_changed',
          } satisfies OnlineSignInOutput;
        return {
          status: 'signed_in',
          revision: done.revision,
          account: done.account,
        } satisfies OnlineSignInOutput;
      }
    }
  }

  return {
    /** `online.signIn` for `person` by `route`, after the session's own checks (owner, Home API 2.41). */
    answer(input: OnlineSignInInput, person: string, route: HomeRoute): OnlineSignInOutput {
      return input.action === 'start' ? start(input, person, route) : onHandle(input, person, route);
    },
    /** How `online` says the owner may sign in with `provider`, for an asker at `minor` by `route`. */
    offer(provider: OnlineProvider, asker: { minor: number; route: HomeRoute }): OnlineSignIn {
      return onlineSignInOffer(provider, settings(), asker);
    },
    /** `online` with each provider's sign-in as this Home box offers it to the asker (`onlineSignInOffer`). */
    offered(output: OnlineOutput, route: HomeRoute, minor = HOME_ONLINE_SIGN_IN_MINOR): OnlineOutput {
      if (output.status !== 'accounts') return output;
      return {
        ...output,
        providers: output.providers.map((p) => ({
          ...p,
          signIn: onlineSignInOffer(p.provider, settings(), { minor, route }),
        })),
      };
    },
    /** The sign-in held, without its device code, for a test; null when none. */
    held: () =>
      pending ? { handle: pending.handle, account: pending.account, person: pending.person } : null,
    /** Forgets the sign-in held, as a Home box restarting does. */
    restart() {
      pending = null;
    },
  };
}

export type FakeOnlineSignIn = ReturnType<typeof createFakeOnlineSignIn>;

/**
 * Account rows a stand-in Home box keeps, as a sign-in reads and changes them. Signing in records the time, what was
 * granted of what was asked and what beyond it (`unused`), clears the last failure and makes the status the account
 * would have now.
 */
export function fakeOnlineSignInAccountsOf(store: {
  rows(): OnlineAccountRow[];
  revision(): string | null;
  on(): boolean;
  /** Takes a new revision and answers it. */
  bump(): string;
}): FakeOnlineSignInAccounts {
  return {
    revision: store.revision,
    on: store.on,
    account(id) {
      const row = store.rows().find((r) => r.account === id);
      return row
        ? {
            account: row.account,
            provider: row.provider,
            requested: row.requested,
            revoked: row.revoked !== null,
            consentUntil: Date.parse(row.consentUntil),
          }
        : null;
    },
    signedIn(id, granted, at) {
      const rows = store.rows();
      const index = rows.findIndex((r) => r.account === id);
      const row = rows[index];
      if (!row || row.revoked) return null;
      const asked = new Set<OnlineScope>(row.requested);
      const has = new Set<OnlineScope>(granted);
      const next: OnlineAccountRow = {
        ...row,
        signedIn: at,
        granted: row.requested.filter((s) => has.has(s)),
        unused: ONLINE_SCOPES.filter((s) => has.has(s) && !asked.has(s)),
        failure: null,
        status: !row.on ? 'off' : row.requested.every((s) => has.has(s)) ? 'active' : 'scope_missing',
      };
      rows[index] = next;
      return { revision: store.bump(), account: next };
    },
  };
}
