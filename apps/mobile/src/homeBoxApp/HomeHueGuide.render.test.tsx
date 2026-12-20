/** A phone over the shared guide, with scripted Home replies and a stand-in browser. */
import {
  type ConnectorDirectoryAction,
  type ConnectorDirectoryFamily,
  HUE_ASK_EVERY_MS,
  homeHandoffWords,
  homeQuestionWords,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeHueGuide } from './HomeHueGuide';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { HomeWebHostProvider } from './questionHost';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));
vi.mock('../ui/sheet', async () => {
  const { ScrollView } = await import('react-native');
  return {
    Sheet: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
      visible ? children : null,
    SheetScrollView: ScrollView,
    useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
  };
});

const box = `12D3KooW${'Desk'.repeat(11)}`;
const family = 'c-philips-hue';
const setup = 'cs_downstairs';
const first = { name: 'Hue', address: '10.100.20.81', bridgeId: '001788fffe123456' };
const target = { name: 'Hue', address: '10.100.20.83', bridgeId: '001788fffe654321' };
const connection = `hue:${target.bridgeId}`;
const now = Date.UTC(2026, 3, 5);
const expires = new Date(now + 900_000).toISOString();
const base = { family, setup, target, expires };
const confirm = {
  ...base,
  revision: 1,
  state: 'step',
  index: 1,
  of: 3,
  until: null,
  step: { kind: 'confirm', text: 'Save the bridge and its devices.' },
};
const button = {
  ...confirm,
  revision: 2,
  index: 2,
  until: new Date(now + 60_000).toISOString(),
  step: { kind: 'press_button', where: 'Press the round button.', waitSeconds: 60 },
};
const connected = { ...base, state: 'connected', revision: 3, connection, devices: ['hall', 'desk'] };
const done = { ...connected, state: 'done', revision: 4 };
const manual = { kind: 'hue', label: 'Hue', target: null } as const;
const discover = { ...manual, target: { discovery: 'hue:downstairs' } };
const reconnect = { ...manual, target: { connection } };
const resume = { kind: 'resume', label: 'Hue', setup } as const;
const bridges = {
  id: family,
  found: [first, target].map(({ name, address, bridgeId }, i) => ({
    item: {
      id: i ? discover.target.discovery : 'hue:upstairs',
      maker: 'hue',
      hardwareId: bridgeId,
      name,
      address,
      state: 'needs_step',
    },
    action: i ? discover : { ...manual, target: { discovery: 'hue:upstairs' } },
  })),
  connections: [
    { ...first, family, id: `hue:${first.bridgeId}` },
    { ...target, family, id: connection },
  ],
  pending: [
    { ...first, family, setup: 'cs_upstairs', expires },
    { ...target, family, setup, expires },
  ],
} as unknown as ConnectorDirectoryFamily;

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(now);
});
afterEach(async () => {
  await drawn?.unmount();
  drawn = undefined;
  vi.useRealTimers();
});

async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS);
  });
}

async function phone(
  action: Extract<ConnectorDirectoryAction, { kind: 'hue' | 'resume' }>,
  { locale = 'en', failAccess = false, failReview = false } = {},
) {
  const w = hueGuideWords(locale);
  const you = { role: 'owner', person: 'mara', name: 'Mara' };
  const state = { phase: 'open', you, api: { major: 2, minor: 47 }, route: 'home_network', reach: null };
  const guide = vi.fn<(input: unknown) => Promise<unknown>>();
  const call = vi.fn(async (name: string, input: unknown) => {
    if (name === 'connectors') {
      if (failAccess) {
        failAccess = false;
        throw new Error('offline');
      }
      return { setup: { hue: true, directory: true } };
    }
    if (name === 'connectors.guide') return guide(input);
    if (name === 'overview') {
      if (failReview) {
        failReview = false;
        throw new Error('offline');
      }
      return { floors: [{ name: 'Upstairs', rooms: [{ id: 'study', name: 'Study' }] }] };
    }
    if (name === 'devices')
      return {
        rows: [
          { maker: 'hue', name: 'Desk lamp', id: 'desk', room: 'study' },
          { maker: 'hue', name: 'Hall lamp', id: 'hall', room: null },
        ],
        next: null,
      };
    if (name === 'assistant.choice') return { status: 'choice', revision: null, choice: { kind: 'unset' } };
    throw new Error('Unexpected request');
  });
  const session = { box, call, state: () => ({ ...state, state: 'open', way: 'phone' }) };
  const connection = {
    box,
    session: () => session,
    state: () => state,
    subscribe: () => () => {},
    onLive: () => () => {},
  };
  const here = { box, connection, name: 'Linden Lane', role: you.role, state } as unknown as HomeBoxHere;
  const close = vi.fn();
  const browser = vi.fn(async (_url: string) => ({ type: 'cancel' }));
  const theme = memoryStore({ [STORAGE_KEYS.theme]: locale === 'nl' ? 'dark' : 'light' });
  const page = (home: HomeBoxHere) => (
    <ThemeProvider store={theme}>
      <HomeBoxHereProvider value={home}>
        <HomeWebHostProvider
          value={{
            origin: 'https://app.example.com',
            opener: { platform: 'ios', browser, system: vi.fn(), watch: vi.fn() },
          }}
        >
          <HomeHueGuide here={home} action={action} family={bridges} close={close} />
        </HomeWebHostProvider>
      </HomeBoxHereProvider>
    </ThemeProvider>
  );
  const screen = await renderOnPhone(page(here), { locale });
  drawn = screen;
  const find = (label: string) => screen.buttons().find((b) => b.label === label);
  const press = async (label: string) => {
    const button = find(label);
    expect(button?.disabled, label).toBe(false);
    await button?.press();
  };
  const enter = async (label: string, value: string) => {
    const input = screen.all('TextInput').find((node) => node.props.accessibilityLabel === label);
    expect(input?.props.editable, label).toBe(true);
    await act(async () => {
      input?.props.onChangeText(value);
    });
  };
  const revoke = () => screen.rerender(page({ ...here, role: 'member' }));
  return { w, screen, guide, call, close, browser, find, press, enter, revoke };
}

it('checks only the chosen bridge, then waits for approval and keeps Cancel during the check', async () => {
  const { screen, w, guide, call, press, close } = await phone(manual);
  expect(call.mock.calls.map(([name]) => name)).toEqual(['connectors']);
  expect(screen.texts()).toEqual(expect.arrayContaining([w.another, first.address, target.address]));
  const check = `${w.start} · ${target.name} · ${target.address}`;
  guide.mockResolvedValueOnce(confirm).mockResolvedValueOnce(button);
  await press(check);
  expect(guide.mock.calls).toEqual([[{ action: 'start', family, target: discover.target }]]);
  expect(screen.texts()).toEqual(expect.arrayContaining([w.confirm, confirm.step.text, target.address]));
  expect(screen.texts()).not.toContain(first.address);
  await tick();
  expect(guide).toHaveBeenCalledTimes(1);
  const approve = screen.all('Pressable').find((p) => p.props.accessibilityLabel === w.approve)
    ?.props.onPress;
  await press(w.approve);
  await act(async () => {
    approve({});
  });
  expect(guide).toHaveBeenCalledTimes(2);
  expect(guide).toHaveBeenLastCalledWith({ action: 'approve', setup, revision: 1, understood: true });
  let reply: () => void = () => {};
  const pending = new Promise((resolve) => {
    reply = () => resolve(button);
  });
  guide.mockReturnValueOnce(pending).mockResolvedValueOnce({ ...base, revision: 3, state: 'cancelled' });
  await tick();
  expect(screen.texts()).toEqual(
    expect.arrayContaining([target.name, target.address, button.step.where, w.busy.check]),
  );
  expect(screen.texts()).toContain(w.remaining(56));
  await press(w.cancel);
  expect(screen.texts()).toContain(w.busy.cancel);
  expect(screen.all('Text').some((node) => node.props.accessibilityRole === 'timer')).toBe(false);
  await act(async () => {
    reply();
  });
  expect(guide).toHaveBeenLastCalledWith({ action: 'cancel', setup, revision: 2 });
  expect(screen.texts()).toContain(w.cancelled);
  await press(w.back);
  expect(close).toHaveBeenCalledOnce();
});

it('keeps the Dutch countdown quiet and on the same deadline across button checks', async () => {
  const { w, screen, guide, press } = await phone(resume, { locale: 'nl' });
  const resumed = { ...button, until: new Date(now + 3000).toISOString() };
  guide.mockResolvedValueOnce(resumed).mockResolvedValueOnce(resumed).mockResolvedValueOnce(connected);
  await press(`${w.resume} · ${target.name} · ${target.address}`);
  const timer = () => screen.all('Text').find((node) => node.props.accessibilityRole === 'timer');
  expect(timer()?.props.accessibilityLiveRegion).toBe('none');
  expect(screen.texts()).toContain('Nog 3 seconden');
  await tick();
  expect(screen.texts()).toContain('Nog 1 seconde');
  expect(guide.mock.calls).toEqual([
    [{ action: 'resume', setup }],
    [{ action: 'check', setup, revision: 2 }],
  ]);
  await tick();
  expect(guide).toHaveBeenLastCalledWith({ action: 'resume', setup });
  expect(timer()).toBeUndefined();
  expect(screen.texts()).toContain(w.connected);
});

it('checks a manual address locally and sends nothing again after a lost start', async () => {
  const { w, screen, guide, press, enter, close } = await phone(manual);
  await enter(w.address, 'invalid');
  await press(w.start);
  expect(screen.texts()).toContain(w.notice.invalid_address);
  expect(guide).not.toHaveBeenCalled();
  await enter(w.address, target.address);
  guide.mockRejectedValueOnce(new Error('offline'));
  await press(w.start);
  expect(screen.texts()).toContain(w.notice.lost_start);
  await press(w.back);
  expect(close).toHaveBeenCalledOnce();
  expect(guide.mock.calls).toEqual([[{ action: 'start', family, target: { address: target.address } }]]);
});

it.each(['en', 'nl'])(
  'resumes saved devices, offers a private handoff and saves only reviewed edits (%s)',
  async (locale) => {
    const { w, screen, guide, browser, press, find, enter } = await phone(resume, { locale });
    const ask = homeQuestionWords(locale).ask;
    expect(guide).not.toHaveBeenCalled();
    expect(screen.texts()).not.toContain(first.address);
    guide.mockResolvedValueOnce(connected).mockResolvedValueOnce(done);
    await press(`${w.resume} · ${target.name} · ${target.address}`);
    expect(guide).toHaveBeenCalledWith({ action: 'resume', setup });
    expect(screen.texts()).toContain(w.connected);
    expect(screen.texts().indexOf(w.connected)).toBeLessThan(screen.texts().indexOf(w.review));
    expect(screen.texts()).toContain(w.saved);
    expect(screen.all('TextInput').map((field) => field.props.value)).toEqual(['Hall lamp', 'Desk lamp']);
    expect(find(w.finish)?.disabled).toBe(true);
    await press(ask);
    expect(browser).not.toHaveBeenCalled();
    await press(homeHandoffWords(locale).open);
    expect(browser.mock.calls).toEqual([[`https://app.example.com/homebox/${box}/connectors`]]);
    const room = 'Study · Upstairs';
    expect(find(`Desk lamp · ${w.room} · ${room}`)).toBeDefined();
    await press(`Hall lamp · ${w.room} · ${w.noRoom}`);
    const choice = screen
      .all('Pressable')
      .find((p) => p.props.accessibilityRole === 'radio' && p.props.accessibilityLabel === room);
    expect(choice).toBeDefined();
    await act(async () => {
      choice?.props.onPress();
    });
    expect(find(ask)).toBeUndefined();
    expect(find(`Hall lamp · ${w.room} · ${room}`)).toBeDefined();
    await enter(`Hall lamp · ${w.name}`, '');
    expect(find(w.finish)?.disabled).toBe(true);
    expect(screen.texts()).toContain(w.notice.invalid_placement);
    await enter(`Hall lamp · ${w.name}`, 'Ceiling');
    expect(guide).toHaveBeenCalledTimes(1);
    await press(w.finish);
    expect(guide).toHaveBeenLastCalledWith({
      action: 'finish',
      setup,
      revision: 3,
      changes: [{ device: 'hall', name: 'Ceiling', room: 'study' }],
    });
    expect(screen.texts()).toContain(w.done);
  },
);

it('offers Refresh in Dutch while the connected bridge has no lights to review', async () => {
  const { w, screen, guide, press, find } = await phone(resume, { locale: 'nl' });
  guide
    .mockResolvedValueOnce({ ...connected, devices: [] })
    .mockResolvedValueOnce({ ...connected, revision: 4 });
  await press(`${w.resume} · ${target.name} · ${target.address}`);
  expect(screen.texts()).toEqual(expect.arrayContaining([w.connected, w.review, w.empty, w.skip]));
  expect(find(w.finish)).toBeUndefined();
  await press(w.refresh);
  expect(guide.mock.calls).toEqual([[{ action: 'resume', setup }], [{ action: 'resume', setup }]]);
  expect(find(w.refresh)).toBeUndefined();
  expect(screen.all('TextInput').map((field) => field.props.value)).toEqual(['Hall lamp', 'Desk lamp']);
  expect(find(w.finish)?.disabled).toBe(true);
});

it('reconnects the identified row, retries a failed review and skips unsaved edits', async () => {
  const { w, screen, guide, press, enter } = await phone(reconnect, { failReview: true });
  guide
    .mockResolvedValueOnce(confirm)
    .mockResolvedValueOnce(button)
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce(done);
  await press(`${w.reconnect} · ${target.name} · ${target.address}`);
  expect(guide).toHaveBeenCalledWith({ action: 'start', family, target: { connection } });
  await press(w.approve);
  await tick();
  expect(screen.texts()).toEqual(
    expect.arrayContaining([w.connected, w.saved, w.notice.review_failed, w.skip]),
  );
  await press(w.refresh);
  expect(guide).toHaveBeenLastCalledWith({ action: 'resume', setup });
  await enter(`Desk lamp · ${w.name}`, 'New name');
  await press(w.skip);
  expect(guide).toHaveBeenLastCalledWith({ action: 'finish', setup, revision: 3 });
  expect(screen.texts()).toContain(w.done);
});

it('offers a fresh confirmation after timeout and clears the guide on loss of rights', async () => {
  const { w, screen, guide, press, revoke } = await phone(discover, { failAccess: true });
  expect(screen.texts()).toContain(w.access.failed);
  await press(w.refresh);
  expect(screen.texts()).not.toContain(first.address);
  expect(screen.all('TextInput')).toHaveLength(0);
  guide
    .mockResolvedValueOnce(confirm)
    .mockResolvedValueOnce(button)
    .mockResolvedValueOnce({ ...base, state: 'failed', revision: 3, problem: 'timed_out', recovery: 'retry' })
    .mockResolvedValueOnce({ ...confirm, revision: 4 });
  await press(`${w.start} · ${target.name} · ${target.address}`);
  await press(w.approve);
  await tick();
  expect(screen.texts()).toContain(w.notice.timed_out);
  await press(w.retry);
  expect(guide).toHaveBeenLastCalledWith({ action: 'retry', setup, revision: 3 });
  expect(screen.texts()).toContain(w.confirm);
  await revoke();
  expect(screen.texts()).toContain(w.access.forbidden);
  expect(screen.texts()).not.toContain(target.address);
  expect(screen.buttons()).toHaveLength(0);
});

it('waits for the other client and requires a fresh resume when its step changes', async () => {
  const { w, screen, guide, press } = await phone(resume);
  const wait = { ...button, index: 3, step: { kind: 'wait', label: 'Checking progress' } };
  guide
    .mockResolvedValueOnce(wait)
    .mockResolvedValueOnce({ state: 'refused', problem: 'stale', recovery: 'resume' })
    .mockResolvedValueOnce({ ...connected, devices: [] })
    .mockResolvedValueOnce({ ...done, devices: [] });
  await press(`${w.resume} · ${target.name} · ${target.address}`);
  expect(screen.texts()).toContain(wait.step.label);
  await tick();
  expect(screen.texts()).toContain(w.notice.stale);
  await tick();
  expect(guide.mock.calls).toEqual([[{ action: 'resume', setup }], [{ action: 'resume', setup }]]);
  await press(w.resume);
  expect(screen.texts()).toEqual(expect.arrayContaining([w.connected, w.empty]));
  expect(screen.all('TextInput')).toHaveLength(0);
  await press(w.skip);
  expect(guide).toHaveBeenLastCalledWith({ action: 'finish', setup, revision: 3 });
});

it('does not substitute a different discovery or manual address when the selected row is missing', async () => {
  const { w, screen, guide, press, close } = await phone({ ...manual, target: { discovery: 'gone' } });
  expect(screen.texts()).toContain(w.notice.changed);
  expect(screen.all('TextInput')).toHaveLength(0);
  await press(w.back);
  expect(close).toHaveBeenCalledOnce();
  expect(guide).not.toHaveBeenCalled();
});

it('discards the old edits after a stale save and requires another review', async () => {
  const { w, screen, guide, press, enter, find } = await phone(resume);
  guide
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce({ state: 'refused', problem: 'stale', recovery: 'resume' })
    .mockResolvedValueOnce({ ...connected, revision: 4 });
  await press(`${w.resume} · ${target.name} · ${target.address}`);
  await enter(`Hall lamp · ${w.name}`, 'Window');
  await press(w.finish);
  expect(screen.texts()).toContain(w.notice.stale);
  expect(screen.all('TextInput')).toHaveLength(0);
  expect(find(w.finish)).toBeUndefined();
  await press(w.resume);
  expect(guide).toHaveBeenLastCalledWith({ action: 'resume', setup });
  expect(screen.all('TextInput')[0]?.props.value).toBe('Hall lamp');
  expect(find(w.finish)?.disabled).toBe(true);
});
