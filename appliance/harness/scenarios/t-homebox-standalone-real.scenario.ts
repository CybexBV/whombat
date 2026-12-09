/**
 * (t) Whombat Home works stand-alone, with the real code on every side (docs/decisions/home.md, Home API 2.3): a person
 * with only a Whombat Home box and a Whombat account, and no Whombat, claims the box on the home network with its six
 * letters, switches its own Link on, adds it to the account with the code the box got from the account service, and
 * opens a sealed app session to it from outside the home at `wss://<label>.<zone>/app`, through the relay's door with a
 * certificate the box ordered itself.
 *
 * Real: the Home box (whombat-home's core, drivers and box-manager from `WHOMBAT_HOME_CHECKOUT`), control and the relay
 * with its door (whombat-cloud at the commits production runs), and the phone (this checkout's packages/client:
 * `joinDirectly` on the home network, `createHomeConnection` + `homeRouteOpener`, `homeBoxEntries`, the account's
 * `createHttpControl` link calls with the terms as the apps send them). Stand-ins: Pebble for Let's Encrypt, a test DNS
 * (pebble-challtestsrv) answering `<label>.dev.whombat.app` with the relay's door, and Mailpit for the sign-in mail.
 *
 * The world is scenarios/homebox-real/compose.yml, started on the build server by scenarios/homebox-real/run.sh (which says how
 * to run it); without it (`WHOMBAT_HOME_CHECKOUT`, `WB_HBREAL_RUN`, `WB_HBREAL_PROJECT`, `WB_APP_DIR` unset) this file
 * is skipped. This process is on the host: it reaches the box's home network as the phone at home, and control as
 * anyone does. “Outside” is the `outside` container, which only reaches the internet's network.
 *
 * Each step prints one `PASS <n> …` or `FAIL <n> …` line and writes them to `$WB_HBREAL_RUN/result.txt`.
 */
import { execFile } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { get as httpsGet } from 'node:https';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlApi, magicTokenOf, waitForMail } from '../src/scenario-kit/cloud.ts';

const RUN = process.env.WB_HBREAL_RUN ?? '';
const PROJECT = process.env.WB_HBREAL_PROJECT ?? '';
const APP = process.env.WB_APP_DIR ?? '';
const HOME_CHECKOUT = process.env.WHOMBAT_HOME_CHECKOUT ?? '';
const ready = Boolean(RUN && PROJECT && APP && HOME_CHECKOUT);

// The world's addresses (compose.yml).
const BOX_ADDRESS = '10.213.71.10';
const CONTROL = 'http://10.213.72.2:4600';
const PEBBLE_MANAGEMENT = 'https://10.213.72.20:15000';
const ZONE = 'dev.whombat.app';
const BOX_NAME = 'Linden Lane';
const APP_PORT = 4792;

type Call = (name: string, input: unknown) => Promise<Record<string, unknown>>;
interface ConnState {
  phase: string;
  route?: string;
  you?: { name: string; role: string };
  why?: string;
}
interface HomeConn {
  state(): ConnState;
  session(): { call: Call } | null;
  close(): void;
}
interface LinkRow {
  device: string;
  name: string | null;
  state: string;
  host: string | null;
  kind?: string;
}
interface LinkAccount {
  plan: { state: string; boxes: number };
  boxes: LinkRow[];
}
interface Account {
  session(): Promise<{ account: { email: string }; orgs: unknown[] } | null>;
  linkLookup(code: string): Promise<{
    code: string;
    name: string | null;
    linked: boolean;
    trial: boolean;
    termsVersion?: string;
    kind?: string;
  }>;
  linkConfirm(code: string, terms?: { version: string }): Promise<LinkRow>;
  linkAccount(): Promise<LinkAccount>;
}
interface OwnLinkView {
  on: boolean;
  state: string;
  host?: string;
  pending?: { code: string; url: string; expiresAt: string };
}

// The app's own modules, from the checkout the world runs (`WB_APP_DIR`).
// biome-ignore lint/suspicious/noExplicitAny: the app's modules are loaded by path at run time
type Mod = Record<string, any>;
const app = (path: string): Promise<Mod> => import(join(APP, path));

const run = randomBytes(3).toString('hex');
const results: string[] = [];
let broken = '';

async function step(n: number, title: string, fn: () => Promise<string>): Promise<void> {
  if (broken) {
    results.push(`FAIL ${n} ${title}: not run (step ${broken} failed)`);
    throw new Error(`step ${broken} failed`);
  }
  try {
    const detail = await fn();
    results.push(`PASS ${n} ${title}: ${detail}`);
  } catch (err) {
    broken = String(n);
    results.push(`FAIL ${n} ${title}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    throw err;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | null>): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const got = await probe();
    if (got !== null) return got;
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(200);
  }
}

/** A command in one of the world's containers (`docker exec`). */
function inContainer(
  service: string,
  args: string[],
  env: Record<string, string> = {},
  timeoutMs = 120_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return new Promise((resolve) => {
    execFile(
      'docker',
      ['exec', ...envArgs, `${PROJECT}-${service}-1`, ...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

/** What the box's own screen shows (its console's `/api/screen`, on the box's loopback). */
async function screen(): Promise<{
  claimed: boolean;
  peopleCount: number;
  identity: { handle: string; shortFingerprint: string };
  letters: { letters: string | null; wrongTriesInRow: number };
  ownLink?: unknown;
}> {
  const r = await inContainer('box', [
    'node',
    '-e',
    "fetch('http://127.0.0.1:4783/api/screen').then((r) => r.text()).then((t) => process.stdout.write(t))",
  ]);
  if (r.code !== 0) throw new Error(`the box's screen didn't answer: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

function boxLog(): string {
  const file = join(RUN, 'logs', 'box-manager.log');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function findFile(dir: string, name: string): string | null {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    } else if (entry.name === name) return path;
  }
  return null;
}

function httpsText(url: string, ca: string): Promise<string> {
  return new Promise((resolve, reject) => {
    httpsGet(url, { ca }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        (res.statusCode ?? 0) < 300
          ? resolve(Buffer.concat(chunks).toString('utf8'))
          : reject(new Error(`${url}: HTTP ${res.statusCode}`)),
      );
    }).on('error', reject);
  });
}

/** Bundles outside.ts with the app's real client for the `outside` container (esbuild, which comes with tsx). */
async function bundleOutside(out: string): Promise<void> {
  const esbuild = createRequire(createRequire(join(APP, 'package.json')).resolve('tsx'))('esbuild') as {
    build(o: Record<string, unknown>): Promise<unknown>;
  };
  await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'homebox-real', 'outside.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile: out,
    logLevel: 'error',
    alias: {
      '@app-client/home-box-connection': join(APP, 'packages/client/src/homeBoxApp/connection.ts'),
      '@app-client/home-box-routes': join(APP, 'packages/client/src/homeBoxApp/routes.ts'),
      '@app-client/home-box-v2': join(APP, 'packages/client/src/homeBox/v2/index.ts'),
      '@app-secure-channel': join(APP, 'packages/secure-channel/src/index.ts'),
    },
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  });
}

describe.skipIf(!ready)('t Whombat Home stand-alone, real box + real control + real relay', () => {
  let account: Account;
  let email = '';
  let identityHex = '';
  // biome-ignore lint/suspicious/noExplicitAny: the app's Identity
  let identity: any;
  let boxPeer = '';
  let boxFingerprint = '';
  let boxHandle = '';
  let deviceId = '';
  let homeConn: HomeConn | null = null;
  let code = '';
  let host = '';
  let pebbleRoot = '';
  const mods = {} as Record<'secure' | 'join' | 'connection' | 'routes' | 'managed' | 'homeApi', Mod>;

  const homeCall = (name: string, input: unknown): Promise<Record<string, unknown>> => {
    const s = homeConn?.session();
    if (!s) throw new Error('the home-network session is not open');
    return s.call(name, input);
  };

  const outside = async (): Promise<{
    direct: string;
    tls: { ok: boolean; authorized?: boolean; error?: string; subjectAltName?: string; issuer?: string };
    tlsPublicRoots: { ok: boolean; authorized?: boolean; error?: string };
    session: {
      opened: boolean;
      route?: string;
      you?: { name: string; role: string };
      way?: { route: string; host?: string } | null;
      me?: Record<string, unknown>;
      ownLink?: Record<string, unknown>;
      states?: string[];
      state?: ConnState;
    };
  }> => {
    const inputFile = join(RUN, `outside-${Date.now()}.json`);
    writeFileSync(
      inputFile,
      JSON.stringify({
        host,
        box: boxPeer,
        fingerprint: boxFingerprint,
        name: BOX_NAME,
        handle: boxHandle,
        device: deviceId,
        homeAddress: BOX_ADDRESS,
        appPort: APP_PORT,
        identityHex,
        pebbleRoot,
        sessionTimeoutMs: 30_000,
      }),
      { mode: 0o600 },
    );
    const r = await inContainer('outside', ['node', join(RUN, 'outside.mjs'), inputFile], {
      NODE_EXTRA_CA_CERTS: join(RUN, 'pebble-root.pem'),
    });
    const line = r.stdout.trim().split('\n').at(-1) ?? '';
    if (r.code !== 0 || !line.startsWith('{'))
      throw new Error(`outside run failed (${r.code}): ${r.stderr.trim().slice(-400)}`);
    return JSON.parse(line);
  };

  beforeAll(async () => {
    mods.secure = await app('packages/secure-channel/src/index.ts');
    mods.join = await app('packages/client/src/homeBoxApp/join.ts');
    mods.connection = await app('packages/client/src/homeBoxApp/connection.ts');
    mods.routes = await app('packages/client/src/homeBoxApp/routes.ts');
    mods.managed = await app('packages/client/src/managed/index.ts');
    mods.homeApi = await app('packages/home-api/src/index.ts');
    identity = await mods.secure.generateIdentity();
    identityHex = Buffer.from(mods.secure.serializeIdentity(identity)).toString('hex');
    await bundleOutside(join(RUN, 'outside.mjs'));
  }, 120_000);

  afterAll(() => {
    homeConn?.close();
    const text = `${results.join('\n')}\n`;
    if (RUN) writeFileSync(join(RUN, 'result.txt'), text);
    process.stdout.write(`\n${text}`);
  });

  it('1 setup and claim: a fresh account with no boxes; the phone claims the box with its letters on the home network', async () => {
    await step(1, 'setup and claim', async () => {
      // A new account on the real control, signed in as the app does (magic link), with no box at all.
      email = `hb-standalone-${run}@harness.whombat.local`;
      const since = Date.now();
      await controlApi(CONTROL, 'POST', '/v1/auth/magic-link', { body: { email } });
      const mail = await waitForMail(email, since, 30_000, /\/auth\/verify#token=/);
      const signedIn = await controlApi<{ token: string }>(CONTROL, 'POST', '/v1/auth/verify', {
        body: { token: magicTokenOf(mail.text) },
      });
      account = mods.managed.createHttpControl(CONTROL, {
        tokens: { get: () => signedIn.token, set: () => {}, remove: () => {} },
      }) as Account;
      const who = await account.session();
      expect(who?.account.email).toBe(email);
      const before = await account.linkAccount();
      expect(before.boxes).toEqual([]);
      expect(before.plan.boxes).toBe(0);

      // The box shows its letters, unclaimed.
      const first = await screen();
      expect(first.claimed).toBe(false);
      expect(first.letters.letters).toMatch(/^[A-Z0-9]{6}$/);
      boxHandle = first.identity.handle;
      const meta = JSON.parse(readFileSync(join(RUN, 'box', 'identity', 'box.json'), 'utf8')) as {
        peerId: string;
        fingerprint: string;
      };
      boxPeer = meta.peerId;
      boxFingerprint = meta.fingerprint;

      // Wrong letters first: refused, and the box counts the wrong try.
      const alphabet: string = mods.homeApi.PAIR_LETTERS_ALPHABET;
      const real = first.letters.letters as string;
      const wrong = [...real].map((c) => alphabet[(alphabet.indexOf(c) + 1) % alphabet.length]).join('');
      const transport = { homeNetwork: { address: BOX_ADDRESS } };
      const refused = await mods.join.joinDirectly({
        transport,
        letters: wrong,
        name: 'Noor',
        identity,
        joiner: { kind: 'phone', device: 'Noor Phone' },
      });
      expect(refused).toMatchObject({ ok: false, error: { code: 'wrong_letters' } });
      const afterWrong = await screen();
      expect(afterWrong.letters.wrongTriesInRow).toBe(1);
      expect(afterWrong.claimed).toBe(false);

      // The letters the screen shows now (a wrong try may change them) make the phone the owner.
      const letters = afterWrong.letters.letters as string;
      const claimed = await mods.join.joinDirectly({
        transport,
        letters,
        name: 'Noor',
        identity,
        joiner: { kind: 'phone', device: 'Noor Phone' },
      });
      expect(claimed).toMatchObject({ ok: true, box: boxPeer, role: 'owner', you: 'Noor', linked: null });
      const after = await screen();
      expect(after.claimed).toBe(true);
      expect(after.peopleCount).toBe(1);
      return `account ${email} (0 boxes, plan 0); wrong letters refused (wrong_letters, box counted 1 wrong try); claimed ${boxPeer.slice(0, 16)}… at ws://${BOX_ADDRESS}:${APP_PORT}/letters as owner`;
    });
  }, 60_000);

  it('2 own Link on: the box asks control for a homebox code and shows it to the phone', async () => {
    await step(2, 'Link on and the code', async () => {
      homeConn = mods.connection.createHomeConnection({
        box: boxPeer,
        reach: () => [{ route: 'home_network', address: BOX_ADDRESS, handle: boxHandle }],
        openRoute: mods.routes.homeRouteOpener({
          whombat: () => null,
          webSocket: (url: string) => new globalThis.WebSocket(url),
        }),
        identity: async () => identity,
        appKind: 'phone',
        appVersion: '3.300.0',
        retryDelaysMs: [200],
      }) as HomeConn;
      await waitFor('the home-network session', 20_000, async () =>
        homeConn?.state().phase === 'open' ? true : null,
      );
      expect(homeConn.state()).toMatchObject({ route: 'home_network', you: { name: 'Noor', role: 'owner' } });
      expect(await homeCall('ownLink', {})).toMatchObject({ on: false, state: 'off' });

      const on = (await homeCall('ownLink.set', { on: true })) as unknown as OwnLinkView;
      expect(on.on).toBe(true);
      expect(on.host).toBeUndefined();
      const pending =
        on.pending ??
        (await waitFor('ownLink.pending', 20_000, async () => {
          const v = (await homeCall('ownLink', {})) as unknown as OwnLinkView;
          return v.pending ?? null;
        }));
      code = pending.code;
      expect(code.length).toBeGreaterThan(0);

      const linkDevice = JSON.parse(
        readFileSync(join(RUN, 'box', 'identity', 'link-device.json'), 'utf8'),
      ) as { deviceId: string };
      deviceId = linkDevice.deviceId;
      const lookup = await account.linkLookup(code);
      expect(lookup).toMatchObject({ code, name: BOX_NAME, linked: false, kind: 'homebox' });
      return `ownLink.set {on:true} → pending.code ${code} (${pending.url}); control's link.lookup: kind homebox, name “${lookup.name}”, linked false, terms ${lookup.termsVersion ?? 'none'}`;
    });
  }, 60_000);

  it('3 confirm: the account adds the box with the terms; control lists it as a homebox and the plan counts one', async () => {
    await step(3, 'confirm', async () => {
      const terms: string = mods.managed.SUBSCRIPTION_TERMS_VERSION;
      const lookup = await account.linkLookup(code);
      // As the phone's “Add to my account”: the terms go along when the account asks for them.
      const askTerms = !lookup.linked && lookup.termsVersion !== undefined;
      if (askTerms) expect(lookup.termsVersion).toBe(terms);
      const confirmed = await account.linkConfirm(code, askTerms ? { version: terms } : undefined);
      expect(confirmed).toMatchObject({ device: deviceId, kind: 'homebox', name: BOX_NAME });
      const listed = await account.linkAccount();
      expect(listed.boxes.map((b) => [b.device, b.kind])).toEqual([[deviceId, 'homebox']]);
      expect(listed.plan.boxes).toBe(1);
      return `link.confirm (terms ${askTerms ? terms : 'not asked'}) → ${deviceId} kind homebox state ${confirmed.state}; link boxes: 1 (homebox), plan ${listed.plan.state} with ${listed.plan.boxes} box`;
    });
  }, 60_000);

  it('4 connected and certificate: the own Link connects, the box gets a Pebble certificate, and only then names its host', async () => {
    await step(4, 'connected and certificate', async () => {
      const samples: Array<{
        at: number;
        boxHost: string | null;
        controlHost: string | null;
        state: string;
      }> = [];
      let controlHost: string | null = null;
      let lastControl = 0;
      const view = await waitFor('the own Link connected with its host', 240_000, async () => {
        const v = (await homeCall('ownLink', {})) as unknown as OwnLinkView;
        if (Date.now() - lastControl > 1_000) {
          lastControl = Date.now();
          controlHost = (await account.linkAccount()).boxes.find((b) => b.device === deviceId)?.host ?? null;
        }
        samples.push({ at: Date.now(), boxHost: v.host ?? null, controlHost, state: v.state });
        return v.state === 'connected' && v.host ? v : null;
      });
      host = view.host as string;
      expect(host).toMatch(new RegExp(`^[a-z0-9-]+\\.${ZONE.replace(/\./g, '\\.')}$`));
      const row = (await account.linkAccount()).boxes.find((b) => b.device === deviceId);
      expect(row?.host).toBe(host);

      // The certificate the box ordered and keeps (its own files), issued by Pebble for the address.
      const certFile = findFile(join(RUN, 'box'), `${host}.crt`);
      if (!certFile) throw new Error(`no ${host}.crt in the box's files`);
      const leaf = new X509Certificate(readFileSync(certFile));
      expect(leaf.subjectAltName).toContain(`DNS:${host}`);
      expect(leaf.issuer).toMatch(/Pebble/i);
      expect(boxLog()).toContain(`own address: certificate issued for ${host}`);
      // No sample saw the host before the certificate was on the box.
      const firstWithHost = samples.find((s) => s.boxHost)?.at ?? 0;
      const certAt = statSync(certFile).mtimeMs;
      expect(firstWithHost).toBeGreaterThanOrEqual(Math.floor(certAt));
      const withheld = samples.filter((s) => s.controlHost && !s.boxHost).length;

      pebbleRoot = await httpsText(
        `${PEBBLE_MANAGEMENT}/roots/0`,
        readFileSync(join(RUN, 'pebble', 'ca.crt'), 'utf8'),
      );
      writeFileSync(join(RUN, 'pebble-root.pem'), pebbleRoot);
      return `ownLink connected, host ${host} (control's row says the same); certificate from “${leaf.issuer.split('\n').find((l) => l.startsWith('CN=')) ?? leaf.issuer}” for DNS:${host} until ${leaf.validTo}; ownLink named the host only after the certificate (${samples.length} samples, ${withheld} with control's host but none from the box yet)`;
    });
  }, 300_000);

  it('5 reach from outside: the phone opens a sealed session as owner at wss://<host>/app through the door', async () => {
    await step(5, 'reach from outside', async () => {
      if (!host) throw new Error('no own address from step 4');
      const out = await outside();
      expect(out.direct).not.toBe('connected');
      expect(out.tls).toMatchObject({ ok: true, authorized: true });
      expect(out.tls.subjectAltName).toContain(`DNS:${host}`);
      expect(out.tlsPublicRoots.authorized).not.toBe(true);
      expect(out.session).toMatchObject({
        opened: true,
        route: 'own_link',
        you: { name: 'Noor', role: 'owner' },
        way: { route: 'own_link', host },
      });
      expect(out.session.me).toMatchObject({ name: 'Noor', role: 'owner' });
      expect(out.session.ownLink).toMatchObject({ on: true, state: 'connected', host });
      return `from the outside container the box's home address doesn't answer (${out.direct}); TLS at ${host}:443 verifies against Pebble's root (issuer ${out.tls.issuer}) and not against the public roots (${out.tlsPublicRoots.error ?? 'refused'}); the phone's session tried the home network, then opened over own_link at wss://${host}/app as Noor (owner); me and ownLink answer`;
    });
  }, 120_000);

  it('6 Link off: link.leave, the plan drops back, and the outside session no longer opens', async () => {
    await step(6, 'Link off', async () => {
      const off = (await homeCall('ownLink.set', { on: false })) as unknown as OwnLinkView;
      expect(off).toEqual({ on: false, state: 'off', since: null });
      expect(boxLog()).toContain('own-link: left Whombat Link (billing stopped)');
      const listed = await account.linkAccount();
      expect(listed.boxes).toEqual([]);
      expect(listed.plan.boxes).toBe(0);
      const out = await outside();
      expect(out.session.opened).toBe(false);
      expect(out.tls.authorized).not.toBe(true);
      return `ownLink.set {on:false} → off; the box delivered link.leave (its log says so); link boxes 0, plan ${listed.plan.state} with ${listed.plan.boxes}; from outside TLS at ${host} fails (${out.tls.error ?? 'not verified'}) and the session doesn't open (${(out.session.states ?? []).join(' → ')})`;
    });
  }, 120_000);
});
