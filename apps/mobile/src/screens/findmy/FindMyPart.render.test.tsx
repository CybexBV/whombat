/**
 * Find My on the phone: Follow is off until the person turns it on, and once it is on it opens a sheet with Find My's
 * map and when it was looked at, which stops when the sheet closes. Made-up people only.
 */
import { createFindMyFixture, FIND_MY_FIXTURE_READ_MS, MAC_SERVER } from '@whombat/client/hosts/fixtures';
import { setFindMyFollowPollMsForTests, setFindMyPollMsForTests } from '@whombat/client/hosts/react';
import type { FindMyFollowMode } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { renderOnPhone } from '../../test/render';
import { FindMyPart } from './FindMyPart';

// React Native has a window, and TanStack Query asks again by itself only where there is one.
vi.hoisted(() => Object.assign(globalThis, { window: globalThis }));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
}));

beforeAll(() => {
  setFindMyPollMsForTests(10);
  setFindMyFollowPollMsForTests(10);
});
afterAll(() => {
  setFindMyPollMsForTests();
  setFindMyFollowPollMsForTests();
});

/** The tab of a Mac whose Find My lets Follow do `follow`, with everyone read. */
async function tab(follow: FindMyFollowMode) {
  let now = Date.now();
  const mac = createFindMyFixture({ server: MAC_SERVER, clock: () => now, blocked: () => null, follow });
  const posts: string[] = [];
  const settings = vi.fn();
  const reply = async (address: string, answer: Response, init?: RequestInit) => {
    const url = new URL(address, 'http://phone.test');
    const [, path] = url.pathname.split(`/servers/${MAC_SERVER}/find-my`);
    if (path === undefined) return answer;
    const method = init?.method ?? 'GET';
    if (method === 'POST') posts.push(path);
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : {};
    const query = Object.fromEntries(url.searchParams);
    const answers: Record<string, () => { status: number; body: unknown }> = {
      'GET ': () => mac.state(),
      'POST /refresh': () => mac.refresh(),
      'GET /map': () => mac.map(query),
      'POST /follow': () => mac.follow(body),
      'GET /follow': () => mac.following(query),
      'POST /follow/stop': () => mac.unfollow(body),
      'GET /follow/map': () => mac.followMap(query),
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
      <FindMyPart serverId={MAC_SERVER} onSettings={settings} />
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
  const later = (ms: number) => {
    now += ms;
  };
  await until('a read under way', () => posts.includes('/refresh'));
  later(FIND_MY_FIXTURE_READ_MS);
  await until('everyone', () => phone.texts().includes('Ruben Visser'));
  return { phone, posts, settings, until, press, later };
}

describe('Find My on the phone', () => {
  it('offers Show exactly and where to turn Follow on, while it is off', async () => {
    const { phone, settings, press } = await tab('off');
    expect(phone.texts().find((t) => t.startsWith('Stationsweg'))).toMatch(
      /^Stationsweg, Wilgendam · seen 5\smin ago$/,
    );
    const labels = phone.buttons().map((b) => b.label);
    expect(labels).toContain('Show exactly where Ruben Visser is');
    expect(labels.some((l) => l.startsWith('Follow'))).toBe(false);
    await press('Turn it on');
    expect(settings).toHaveBeenCalledOnce();
    await phone.unmount();
  });

  it('follows someone in a sheet, and stops when it closes', async () => {
    const { phone, posts, until, press, later } = await tab('unlocked');
    expect(phone.buttons().some((b) => b.label.startsWith('Show exactly') || b.label === 'Turn it on')).toBe(
      false,
    );
    await press('Follow Ruben Visser');
    await until('the ask', () => posts.includes('/follow'));
    expect(phone.texts()).toContain('Following Ruben Visser');
    later(FIND_MY_FIXTURE_READ_MS + 1000);
    await until('the map', () =>
      phone.texts().some((t) => /^Find My’s map at \d\d:\d\d:\d\d\. Stops at/.test(t)),
    );
    expect(phone.texts()).toContain('Stationsweg 12, Wilgendam · seen just now');
    await press('Stop');
    expect(phone.texts()).not.toContain('Following Ruben Visser');
    await until('the goodbye', () => posts.at(-1) === '/follow/stop');
    await phone.unmount();
  });
});
