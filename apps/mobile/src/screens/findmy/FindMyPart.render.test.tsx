/**
 * Find My on the phone: the people with where they are and since when, and a tap on one takes the map to them, which
 * comes into sight, until it shows everyone again. Made-up people only.
 */
import { createFindMyFixture, FIND_MY_FIXTURE_READ_MS, MAC_SERVER } from '@whombat/client/hosts/fixtures';
import { setFindMyPollMsForTests } from '@whombat/client/hosts/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { renderOnPhone } from '../../test/render';
import { FindMyPart } from './FindMyPart';

// React Native has a window, and TanStack Query asks again by itself only where there is one.
vi.hoisted(() => Object.assign(globalThis, { window: globalThis }));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

beforeAll(() => setFindMyPollMsForTests(10));
afterAll(() => setFindMyPollMsForTests());

/** The tab with everyone read. */
async function tab() {
  let now = Date.now();
  const mac = createFindMyFixture({ server: MAC_SERVER, clock: () => now, blocked: () => null });
  const posts: string[] = [];
  const showMap = vi.fn();
  const reply = async (address: string, answer: Response, init?: RequestInit) => {
    const url = new URL(address, 'http://phone.test');
    const [, path] = url.pathname.split(`/servers/${MAC_SERVER}/find-my`);
    if (path === undefined) return answer;
    const method = init?.method ?? 'GET';
    if (method === 'POST') posts.push(path);
    const query = Object.fromEntries(url.searchParams);
    const answers: Record<string, () => { status: number; body: unknown }> = {
      'GET ': () => mac.state(),
      'POST /refresh': () => mac.refresh(),
      'GET /map': () => mac.map(query),
    };
    const said = answers[`${method} ${path}`]?.();
    return said
      ? new Response(JSON.stringify(said.body), {
          status: said.status,
          headers: { 'content-type': 'application/json' },
        })
      : answer;
  };
  const phone = await renderOnPhone(
    <BurrowProvider
      slug={FIXTURE_BURROW}
      mode="fixtures"
      clock={() => new Date(now)}
      renderState={() => null}
    >
      <FindMyPart serverId={MAC_SERVER} onShowMap={showMap} />
    </BurrowProvider>,
    { inner: createFixtureFetch(), reply, open: true },
  );
  /** Lets the world answer until what is asked for is there. */
  const until = async (what: string, there: () => boolean) => {
    for (let i = 0; i < 60 && !there(); i++) await phone.settle();
    expect(there(), `${what}\n${phone.texts().join('\n')}`).toBe(true);
  };
  const press = async (label: string) => {
    const button = phone.buttons().find((b) => b.label === label);
    expect(button, `${label} in ${phone.buttons().map((b) => b.label)}`).toBeTruthy();
    await button?.press();
  };
  await until('a read under way', () => posts.includes('/refresh'));
  now += FIND_MY_FIXTURE_READ_MS;
  await until('everyone', () => phone.texts().includes('Ruben Visser'));
  return { phone, posts, showMap, press };
}

describe('Find My on the phone', () => {
  it('says where everyone is and since when, and takes the map to who is tapped', async () => {
    const { phone, posts, showMap, press } = await tab();
    expect(phone.texts().find((t) => t.startsWith('Stationsweg'))).toMatch(
      /^Stationsweg, Wilgendam · seen 5\smin ago$/,
    );
    const rows = () => phone.buttons().map((b) => b.label);
    const ruben = rows().find((l) => l.startsWith('Ruben Visser')) ?? '';
    expect(ruben).toContain('Stationsweg');
    // Nobody can go to someone Find My has no location for.
    expect(rows().some((l) => l.startsWith('Sem Visser'))).toBe(false);
    expect(rows()).not.toContain('Fit everyone');

    await press(ruben);
    expect(showMap).toHaveBeenCalledOnce();
    expect(rows()).toContain('Fit everyone');
    await press('Fit everyone');
    expect(rows()).not.toContain('Fit everyone');
    // Only the read itself was asked of the Mac.
    expect(posts).toEqual(['/refresh']);
    await phone.unmount();
  });
});
