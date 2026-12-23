/**
 * Both ends of a login that comes along to a made-up home (Home API 2.62): the locks its Home box makes for its drafts, and a
 * made-up Whombat that seals its logins to them. It really signs, seals and opens, as the contract says, so a page or a
 * test that lost, changed or reused something gets the same refusal as from the real ones.
 *
 * The one thing made up about the keys: the example home's PeerId belongs to nobody, so there is no private key to sign
 * with. `boxKey` makes one for this page and both ends look it up there. A box whose seed is known signs with its own.
 */
import {
  bytesToHex,
  generateKeypair,
  hexToBytes,
  type Keypair,
  signBytes,
  utf8ToBytes,
  verifyBytes,
} from '@whombat/core/audit';
import { deriveKeyPair, hpkeOpenBase, hpkeSealBase } from '@whombat/core/feedback/drop';
import {
  BRING_TICKET_SECONDS,
  type BringBegun,
  type BringCandidate,
  type BringHandedOver,
  type BringProblem,
  CONNECTION_LOCK_SECONDS,
  type ConnectionDraft,
  type ConnectionLock,
  connectionLockText,
  type HomeCallInput,
  type HomeError,
  type PasskeyAssertion,
  SEALED_LOGIN_INFO,
  type SealedLogin,
  TypedLogin,
} from '@whombat/home-api/v2';
import { passkeyBringChallengeBase64url } from '@whombat/protocol/session';
import { PasskeyCancelled, type PasskeyPlatform } from '../managed/passkeys';
import { randomBytes } from './fakeBoxIds';
import { fakeRef } from './fakeSourcesChange';
import { base64url, fromBase64url } from './fakeWorldIdentity';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/* The Home box's end ------------------------------------------------------------------------------------------------ */

const keys = new Map<string, Keypair>();
/** The key a made-up box signs with, by its PeerId. */
export function boxKey(box: string): Keypair {
  let key = keys.get(box);
  if (!key) {
    key = generateKeypair();
    keys.set(box, key);
  }
  return key;
}
export const signFakeLock = (lock: Omit<ConnectionLock, 'signature'>, key: Keypair): ConnectionLock => ({
  ...lock,
  signature: base64url(hexToBytes(signBytes(utf8ToBytes(connectionLockText(lock)), key.secretKey))),
});
export function fakeLockIsBoxes({ signature, ...lock }: ConnectionLock): boolean {
  const { publicKey } = boxKey(lock.box);
  return verifyBytes(bytesToHex(fromBase64url(signature)), utf8ToBytes(connectionLockText(lock)), publicKey);
}

/**
 * React Native has no WebCrypto, which the seal needs. There the two made-up ends share a page, so the login waits here for
 * the lock it was sealed to. Nothing but the demo and the tests ever has one of these.
 */
const byHand = new Map<string, TypedLogin>();
const hasCrypto = () => !!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle;

export async function openFakeSeal(
  lock: Omit<ConnectionLock, 'signature'>,
  privateKey: Uint8Array,
  { enc, sealed }: Pick<SealedLogin, 'enc' | 'sealed'>,
): Promise<TypedLogin | null> {
  if (!hasCrypto()) {
    const login = byHand.get(sealed) ?? null;
    byHand.delete(sealed);
    return login;
  }
  try {
    const plain = await hpkeOpenBase(
      fromBase64url(enc),
      privateKey,
      utf8ToBytes(SEALED_LOGIN_INFO),
      utf8ToBytes(connectionLockText(lock)),
      fromBase64url(sealed),
    );
    const login = TypedLogin.safeParse(JSON.parse(text(plain)));
    return login.success ? login.data : null;
  } catch {
    return null;
  }
}

/** One lock a draft, in memory: a new one takes its place, and one sealed login uses it up. */
export function createFakeLocks(box: string, now: () => Date) {
  const kept = new Map<string, { lock: ConnectionLock; privateKey: Uint8Array }>();
  return {
    make({ draft, family, address, identity, expires }: ConnectionDraft): ConnectionLock {
      const { privateKey, publicKey } = deriveKeyPair(randomBytes(32));
      const lock = signFakeLock(
        {
          lock: fakeRef('lk'),
          box,
          family,
          address: address as string,
          certificate: identity.kind === 'certificate' ? identity.fingerprint : null,
          key: base64url(publicKey),
          // Never longer than its draft.
          until: new Date(
            Math.min(Date.parse(expires), now().getTime() + CONNECTION_LOCK_SECONDS * 1000),
          ).toISOString(),
        },
        boxKey(box),
      );
      kept.set(draft, { lock, privateKey });
      return lock;
    },
    /** The login inside, once. Null for anything that isn't for this draft's own lock, always the same way. */
    async open(draft: string, sealed: SealedLogin): Promise<TypedLogin | null> {
      const mine = kept.get(draft);
      if (mine?.lock.lock !== sealed.lock) return null;
      kept.delete(draft);
      if (Date.parse(mine.lock.until) <= now().getTime()) return null;
      const { signature: _signature, ...lock } = mine.lock;
      return openFakeSeal(lock, mine.privateKey, sealed);
    },
    forget: (draft: string) => kept.delete(draft),
  };
}
export type FakeLocks = ReturnType<typeof createFakeLocks>;

/* The Whombat's end ------------------------------------------------------------------------------------------------- */

export async function sealFakeLogin(
  { signature: _signature, ...lock }: ConnectionLock,
  login: TypedLogin,
): Promise<SealedLogin> {
  if (!hasCrypto()) {
    const sealed = base64url(randomBytes(48));
    byHand.set(sealed, login);
    return { kind: 'sealed', lock: lock.lock, enc: base64url(randomBytes(32)), sealed };
  }
  const { enc, ciphertext } = await hpkeSealBase(
    fromBase64url(lock.key),
    utf8ToBytes(SEALED_LOGIN_INFO),
    utf8ToBytes(connectionLockText(lock)),
    utf8ToBytes(JSON.stringify(login)),
  );
  return { kind: 'sealed', lock: lock.lock, enc: base64url(enc), sealed: base64url(ciphertext) };
}

/** One connection of the made-up Whombat, with the login it keeps for it. */
export interface FakeBringConnection {
  candidate: BringCandidate;
  /** By device for ESPHome, else under `''`. Never in an answer. */
  logins: Readonly<Record<string, TypedLogin>>;
  /** Who answers at its address when the Whombat looks itself, for one it stores no certificate of. */
  sees?: string;
}
type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };
const refuse = (error: HomeError): Answer => ({ ok: false, error });

export interface FakeBringOptions {
  connections: readonly FakeBringConnection[];
  /** This app's key in its session there, which the touch names. */
  endpoint: string;
  /** The person's passkeys there; none: no login leaves it. */
  passkeys?: readonly string[];
  /** They were added today, on an account that is older: they don't count yet. */
  passkeyIsNew?: boolean;
  now?: () => Date;
}

const ONE_SESSION = Symbol('session');
const FAKE_PASSKEY = 'bWFyYXMtcGFzc2tleQ';

/** An ESPHome that can't be asked names no devices. */
const said = (c: BringCandidate): BringCandidate =>
  c.family === 'esphome' && c.state !== 'ready' ? { ...c, devices: [] } : c;

export function createFakeBring(options: FakeBringOptions) {
  const now = options.now ?? (() => new Date());
  let passkeys = options.passkeys ?? [FAKE_PASSKEY];
  let connections = [...options.connections];
  /** One yes for each session with it, as every tab has one. A new yes takes the place of the last. */
  const tickets = new Map<
    symbol,
    { ticket: string; box: string; connections: string[]; until: number; touched: boolean }
  >();
  /** What went to which home, as the owner's record there says it. */
  const handed: { box: string; connection: string; device: string | null }[] = [];

  function begin(input: HomeCallInput<'bring.begin'>, session: symbol): Answer {
    tickets.delete(session);
    if (!passkeys.length) return refuse({ code: 'bring', problem: 'passkey_required' });
    if (options.passkeyIsNew) return refuse({ code: 'bring', problem: 'passkey_new' });
    const ticket = `bt_${base64url(randomBytes(33)).slice(0, 43)}`;
    const until = now().getTime() + BRING_TICKET_SECONDS * 1000;
    const { box } = input;
    tickets.set(session, { ticket, box, connections: [...input.connections], until, touched: false });
    const begun: BringBegun = {
      ticket,
      until: new Date(until).toISOString(),
      passkey: {
        challenge: passkeyBringChallengeBase64url({
          ticket,
          endpoint: options.endpoint,
          box,
          connections: input.connections,
        }),
        rpId: input.rpId ?? 'app.whombat.com',
        allowCredentials: passkeys.map((id) => ({ id, type: 'public-key' })),
        userVerification: 'required',
        timeout: 120_000,
      },
    };
    return { ok: true, output: begun };
  }

  function touches(
    touch: PasskeyAssertion,
    t: { ticket: string; box: string; connections: string[] },
  ): boolean {
    if (!passkeys.includes(touch.id)) return false;
    try {
      const data = JSON.parse(text(fromBase64url(touch.response.clientDataJSON)));
      const challenge = passkeyBringChallengeBase64url({
        ticket: t.ticket,
        endpoint: options.endpoint,
        box: t.box,
        connections: t.connections,
      });
      return data.type === 'webauthn.get' && data.challenge === challenge;
    } catch {
      return false;
    }
  }

  async function handOver(input: HomeCallInput<'bring.handOver'>, session: symbol): Promise<Answer> {
    const ticket = tickets.get(session);
    if (ticket?.ticket !== input.ticket || ticket.until <= now().getTime())
      return refuse({ code: 'bring', problem: 'expired' });
    // The yes was for exactly those connections.
    if (!input.items.every((i) => ticket.connections.includes(i.connection)))
      return refuse({ code: 'bring', problem: 'expired' });
    if (!ticket.touched) {
      if (!input.touch) return refuse({ code: 'bring', problem: 'passkey_required' });
      if (!touches(input.touch, ticket)) {
        // A wrong touch ends the yes, so nobody can keep guessing.
        tickets.delete(session);
        return refuse({ code: 'bring', problem: 'passkey_failed' });
      }
      ticket.touched = true;
    } else if (input.touch) return refuse({ code: 'bring', problem: 'passkey_failed' });

    const problem = (p: BringProblem): BringHandedOver['items'][number] => ({
      status: 'problem',
      problem: p,
    });
    const items: BringHandedOver['items'] = [];
    for (const { connection, device, lock } of input.items) {
      const known = connections.find((c) => c.candidate.connection === connection);
      if (!known) {
        items.push(problem('not_connected'));
        continue;
      }
      const { candidate, logins, sees } = known;
      const { family } = candidate;
      const part = device ? candidate.devices.find((d) => d.device === device) : null;
      const address = device ? (part?.address ?? null) : candidate.address;
      const login = logins[device ?? ''];
      const pinned = candidate.certificate ?? sees ?? lock.certificate;
      if (
        lock.box !== ticket.box ||
        lock.family !== family ||
        Date.parse(lock.until) <= now().getTime() ||
        !fakeLockIsBoxes(lock) ||
        (family === 'esphome' && !device)
      )
        items.push(problem('lock'));
      else if (candidate.state !== 'ready') items.push(problem(candidate.state));
      else if (family === 'esphome' && !part) items.push(problem('not_connected'));
      // The certificate the Home box saw has to be the one there, by what the Whombat stores or by looking itself. An
      // ESPHome device has none.
      else if (
        lock.address !== address ||
        (family === 'esphome' ? lock.certificate !== null : !pinned || lock.certificate !== pinned)
      )
        items.push(problem('moved'));
      else if (!login) items.push(problem('no_login'));
      else {
        items.push({ status: 'sealed', login: await sealFakeLogin(lock, login) });
        handed.push({ box: ticket.box, connection, device: device ?? null });
      }
    }
    return { ok: true, output: { items } satisfies BringHandedOver };
  }

  return {
    endpoint: options.endpoint,
    handed,
    /** Connected, removed or changed on the Whombat meanwhile. */
    set(next: readonly FakeBringConnection[]) {
      connections = [...next];
    },
    connections: () => connections,
    /** The person added a passkey there. */
    addPasskey() {
      passkeys = [...passkeys, FAKE_PASSKEY];
    },
    /** The yes ends, as after five minutes. */
    endYes() {
      for (const t of tickets.values()) t.until = 0;
    },
    async answer(call: string, input: unknown, session: symbol = ONE_SESSION): Promise<Answer> {
      switch (call) {
        case 'bring.candidates':
          return { ok: true, output: { candidates: connections.map((c) => said(c.candidate)) } };
        case 'bring.begin':
          return begin(input as HomeCallInput<'bring.begin'>, session);
        case 'bring.handOver':
          return handOver(input as HomeCallInput<'bring.handOver'>, session);
        default:
          return refuse({ code: 'unknown_call', call });
      }
    },
  };
}
export type FakeBring = ReturnType<typeof createFakeBring>;

/** A passkey that says yes to whatever it is asked, or is dismissed when a test says so. */
export function createFakeTouch(id = FAKE_PASSKEY) {
  let dismiss = 0;
  const asked: string[] = [];
  const platform: Pick<PasskeyPlatform, 'get'> = {
    async get({ challenge }) {
      asked.push(challenge);
      if (dismiss > 0) {
        dismiss--;
        throw new PasskeyCancelled();
      }
      const data = { type: 'webauthn.get', challenge, origin: 'https://app.whombat.com' };
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: base64url(utf8ToBytes(JSON.stringify(data))),
          authenticatorData: base64url(randomBytes(37)),
          signature: base64url(randomBytes(70)),
        },
        clientExtensionResults: {},
      };
    },
  };
  return {
    platform,
    asked,
    dismissNext(times = 1) {
      dismiss += times;
    },
  };
}

/* What it is connected to ------------------------------------------------------------------------------------------- */

const print = (pair: string) => Array.from({ length: 32 }, () => pair).join(':');
const connected = (
  over: Pick<BringCandidate, 'connection' | 'family' | 'name' | 'login'> & Partial<BringCandidate>,
  logins: FakeBringConnection['logins'] = {},
): FakeBringConnection => ({
  candidate: { about: null, address: null, certificate: null, state: 'ready', devices: [], ...over },
  logins,
});

/** The logins `fakeConnections.ts` lets in. Said again here, as that file reads this one. */
const KEY: TypedLogin = { kind: 'api_key', key: 'made-up-key-for-examples' };
const ACCOUNT: TypedLogin = { kind: 'account', username: 'home', password: 'made-up-password' };
const NOISE: TypedLogin = { kind: 'noise_key', key: 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=' };

export const FAKE_BRING_CONNECTIONS = {
  protect: connected(
    {
      connection: 'con_unifi-protect',
      family: 'unifi_protect',
      name: 'UniFi Protect',
      about: 'UNVR Pro',
      address: '192.168.4.2',
      certificate: print('A7'),
      login: 'shared',
    },
    { '': KEY },
  ),
  esphome: connected(
    {
      connection: 'con_esphome',
      family: 'esphome',
      name: 'ESPHome',
      login: 'own',
      devices: [
        { device: 'bd_greenhouseaaaaaa', name: 'Greenhouse', address: '192.168.4.40' },
        { device: 'bd_deskplugaaaaaaaa', name: 'Desk plug', address: '192.168.4.41' },
        { device: 'bd_bathfanaaaaaaaaa', name: 'Bathroom fan', address: '192.168.4.42' },
        { device: 'bd_atticsensoraaaaa', name: 'Attic sensor', address: null },
      ],
    },
    { bd_greenhouseaaaaaa: NOISE, bd_deskplugaaaaaaaa: NOISE, bd_bathfanaaaaaaaaa: NOISE },
  ),
  victron: connected({
    connection: 'con_victron',
    family: 'victron',
    name: 'Victron Energy',
    about: 'Cerbo GX',
    address: '10.100.20.112',
    login: 'none',
  }),
  charger: connected({
    connection: 'con_victron-evcs',
    family: 'charger',
    name: 'Car charger',
    about: 'EV Charging Station',
    address: '10.100.20.114',
    login: 'none',
  }),
  frigate: connected(
    {
      connection: 'con_frigate',
      family: 'frigate',
      name: 'Frigate',
      address: '192.168.4.20',
      certificate: print('5E'),
      login: 'made',
    },
    { '': ACCOUNT },
  ),
} as const;
