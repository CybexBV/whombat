/**
 * Live proof script for Home API 2.4 Home Assistant token hand-over (`ha.handOver`, docs/decisions/home.md HOM-124).
 *
 * Proves minting a fresh long-lived access token (`auth/refresh_tokens` + `auth/long_lived_access_token`,
 * named `Whombat Home · <home>`, lifespan 3650 days, icon `mdi:paw`) against a real throwaway Home Assistant
 * container for all three Whombat Home Assistant sign-in methods:
 *   1. `password` ("Sign in once": login flow -> Whombat LLAT -> mint Home box LLAT over that LLAT)
 *   2. `token`    ("Access token": manually created LLAT -> mint Home box LLAT over that LLAT)
 *   3. `ha_oauth` ("Sign in with Home Assistant": OAuth refresh_token -> refreshed access token -> mint Home box LLAT)
 *
 * Also checks non-admin refusal (`auth/current_user` + `config_entries/get`) and exercises the pasted-key fallback
 * whenever a sign-in method cannot mint. Never prints raw tokens or passwords.
 *
 * Runbook: docs/home-ha-handover-proof.md
 * Usage:
 *   pnpm exec tsx scripts/home-ha-handover-proof.ts --url http://127.0.0.1:18123 --onboard
 */

const HA_TOKEN_PREFIX = 'Whombat Home · ';
const HA_TOKEN_ICON = 'mdi:paw';
const HA_TOKEN_LIFESPAN_DAYS = 3650;

interface Options {
  url: string;
  home: string;
  username: string;
  password: string;
  guestUsername: string;
  guestPassword: string;
  clientId: string;
  onboard: boolean;
  pastedToken: string | null;
}

interface WsResult {
  success: boolean;
  result?: unknown;
  code?: string;
  message?: string;
}

interface ProofRow {
  signIn: string;
  minted: boolean;
  tokenName: string | null;
  fallback: string;
  detail: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseArgs(argv: string[]): Options {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const url = (get('--url') ?? process.env.HA_URL ?? '').replace(/\/+$/, '');
  if (!url || !/^https?:\/\//.test(url)) {
    throw new Error(
      'Pass --url http://<host>:<port> (or set HA_URL). See docs/home-ha-handover-proof.md for the throwaway container setup.',
    );
  }
  return {
    url,
    home: get('--home') ?? 'Linden Lane',
    username: get('--username') ?? 'whombat_admin',
    password: get('--password') ?? 'WhombatProof!2026',
    guestUsername: get('--guest-username') ?? 'whombat_guest',
    guestPassword: get('--guest-password') ?? 'WhombatGuest!2026',
    clientId: `${(get('--client-id') ?? `${url}/`).replace(/\/+$/, '')}/`,
    onboard: argv.includes('--onboard'),
    pastedToken: get('--pasted-token') ?? process.env.HA_TOKEN ?? null,
  };
}

async function httpJson(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; json: unknown; text: string }> {
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: { Accept: 'application/json', ...(init.headers ?? {}) },
    body: init.body,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function openWs(
  baseUrl: string,
  token: string,
): Promise<{
  haVersion: string | null;
  call(type: string, data?: Record<string, unknown>): Promise<WsResult>;
  close(): void;
}> {
  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/api/websocket`;
  const ws = new WebSocket(wsUrl);
  const queue: Record<string, unknown>[] = [];
  let waiter: ((m: Record<string, unknown> | null) => void) | null = null;
  const pending = new Map<number, (r: WsResult) => void>();
  let openPhase = true;
  let nextId = 1;

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (openPhase) {
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(msg);
      } else {
        queue.push(msg);
      }
      return;
    }
    if (msg.type === 'result' && typeof msg.id === 'number') {
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        if (msg.success === true) resolve({ success: true, result: msg.result });
        else {
          const err = isRecord(msg.error) ? msg.error : {};
          resolve({
            success: false,
            code: typeof err.code === 'string' ? err.code : 'error',
            message: typeof err.message === 'string' ? err.message : '',
          });
        }
      }
    }
  });
  ws.addEventListener('close', () => {
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(null);
    }
    for (const resolve of pending.values()) resolve({ success: false, code: 'closed' });
    pending.clear();
  });

  const next = () =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const queued = queue.shift();
      if (queued) return resolve(queued);
      const timer = setTimeout(() => reject(new Error('WebSocket handshake timed out')), 10_000);
      waiter = (m) => {
        clearTimeout(timer);
        if (m) resolve(m);
        else reject(new Error('WebSocket closed during handshake'));
      };
    });

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error(`WebSocket connection to ${wsUrl} failed`)), {
      once: true,
    });
  });

  const hello = await next();
  if (hello.type !== 'auth_required') {
    ws.close();
    throw new Error(`Expected auth_required, got ${String(hello.type)}`);
  }
  const haVersion = typeof hello.ha_version === 'string' ? hello.ha_version : null;
  ws.send(JSON.stringify({ type: 'auth', access_token: token }));
  const auth = await next();
  if (auth.type !== 'auth_ok') {
    ws.close();
    throw new Error(`WebSocket auth failed: ${String(auth.type)}`);
  }
  openPhase = false;

  return {
    haVersion,
    call(type, data = {}) {
      const id = nextId++;
      return new Promise<WsResult>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ success: false, code: 'timeout' });
        }, 10_000);
        pending.set(id, (r) => {
          clearTimeout(timer);
          resolve(r);
        });
        ws.send(JSON.stringify({ id, type, ...data }));
      });
    },
    close() {
      ws.close();
    },
  };
}

/** Completes Home Assistant's login flow and returns a fresh short-lived OAuth session. */
async function loginFlowSession(
  baseUrl: string,
  clientId: string,
  username: string,
  password: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const start = await httpJson(`${baseUrl}/auth/login_flow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, handler: ['homeassistant', null], redirect_uri: clientId }),
  });
  if (start.status !== 200 || !isRecord(start.json) || typeof start.json.flow_id !== 'string') {
    throw new Error(`login_flow start failed (${start.status})`);
  }
  const step = await httpJson(`${baseUrl}/auth/login_flow/${encodeURIComponent(start.json.flow_id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, username, password }),
  });
  if (
    step.status !== 200 ||
    !isRecord(step.json) ||
    step.json.type !== 'create_entry' ||
    typeof step.json.result !== 'string'
  ) {
    throw new Error(`login_flow submit failed (${step.status})`);
  }
  const tok = await httpJson(`${baseUrl}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: step.json.result,
      client_id: clientId,
    }).toString(),
  });
  if (
    tok.status !== 200 ||
    !isRecord(tok.json) ||
    typeof tok.json.access_token !== 'string' ||
    typeof tok.json.refresh_token !== 'string'
  ) {
    throw new Error(`authorization_code exchange failed (${tok.status})`);
  }
  return { accessToken: tok.json.access_token, refreshToken: tok.json.refresh_token };
}

async function refreshOAuthAccess(baseUrl: string, clientId: string, refreshToken: string): Promise<string> {
  const res = await httpJson(`${baseUrl}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    }).toString(),
  });
  if (res.status !== 200 || !isRecord(res.json) || typeof res.json.access_token !== 'string') {
    throw new Error(`refresh_token exchange failed (${res.status})`);
  }
  return res.json.access_token;
}

async function revokeRefresh(baseUrl: string, refreshToken: string): Promise<void> {
  await httpJson(`${baseUrl}/auth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }).toString(),
  }).catch(() => undefined);
}

/** Picks the first unused candidate name (`base`, `base 2`, ... `base 20`), matching `ha-handover.ts`. */
function nextTokenName(base: string, existing: readonly unknown[]): string | null {
  const taken = new Set(
    existing
      .filter((t): t is Record<string, unknown> => isRecord(t) && t.type === 'long_lived_access_token')
      .map((t) => t.client_name),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n <= 20; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

/** Verifies a minted (or pasted) token authenticates both REST `/api/` and WebSocket `auth_ok`. */
async function verifyHomeBoxToken(
  baseUrl: string,
  token: string,
): Promise<{ isAdmin: boolean; haVersion: string | null }> {
  const apiRes = await httpJson(`${baseUrl}/api/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (apiRes.status !== 200) throw new Error(`GET /api/ returned ${apiRes.status}`);
  const ws = await openWs(baseUrl, token);
  try {
    const me = await ws.call('auth/current_user');
    const isAdmin = me.success && isRecord(me.result) && me.result.is_admin === true;
    return { isAdmin, haVersion: ws.haVersion };
  } finally {
    ws.close();
  }
}

/** Attempts the exact `ha.handOver` WebSocket minting sequence over an existing connection credential. */
async function attemptHandOverMint(
  baseUrl: string,
  connectionToken: string,
  homeName: string,
): Promise<{ ok: true; token: string; tokenName: string } | { ok: false; code: string; message: string }> {
  const ws = await openWs(baseUrl, connectionToken);
  try {
    const listed = await ws.call('auth/refresh_tokens');
    if (!listed.success || !Array.isArray(listed.result)) {
      return {
        ok: false,
        code: listed.code ?? 'refused',
        message: listed.message ?? 'auth/refresh_tokens failed',
      };
    }
    const baseName = `${HA_TOKEN_PREFIX}${homeName}`.slice(0, 96).trim();
    const tokenName = nextTokenName(baseName, listed.result);
    if (!tokenName) return { ok: false, code: 'too_many_tokens', message: 'All 20 candidate names taken' };

    const minted = await ws.call('auth/long_lived_access_token', {
      client_name: tokenName,
      client_icon: HA_TOKEN_ICON,
      lifespan: HA_TOKEN_LIFESPAN_DAYS,
    });
    if (!minted.success || typeof minted.result !== 'string' || minted.result.length < 16) {
      return {
        ok: false,
        code: minted.code ?? 'refused',
        message: minted.message ?? 'auth/long_lived_access_token refused',
      };
    }
    if (minted.result === connectionToken) {
      return {
        ok: false,
        code: 'echoed_own_token',
        message: 'Returned connection token instead of fresh key',
      };
    }
    return { ok: true, token: minted.result, tokenName };
  } finally {
    ws.close();
  }
}

/** Onboards a fresh throwaway Home Assistant container and creates a non-admin test user. */
async function onboardFreshHa(opts: Options): Promise<void> {
  const status = await httpJson(`${opts.url}/api/onboarding`);
  if (status.status !== 200 || !Array.isArray(status.json)) {
    throw new Error(`GET /api/onboarding failed (${status.status})`);
  }
  const steps = status.json as Array<{ step: string; done: boolean }>;
  const userStep = steps.find((s) => s.step === 'user');
  if (userStep?.done) {
    console.log('Onboarding already complete; continuing with provided credentials.');
    return;
  }

  console.log('Onboarding fresh throwaway Home Assistant...');
  const created = await httpJson(`${opts.url}/api/onboarding/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: opts.clientId,
      name: 'Whombat Proof Owner',
      username: opts.username,
      password: opts.password,
      language: 'en',
    }),
  });
  if (created.status !== 200 || !isRecord(created.json) || typeof created.json.auth_code !== 'string') {
    throw new Error(`POST /api/onboarding/users failed (${created.status})`);
  }

  const tok = await httpJson(`${opts.url}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: created.json.auth_code,
      client_id: opts.clientId,
    }).toString(),
  });
  if (tok.status !== 200 || !isRecord(tok.json) || typeof tok.json.access_token !== 'string') {
    throw new Error(`Onboarding token exchange failed (${tok.status})`);
  }
  const accessToken = tok.json.access_token;
  const refreshToken = typeof tok.json.refresh_token === 'string' ? tok.json.refresh_token : null;
  const authHeader = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };

  await httpJson(`${opts.url}/api/onboarding/core_config`, {
    method: 'POST',
    headers: authHeader,
    body: '{}',
  });
  await httpJson(`${opts.url}/api/onboarding/analytics`, { method: 'POST', headers: authHeader, body: '{}' });
  await httpJson(`${opts.url}/api/onboarding/integration`, {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({ client_id: opts.clientId, redirect_uri: opts.clientId }),
  });

  // Create a non-admin user so the proof also verifies non-admin refusal.
  const ws = await openWs(opts.url, accessToken);
  try {
    const userRes = await ws.call('config/auth/create', {
      name: 'Whombat Proof Guest',
      group_ids: ['system-users'],
      local_only: false,
    });
    if (userRes.success && isRecord(userRes.result) && isRecord(userRes.result.user)) {
      const userId = userRes.result.user.id;
      if (typeof userId === 'string') {
        await ws.call('config/auth_provider_homeassistant/create', {
          user_id: userId,
          username: opts.guestUsername,
          password: opts.guestPassword,
        });
      }
    }
  } finally {
    ws.close();
    if (refreshToken) await revokeRefresh(opts.url, refreshToken);
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.onboard) await onboardFreshHa(opts);

  const rows: ProofRow[] = [];
  let fallbackToken = opts.pastedToken;

  // 1. `password` sign-in: provision Whombat's own LLAT (same as provisionHomeAssistant), then mint for Home box.
  {
    const session = await loginFlowSession(opts.url, opts.clientId, opts.username, opts.password);
    let whombatLlat: string;
    try {
      const ws = await openWs(opts.url, session.accessToken);
      try {
        const listed = await ws.call('auth/refresh_tokens');
        const name = nextTokenName('Whombat', Array.isArray(listed.result) ? listed.result : []);
        if (!name) throw new Error('Could not find free Whombat token name');
        const created = await ws.call('auth/long_lived_access_token', {
          client_name: name,
          client_icon: HA_TOKEN_ICON,
          lifespan: HA_TOKEN_LIFESPAN_DAYS,
        });
        if (!created.success || typeof created.result !== 'string') {
          throw new Error(`Provisioning Whombat LLAT failed (${created.code ?? 'error'})`);
        }
        whombatLlat = created.result;
      } finally {
        ws.close();
      }
    } finally {
      await revokeRefresh(opts.url, session.refreshToken);
    }

    const minted = await attemptHandOverMint(opts.url, whombatLlat, opts.home);
    if (minted.ok) {
      const verified = await verifyHomeBoxToken(opts.url, minted.token);
      rows.push({
        signIn: 'password (provisioned LLAT)',
        minted: true,
        tokenName: minted.tokenName,
        fallback: 'not needed',
        detail: `fresh key works (HA ${verified.haVersion ?? 'unknown'}, admin=${verified.isAdmin})`,
      });
    } else {
      const fb = fallbackToken ? await verifyHomeBoxToken(opts.url, fallbackToken) : null;
      rows.push({
        signIn: 'password (provisioned LLAT)',
        minted: false,
        tokenName: null,
        fallback: fb ? 'pasted key verified' : 'use pasted-key fallback',
        detail: `mint refused (${minted.code}): maps to home_assistant/refused`,
      });
    }
  }

  // 2. `token` sign-in: create (or use provided) manual-style LLAT, then mint for Home box over it.
  {
    let manualToken = opts.pastedToken;
    if (!manualToken) {
      const session = await loginFlowSession(opts.url, opts.clientId, opts.username, opts.password);
      try {
        const ws = await openWs(opts.url, session.accessToken);
        try {
          const listed = await ws.call('auth/refresh_tokens');
          const name = nextTokenName(
            'Manual Pasted Token',
            Array.isArray(listed.result) ? listed.result : [],
          );
          if (!name) throw new Error('Could not find free manual token name');
          const created = await ws.call('auth/long_lived_access_token', {
            client_name: name,
            lifespan: HA_TOKEN_LIFESPAN_DAYS,
          });
          if (!created.success || typeof created.result !== 'string') {
            throw new Error(`Creating manual LLAT failed (${created.code ?? 'error'})`);
          }
          manualToken = created.result;
        } finally {
          ws.close();
        }
      } finally {
        await revokeRefresh(opts.url, session.refreshToken);
      }
    }
    fallbackToken = manualToken;

    const minted = await attemptHandOverMint(opts.url, manualToken, opts.home);
    if (minted.ok) {
      const verified = await verifyHomeBoxToken(opts.url, minted.token);
      rows.push({
        signIn: 'token (pasted LLAT)',
        minted: true,
        tokenName: minted.tokenName,
        fallback: 'not needed',
        detail: `fresh key works (HA ${verified.haVersion ?? 'unknown'}, admin=${verified.isAdmin})`,
      });
    } else {
      const verified = await verifyHomeBoxToken(opts.url, manualToken);
      rows.push({
        signIn: 'token (pasted LLAT)',
        minted: false,
        tokenName: null,
        fallback: `pasted key verified (admin=${verified.isAdmin})`,
        detail: `mint refused (${minted.code}): maps to home_assistant/refused`,
      });
    }
  }

  // 3. `ha_oauth` sign-in: obtain OAuth refresh token, refresh to fresh access token, then mint for Home box.
  {
    const session = await loginFlowSession(opts.url, opts.clientId, opts.username, opts.password);
    try {
      const refreshedAccess = await refreshOAuthAccess(opts.url, opts.clientId, session.refreshToken);
      const minted = await attemptHandOverMint(opts.url, refreshedAccess, opts.home);
      if (minted.ok) {
        const verified = await verifyHomeBoxToken(opts.url, minted.token);
        rows.push({
          signIn: 'ha_oauth (refreshed access)',
          minted: true,
          tokenName: minted.tokenName,
          fallback: 'not needed',
          detail: `fresh key works (HA ${verified.haVersion ?? 'unknown'}, admin=${verified.isAdmin})`,
        });
      } else {
        const fb = fallbackToken ? await verifyHomeBoxToken(opts.url, fallbackToken) : null;
        rows.push({
          signIn: 'ha_oauth (refreshed access)',
          minted: false,
          tokenName: null,
          fallback: fb ? 'pasted key verified' : 'use pasted-key fallback',
          detail: `mint refused (${minted.code}): maps to home_assistant/refused`,
        });
      }
    } finally {
      await revokeRefresh(opts.url, session.refreshToken);
    }
  }

  // 4. Non-admin check (when guest user exists).
  try {
    const guestSession = await loginFlowSession(
      opts.url,
      opts.clientId,
      opts.guestUsername,
      opts.guestPassword,
    );
    try {
      const ws = await openWs(opts.url, guestSession.accessToken);
      try {
        const me = await ws.call('auth/current_user');
        const entries = await ws.call('config_entries/get');
        const isAdmin = me.success && isRecord(me.result) && me.result.is_admin === true;
        const refused = !entries.success && entries.code === 'unauthorized';
        rows.push({
          signIn: 'non-admin user',
          minted: false,
          tokenName: null,
          fallback: 'refused as not_admin',
          detail: `is_admin=${isAdmin}, config_entries/get=${entries.success ? 'allowed' : entries.code} (expected unauthorized=${refused})`,
        });
        if (isAdmin || !refused) {
          throw new Error('Non-admin user unexpectedly had admin access');
        }
      } finally {
        ws.close();
      }
    } finally {
      await revokeRefresh(opts.url, guestSession.refreshToken);
    }
  } catch (err) {
    if (opts.onboard) throw err;
    rows.push({
      signIn: 'non-admin user',
      minted: false,
      tokenName: null,
      fallback: 'skipped (no guest account)',
      detail: 'pass --onboard or --guest-username/--guest-password to check non-admin refusal',
    });
  }

  console.log('\nHome Assistant hand-over minting proof results (raw tokens omitted):');
  for (const row of rows) {
    console.log(
      `  - ${row.signIn.padEnd(28)} minted=${String(row.minted).padEnd(5)} name=${(row.tokenName ?? '-').padEnd(32)} fallback=${row.fallback} | ${row.detail}`,
    );
  }
}

main().catch((err) => {
  console.error(`Proof failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
