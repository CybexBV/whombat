import { housePeopleWords } from '@whombat/client/house';
import type { HousePresenceResponse } from '@whombat/core';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PresencePhone, PresencePhoneContext } from '../../presence/context';
import type { PresenceAccess, PresenceTarget } from '../../presence/model';
import { renderOnPhone } from '../../test/render';
import { HouseMySharingSheet } from './HouseMySharing';

const BURROW = 'thuis';
const w = housePeopleWords('en').me;
const HERE = {
  key: 'org_demo/wb-demo',
  orgId: 'org_demo',
  device: 'wb-demo',
  peerId: 'peer_demo',
  registry: 'acc_demo',
  community: false,
};

/** A phone that allows `access`, answers `ask` with `asked`, and watches this house when `watching`. */
function fakePhone(opts: { access: PresenceAccess; asked?: PresenceAccess; watching?: boolean }) {
  let targets: PresenceTarget[] = [];
  const listeners = new Set<() => void>();
  const told = () => {
    for (const listener of listeners) listener();
  };
  const engine = {
    targets: vi.fn(async () => targets),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: vi.fn<PresencePhone['engine']['start']>(async (target, { backgroundTold }) => {
      targets = [{ ...target, seen: null, sent: null, backgroundTold, reporter: null }];
      told();
    }),
    stop: vi.fn(async (key: string) => {
      targets = targets.filter((t) => t.key !== key);
      told();
    }),
    update: vi.fn(async () => {}),
  };
  if (opts.watching) {
    targets = [
      {
        ...HERE,
        burrow: BURROW,
        houseId: 'hse_fixture_thuis',
        spot: { lat: 52.09, lon: 5.12, radiusM: 150 },
        seen: null,
        sent: null,
        backgroundTold: true,
        reporter: null,
      },
    ];
  }
  const phone = {
    here: HERE,
    access: vi.fn(async () => opts.access),
    ask: vi.fn(async () => opts.asked ?? opts.access),
    openSettings: vi.fn(),
    engine,
  };
  return phone satisfies PresencePhone;
}

type Reply = NonNullable<Parameters<typeof renderOnPhone>[1]>;

/**
 * The box's answer to `house.presence`, changed for a case the demo world doesn't hold until the phone first tells it
 * something; `posts` keeps what the phone told it.
 */
function presenceReply(change: (res: HousePresenceResponse) => HousePresenceResponse) {
  const posts: unknown[] = [];
  const reply: Reply['reply'] = async (url, answer, init) => {
    if (!url.endsWith('/house/presence')) return answer;
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return answer;
    }
    if (posts.length > 0 || !answer.ok) return answer;
    return Response.json(change((await answer.json()) as HousePresenceResponse));
  };
  return { reply, posts };
}

async function draw(phone: PresencePhone | null, opts: { owner?: boolean; reply?: Reply['reply'] } = {}) {
  const { owner, ...reply } = opts;
  const sheet = <HouseMySharingSheet burrow={BURROW} visible locale="en" owner={owner} onClose={() => {}} />;
  const screen = await renderOnPhone(
    phone ? <PresencePhoneContext.Provider value={phone}>{sheet}</PresencePhoneContext.Provider> : sheet,
    reply,
  );
  unmount = screen.unmount;
  await screen.settle();
  return screen;
}

async function boxSays(screen: Awaited<ReturnType<typeof renderOnPhone>>) {
  const res = await screen.fetch(`http://fixtures.local/api/v1/burrows/${BURROW}/house/presence`);
  return ((await res.json()) as HousePresenceResponse).me;
}

async function flip(screen: Awaited<ReturnType<typeof renderOnPhone>>, on: boolean) {
  const [toggle] = screen.all('Switch');
  if (!toggle) throw new Error('no switch');
  await act(async () => {
    toggle.props.onValueChange(on);
  });
  await screen.settle();
}

let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('Your sharing on the phone', () => {
  it('says what the box has and that this phone can’t share, without a switch, where the app can’t watch', async () => {
    const screen = await draw(null);
    const shown = screen.texts();
    expect(shown).toEqual(expect.arrayContaining([w.title, w.unavailable]));
    expect(screen.all('Switch')).toEqual([]);
  });

  it('shows the switch off, with what is shared, when this phone doesn’t share', async () => {
    const screen = await draw(fakePhone({ access: 'ask' }), presenceReply(notSharing));
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([false]);
    expect(screen.all('Switch')[0]?.props.accessibilityLabel).toBe(w.switch);
    expect(screen.texts()).toEqual(expect.arrayContaining([w.switch, w.notSharing, w.how]));
    expect(screen.buttons().map((b) => b.label)).not.toContain(w.openSettings);
  });

  it('says another phone shares for you when the box shares and this one doesn’t watch', async () => {
    const screen = await draw(fakePhone({ access: 'always' }));
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([false]);
    expect(screen.texts()).toContain(w.elsewhere);
  });

  it('turns on: asks for location, tells the box, then watches the house', async () => {
    const phone = fakePhone({ access: 'ask', asked: 'always' });
    const box = presenceReply(notSharing);
    const screen = await draw(phone, box);
    await flip(screen, true);
    expect(phone.ask).toHaveBeenCalledOnce();
    expect(box.posts).toEqual([{ sharing: true, backgroundAllowed: true }]);
    expect(phone.engine.start).toHaveBeenCalledWith(
      expect.objectContaining({
        key: HERE.key,
        burrow: BURROW,
        spot: expect.objectContaining({ radiusM: 150 }),
      }),
      { backgroundTold: true },
    );
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([true]);
  });

  it('tells the box when location is only while using, and says what that costs, with the way to Settings', async () => {
    const phone = fakePhone({ access: 'ask', asked: 'while_using' });
    const screen = await draw(phone);
    await flip(screen, true);
    expect(await boxSays(screen)).toMatchObject({ sharing: true, backgroundAllowed: false });
    expect(screen.texts()).toContain(w.problem.background);
    const settings = screen.buttons().find((b) => b.label === w.openSettings);
    await settings?.press();
    expect(phone.openSettings).toHaveBeenCalledOnce();
  });

  it('stays off and says why when location is refused', async () => {
    const phone = fakePhone({ access: 'ask', asked: 'denied' });
    const box = presenceReply(notSharing);
    const screen = await draw(phone, box);
    await flip(screen, true);
    expect(phone.engine.start).not.toHaveBeenCalled();
    expect(box.posts).toEqual([]);
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([false]);
    expect(screen.texts()).toContain(w.problem.denied);
    expect(screen.buttons().map((b) => b.label)).toContain(w.openSettings);
  });

  it('turns off: stops watching first, then tells the box', async () => {
    const phone = fakePhone({ access: 'always', watching: true });
    const box = presenceReply((res) => res);
    const screen = await draw(phone, box);
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([true]);
    await flip(screen, false);
    expect(phone.engine.stop).toHaveBeenCalledWith(HERE.key);
    expect(box.posts).toEqual([{ sharing: false }]);
    expect(await boxSays(screen)).toMatchObject({ sharing: false, status: 'not_sharing' });
    expect(screen.all('Switch').map((s) => s.props.value)).toEqual([false]);
  });

  it('says the house has no circle yet: where to set it for the owner, who to ask for anyone else', async () => {
    const noSpot = presenceReply((res) => ({ ...res, spot: null }));
    const owner = await draw(fakePhone({ access: 'always' }), { owner: true, ...noSpot });
    expect(owner.texts()).toContain(w.noSpotOwner);
    expect(owner.all('Switch')).toEqual([]);
    await owner.unmount();
    const member = await draw(fakePhone({ access: 'always' }), noSpot);
    expect(member.texts()).toContain(w.noSpot);
  });
});

function notSharing(res: HousePresenceResponse): HousePresenceResponse {
  return { ...res, me: { ...res.me, sharing: false, status: 'not_sharing', seenAt: null, since: null } };
}
