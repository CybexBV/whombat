import { deriveSeedKeypair } from '@whombat/core/audit';
import type { PeerIdString } from '@whombat/home-api/v2';
import {
  fingerprint,
  type generateIdentity,
  memoryByteStreamPair,
  peerIdFromEd25519PublicKey,
} from '@whombat/secure-channel';
import type { FakeMigrationScenario } from '../homeBox/fakeMigration';
import { openHomeAppSessionOverPipe } from '../homeBox/v2/app-session';
import { type FakeWorldHome, fakeWorldHomeScenario } from './fakeWorld';
import { createFakeWorldHomeBox, type FakeWorldHomeBox, fakeWorldStreamPipe } from './fakeWorldBox';

const pair = deriveSeedKeypair('linden-lane', 'fake-world-box-test');
const KEY = {
  seed: pair.secretKey,
  key: peerIdFromEd25519PublicKey(
    Uint8Array.from(pair.publicKey.match(/../g) ?? [], (h) => Number.parseInt(h, 16)),
  ),
};
const DEVICE = 'dev_7KQ2M4XD';

async function start(scenario: 'fresh' | 'shared' | 'new', migration?: FakeMigrationScenario) {
  const home = fakeWorldHomeScenario(scenario, {
    now: new Date(),
    key: { ...KEY, fingerprint: fingerprint(KEY.key) },
    networks: [DEVICE],
    ...(migration && { migration }),
  }) as FakeWorldHome;
  const saved: FakeWorldHome[] = [];
  const linked: string[] = [];
  const box = createFakeWorldHomeBox({
    home,
    publicKey: pair.publicKey,
    save: (h) => saved.push(h),
    deviceOf: () => DEVICE,
    onLinks: (keys) => linked.push(...keys),
  });
  return { box, saved, linked };
}

function letters(box: FakeWorldHomeBox, from: 'app' | 'other' = 'app') {
  const [mine, theirs] = memoryByteStreamPair();
  box.accept('letters', theirs, from);
  return fakeWorldStreamPipe(mine);
}

async function session(
  box: FakeWorldHomeBox,
  identity: Awaited<ReturnType<typeof generateIdentity>>,
  route: 'whombat' | 'own_link' | 'home_network' = 'whombat',
  appKind: 'browser' | 'phone' = 'browser',
  minor?: number,
  lang?: 'en' | 'nl',
) {
  const [mine, theirs] = memoryByteStreamPair();
  box.accept('app', theirs, 'app', route);
  return openHomeAppSessionOverPipe({
    box: box.key as PeerIdString,
    pipe: { ...fakeWorldStreamPipe(mine), route },
    identity,
    appKind,
    appVersion: '1.0.0',
    lang,
    ...(minor !== undefined && { api: { major: 2, minor } }),
  });
}

export { DEVICE, KEY, letters, pair, session, start };
