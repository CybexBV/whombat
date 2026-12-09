/**
 * The owner's phone away from home, for scenarios/t-homebox-standalone-real: run in the `outside` container (the
 * internet only; the home network and the box are out of its reach), bundled with the app's real client code, so what
 * opens here is what the phone opens on mobile data. The scenario writes the input file and reads the one JSON line
 * this prints.
 *
 *   node outside.mjs <input.json>
 *
 * It tries, in this order:
 *   - the box straight at its home address (`direct`), which must not answer from here;
 *   - TLS to `<host>:443`, the relay's door, verified against Pebble's root only (`tls`) and against the usual public
 *     roots only (`tlsPublicRoots`, which must fail);
 *   - the owner's sealed app session as the phone opens it (`homeBoxEntries` → `createHomeConnection` with
 *     `homeRouteOpener`): the home network first (unreachable here), then the own Link's address `wss://<host>/app`.
 *     The process trusts Pebble's root through NODE_EXTRA_CA_CERTS, as a phone trusts Let's Encrypt's.
 */
import { readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { rootCertificates, connect as tlsConnect } from 'node:tls';
// @ts-expect-error resolved by the scenario's bundle (esbuild alias) to the app checkout's client
import { createHomeConnection } from '@app-client/home-box-connection';
// @ts-expect-error resolved by the scenario's bundle (esbuild alias) to the app checkout's client
import { homeRouteOpener } from '@app-client/home-box-routes';
// @ts-expect-error resolved by the scenario's bundle (esbuild alias) to the app checkout's client
import { homeBoxEntries } from '@app-client/home-box-v2';
// @ts-expect-error resolved by the scenario's bundle (esbuild alias) to the app checkout's secure-channel
import { deserializeIdentity } from '@app-secure-channel';

interface Input {
  host: string;
  box: string;
  fingerprint: string;
  name: string;
  handle: string;
  device: string;
  homeAddress: string;
  appPort: number;
  identityHex: string;
  pebbleRoot: string;
  sessionTimeoutMs: number;
}

interface ConnState {
  phase: string;
  route?: string;
  you?: { name: string; role: string };
  reach?: { route: string; host?: string } | null;
  why?: string;
  refusal?: { reason: string };
}

const input = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as Input;

function direct(): Promise<string> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: input.homeAddress, port: input.appPort });
    const done = (how: string) => {
      socket.destroy();
      resolve(how);
    };
    socket.setTimeout(3_000, () => done('timeout'));
    socket.on('connect', () => done('connected'));
    socket.on('error', (err: NodeJS.ErrnoException) => done(err.code ?? err.message));
  });
}

interface TlsResult {
  ok: boolean;
  authorized?: boolean;
  error?: string;
  subjectAltName?: string;
  issuer?: string;
  validTo?: string;
}

function tlsCheck(ca: string | readonly string[]): Promise<TlsResult> {
  return new Promise((resolve) => {
    const socket = tlsConnect({
      host: input.host,
      port: 443,
      servername: input.host,
      ca: ca as string | string[],
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: false,
    });
    const finish = (r: TlsResult) => {
      socket.destroy();
      resolve(r);
    };
    socket.setTimeout(8_000, () => finish({ ok: false, error: 'timeout' }));
    socket.on('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      finish({
        ok: true,
        authorized: socket.authorized,
        ...(socket.authorizationError ? { error: String(socket.authorizationError) } : {}),
        subjectAltName: cert.subjectaltname,
        issuer: cert.issuer?.CN === undefined ? undefined : String(cert.issuer.CN),
        validTo: cert.valid_to,
      });
    });
    socket.on('error', (err: NodeJS.ErrnoException) => finish({ ok: false, error: err.code ?? err.message }));
  });
}

async function session(): Promise<Record<string, unknown>> {
  const identity = deserializeIdentity(new Uint8Array(Buffer.from(input.identityHex, 'hex')));
  // The phone's own list: the Home box it joined, its home address and its own Link's address (Whombats: none).
  const [entry] = homeBoxEntries({
    whombats: [],
    own: [
      {
        box: input.box,
        fingerprint: input.fingerprint,
        name: input.name,
        handle: input.handle,
        address: input.homeAddress,
        ownLink: true,
        host: input.host,
        device: input.device,
        joined: new Date().toISOString(),
      },
    ],
    app: 'phone',
  }) as Array<{ reach: Array<{ route: string }> }>;
  const opened: Array<{ route: string }> = [];
  const conn = createHomeConnection({
    box: input.box,
    reach: () => entry?.reach ?? [],
    openRoute: homeRouteOpener({
      whombat: () => null,
      webSocket: (url: string) => new globalThis.WebSocket(url),
      onOpened: (reach: { route: string }) => opened.push(reach),
    }),
    identity: async () => identity,
    appKind: 'phone',
    appVersion: '3.300.0',
    retryDelaysMs: [1_000],
  }) as {
    state(): ConnState;
    session(): { call(name: string, input: unknown): Promise<Record<string, unknown>> } | null;
    close(): void;
  };
  const until = Date.now() + input.sessionTimeoutMs;
  const states: string[] = [];
  try {
    while (Date.now() < until && conn.state().phase !== 'open') {
      const s = conn.state();
      const label = `${s.phase}${s.why ? `:${s.why}` : ''}${s.refusal ? `:${s.refusal.reason}` : ''}`;
      if (states.at(-1) !== label) states.push(label);
      await new Promise((r) => setTimeout(r, 100));
    }
    const state = conn.state();
    if (state.phase !== 'open') return { opened: false, state, states, reach: entry?.reach };
    const s = conn.session();
    const me = await s?.call('me', {});
    const ownLink = await s?.call('ownLink', {});
    return {
      opened: true,
      route: state.route,
      you: state.you,
      way: opened.at(-1) ?? null,
      reach: entry?.reach,
      states,
      me,
      ownLink,
    };
  } finally {
    conn.close();
  }
}

const out = {
  direct: await direct(),
  tls: await tlsCheck(input.pebbleRoot),
  tlsPublicRoots: await tlsCheck(rootCertificates),
  session: await session(),
};
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
