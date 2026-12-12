/**
 * OpenAI's ChatGPT sign-in and usage endpoints as Whombat's own ChatGPT steps call them, in-process (tests): the device
 * code, its approval after a poll or two, the token exchange and refresh, and the usage read. Its clock moves only when a
 * step waits, so a 15-minute code runs out at once.
 */
import type { ChatgptOwnOptions } from '../login/chatgpt-own';

export const FAKE_OPENAI_NOW = Date.parse('2026-12-12T10:00:00Z');
const ACCOUNT_CLAIM = 'https://api.openai.com/auth';

/** A JWT with these claims (unsigned: nothing here checks the signature). */
export function fakeJwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.sig`;
}

export interface FakeOpenAIOptions {
  /** The device-code request's status instead of 200. */
  usercode?: number;
  /** Polls answered “not yet” before the code is approved (default 1; Infinity: never). */
  pendingPolls?: number;
  /** Every request fails as the network would. */
  offline?: boolean;
  /** Usage reads refused with 401 before one is answered. */
  usageRefusals?: number;
}

export interface FakeOpenAICall {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export function fakeOpenAI(o: FakeOpenAIOptions = {}) {
  let clock = FAKE_OPENAI_NOW;
  let polls = 0;
  let refreshes = 0;
  let usageRefusals = o.usageRefusals ?? 0;
  const calls: FakeOpenAICall[] = [];
  /** The access token OpenAI hands out the `n`th time (0: the sign-in), good for ten days. */
  const accessToken = (n: number) =>
    fakeJwt({
      exp: Math.floor(clock / 1000) + 10 * 86_400,
      n,
      [ACCOUNT_CLAIM]: { chatgpt_account_id: 'acct-1' },
    });
  const json = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({
      method,
      path: url.pathname,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body,
    });
    if (o.offline) throw new TypeError('fetch failed');
    switch (`${method} ${url.pathname}`) {
      case 'POST /api/accounts/deviceauth/usercode':
        return o.usercode
          ? json(o.usercode, {})
          : json(200, { user_code: 'WB-1234', device_auth_id: 'dev-1', interval: '3' });
      case 'POST /api/accounts/deviceauth/token':
        polls += 1;
        return polls > (o.pendingPolls ?? 1)
          ? json(200, { authorization_code: 'ac-1', code_verifier: 'cv-1' })
          : json(403, { error: 'authorization_pending' });
      case 'POST /oauth/token': {
        if (new URLSearchParams(body).get('grant_type') === 'authorization_code')
          return json(200, { access_token: accessToken(0), refresh_token: 'rt-1' });
        refreshes += 1;
        return json(200, { access_token: accessToken(refreshes), refresh_token: `rt-${refreshes + 1}` });
      }
      case 'GET /backend-api/wham/usage':
        if (usageRefusals > 0) {
          usageRefusals -= 1;
          return json(401, { detail: 'expired' });
        }
        return json(200, {
          plan_type: 'plus',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: clock / 1000 + 3600 },
            secondary_window: {
              used_percent: 40,
              limit_window_seconds: 604_800,
              reset_at: clock / 1000 + 86_400,
            },
          },
        });
    }
    return json(404, {});
  };
  const own: ChatgptOwnOptions = {
    fetch,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return {
    own,
    calls,
    accessToken,
    /** Calls to one endpoint. */
    to: (path: string) => calls.filter((c) => c.path === path),
    now: () => clock,
  };
}
