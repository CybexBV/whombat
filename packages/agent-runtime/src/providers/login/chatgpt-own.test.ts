/**
 * Whombat's own ChatGPT steps, for a Whombat without Hermes: the same answers as the plugin's, the login in the same file
 * Hermes and Digger read, nothing in a profile opened through a link, the person's refresh token never lent.
 */
import { lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatGptAuthStore } from '@whombat/digger/chatgpt-auth';
import { describe, expect, it } from 'vitest';
import { FAKE_OPENAI_NOW, fakeJwt, fakeOpenAI } from '../testing/fake-openai';
import {
  type ChatgptSteps,
  chatgptAccessTokenLogin,
  chatgptDeviceLogin,
  chatgptInstall,
  chatgptLend,
  chatgptModels,
  chatgptRemove,
  chatgptUsageProbe,
} from './chatgpt';
import { type ChatgptOwnOptions, runOwnChatgptStep } from './chatgpt-own';

const dir = () => mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wb-chatgpt-own-'));
/** The parts of `auth.json` these tests read. */
interface StoreFile {
  providers?: Record<string, { tokens?: Record<string, string> }>;
  credential_pool?: Record<string, Record<string, unknown>[]>;
  [key: string]: unknown;
}
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as StoreFile;
const own = (options: ChatgptOwnOptions): ChatgptSteps => ({ own: options });

/** A profile signed in the way Hermes's device login leaves it. */
function signedInProfile(accessToken: string): string {
  const profile = dir();
  writeFileSync(
    join(profile, 'auth.json'),
    JSON.stringify({
      version: 1,
      providers: {
        'openai-codex': {
          tokens: { access_token: accessToken, refresh_token: 'rt-old' },
          last_refresh: '2026-12-12T09:00:00Z',
          auth_mode: 'chatgpt',
        },
      },
      active_provider: 'openai-codex',
    }),
    { mode: 0o600 },
  );
  return profile;
}

const expiringIn = (seconds: number) => fakeJwt({ exp: Math.floor(FAKE_OPENAI_NOW / 1000) + seconds });

describe('Whombat’s own ChatGPT steps', () => {
  it('signs in with OpenAI’s code and keeps the login the way Hermes does', async () => {
    const openai = fakeOpenAI();
    const home = dir();
    const login = chatgptDeviceLogin({ steps: own(openai.own), home });
    expect(await login.code).toMatchObject({
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'WB-1234',
    });
    expect(await login.done).toEqual({ ok: true });
    // Polled until approved, then one exchange of the approved code with its verifier.
    expect(openai.to('/api/accounts/deviceauth/token')).toHaveLength(2);
    expect(Object.fromEntries(new URLSearchParams(openai.to('/oauth/token')[0]?.body))).toMatchObject({
      grant_type: 'authorization_code',
      code: 'ac-1',
      code_verifier: 'cv-1',
      redirect_uri: 'https://auth.openai.com/deviceauth/callback',
    });
    const store = readJson(join(home, 'auth.json'));
    expect(store).toMatchObject({
      version: 1,
      active_provider: 'openai-codex',
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          tokens: { access_token: openai.accessToken(0), refresh_token: 'rt-1' },
        },
      },
    });
    expect(statSync(join(home, 'auth.json')).mode & 0o777).toBe(0o600);
    // Digger's turns read it as they read Hermes's.
    expect((await new ChatGptAuthStore({ profileDir: home, now: openai.now }).resolve()).accessToken).toBe(
      openai.accessToken(0),
    );
  });

  it.each([
    ['refuses sign-in with a code', { usercode: 404 }, 'disabled'],
    ['is busy', { usercode: 429 }, 'busy'],
    ['can’t be reached', { offline: true }, 'network'],
    ['never sees the code entered', { pendingPolls: Number.POSITIVE_INFINITY }, 'expired'],
  ])('ends the sign-in with a reason when OpenAI %s', async (_what, options, reason) => {
    const openai = fakeOpenAI(options);
    const r = await runOwnChatgptStep(openai.own, 'login', { home: dir(), timeoutMs: 60_000 });
    expect(r.code).toBe(1);
    expect(r.answers.at(-1)).toMatchObject({ event: 'done', ok: false, reason });
  });

  it('keeps a pasted access token as one entry of its own', async () => {
    const home = dir();
    const token = expiringIn(3600);
    expect(await chatgptAccessTokenLogin(own({}), home, token)).toEqual({ ok: true });
    const store = readJson(join(home, 'auth.json'));
    expect(store.providers).toBeUndefined();
    expect(store.credential_pool?.['openai-codex']).toEqual([
      expect.objectContaining({
        auth_type: 'api_key',
        source: 'manual',
        access_token: token,
        base_url: 'https://chatgpt.com/backend-api/codex',
      }),
    ]);
    expect(await chatgptAccessTokenLogin(own({}), dir(), 'not a token')).toMatchObject({ ok: false });
  });

  it('moves the staged login in under the lock, replacing a link without following it', async () => {
    const staging = dir();
    writeFileSync(join(staging, 'auth.json'), '{"version":1}', { mode: 0o600 });
    const profile = dir();
    const elsewhere = join(dir(), 'kept.json');
    writeFileSync(elsewhere, 'untouched');
    symlinkSync(elsewhere, join(profile, 'auth.json'));
    await chatgptInstall(own({}), staging, profile);
    expect(lstatSync(join(profile, 'auth.json')).isFile()).toBe(true);
    expect(readJson(join(profile, 'auth.json'))).toEqual({ version: 1 });
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
    expect(lstatSync(join(profile, 'auth.lock')).isFile()).toBe(true);
    await expect(chatgptInstall(own({}), staging, profile)).rejects.toThrow(/install/);
  });

  it('removes the login, and says when there was none', async () => {
    const profile = signedInProfile(expiringIn(3600));
    const scratch = dir();
    expect(await chatgptRemove(own({}), profile, scratch)).toEqual({ removed: true });
    expect(await chatgptRemove(own({}), profile, scratch)).toEqual({ removed: false });
  });

  it('lends the access token alone, refreshed first when it would run out during the turn', async () => {
    const openai = fakeOpenAI();
    const profile = signedInProfile(expiringIn(3600));
    const to = dir();
    const lent = await chatgptLend(own(openai.own), {
      profile,
      to,
      minSeconds: 8 * 3600,
      scratchParent: dir(),
    });
    const fresh = openai.accessToken(1);
    expect(lent).toEqual({ ok: true, expiresAt: expect.stringMatching(/^2026-12-22T/) });
    // The person's own store has the rotated pair; the outsiders' has the access token and nothing else.
    expect(readJson(join(profile, 'auth.json')).providers?.['openai-codex']?.tokens).toMatchObject({
      access_token: fresh,
      refresh_token: 'rt-2',
    });
    const lentStore = readFileSync(join(to, 'auth.json'), 'utf8');
    expect(JSON.parse(lentStore).credential_pool['openai-codex']).toEqual([
      expect.objectContaining({ access_token: fresh, auth_type: 'api_key' }),
    ]);
    expect(lentStore).not.toContain('rt-');
    expect(JSON.parse(lentStore).providers).toBeUndefined();
  });

  it('lends nothing that isn’t a plain sign-in of the person’s own', async () => {
    const lend = (profile: string, to = dir()) =>
      chatgptLend(own(fakeOpenAI().own), { profile, to, minSeconds: 600, scratchParent: dir() });
    expect(await lend(dir())).toMatchObject({ ok: false, refusal: 'sign_in' });
    // A link in the profile is never followed, even to a real sign-in.
    const real = signedInProfile(expiringIn(86_400));
    const linked = dir();
    symlinkSync(join(real, 'auth.json'), join(linked, 'auth.json'));
    const to = dir();
    expect(await lend(linked, to)).toMatchObject({ ok: false, refusal: 'sign_in' });
    expect(() => statSync(join(to, 'auth.json'))).toThrow();
    // Never into the person's own profile.
    expect(await lend(real, real)).toMatchObject({ ok: false, refusal: 'retry' });
  });

  it('reads the plan’s usage with the account’s headers, refreshing once when OpenAI says no', async () => {
    const openai = fakeOpenAI({ usageRefusals: 1 });
    const profile = signedInProfile(fakeJwt({ exp: Math.floor(FAKE_OPENAI_NOW / 1000) + 86_400 }));
    const usage = await chatgptUsageProbe({
      steps: own(openai.own),
      profile,
      cwd: profile,
      now: () => new Date(FAKE_OPENAI_NOW),
    });
    expect(usage).toMatchObject({ provider: 'codex', plan: 'plus', error: null });
    expect(usage.windows.map((w) => [w.kind, w.usedPct])).toEqual([
      ['five_hour', 12],
      ['seven_day', 40],
    ]);
    const reads = openai.to('/backend-api/wham/usage');
    expect(reads).toHaveLength(2);
    expect(reads[1]?.headers).toMatchObject({
      authorization: `Bearer ${openai.accessToken(1)}`,
      'chatgpt-account-id': 'acct-1',
    });
    expect(
      await chatgptUsageProbe({ steps: own(openai.own), profile: dir(), cwd: dir(), now: () => new Date() }),
    ).toMatchObject({ windows: [], error: expect.stringMatching(/no ChatGPT sign-in/) });
  });

  it('lists ChatGPT’s models without Hermes', async () => {
    const models = await chatgptModels(own({}), dir());
    expect(models?.filter((m) => m.isDefault).map((m) => m.id)).toEqual(['gpt-6-sol']);
    expect(models?.map((m) => m.id)).toContain('gpt-5.6-terra');
  });

  it('does a step itself when Hermes’s Python can’t run the plugin', async () => {
    const fallback = { own: {} };
    const noPython: ChatgptSteps = {
      command: [join(dir(), 'python'), '-m', 'whombat_hermes.codex_auth'],
      fallback,
    };
    expect(await chatgptModels(noPython, dir())).not.toBeNull();
    const noPlugin: ChatgptSteps = {
      command: [
        process.execPath,
        '-e',
        'console.error("ModuleNotFoundError: No module named \'whombat_hermes\'"); process.exit(1)',
      ],
      fallback,
    };
    expect(await chatgptAccessTokenLogin(noPlugin, dir(), expiringIn(3600))).toEqual({ ok: true });
  });
});
