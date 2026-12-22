/** The phone's screens for any KNX device, against the made-up home. */
import { type KnxButtonStart, knxDevicesWords, knxSetupWords } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStore } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeKnxSetup } from './HomeKnxSetup';
import type { HomeBoxHere } from './here';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));
vi.mock('./HomeKnxSetupFile', () => ({ chooseKnxProject: vi.fn() }));

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | undefined;
afterEach(async () => {
  await drawn?.unmount();
  drawn = undefined;
  vi.useRealTimers();
});

async function phone(
  locale: 'en' | 'nl' = 'en',
  options: Parameters<typeof createFakeHomeApp>[0] = {},
  button: KnxButtonStart | null = null,
) {
  let ahead = 0;
  const fake = createFakeHomeApp({ now: () => new Date(Date.now() + ahead), ...options });
  const start = fake.session.state();
  if (start.state !== 'open') throw new Error('Expected an open session');
  const { you, api, route } = start;
  const session = { ...fake.session, box: 'linden' };
  const state = { phase: 'open', you, api, route, reach: null };
  const connection = {
    box: 'linden',
    state: () => state,
    session: () => session,
    subscribe: () => () => {},
    onLive: () => () => {},
  };
  const here = { box: 'linden', connection, role: you.role, state } as unknown as HomeBoxHere;
  const toTop = vi.fn();
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({})}>
      <HomeKnxSetup here={here} openDevice={vi.fn()} toTop={toTop} button={button} />
    </ThemeProvider>,
    { locale },
  );
  drawn = screen;
  const find = (label: string) =>
    screen.all('Pressable').find((node) => node.props.accessibilityLabel === label);
  return {
    screen,
    toTop,
    find,
    async press(label: string) {
      const node = find(label);
      expect(node, label).toBeDefined();
      expect(node?.props.disabled, label).not.toBe(true);
      await act(async () => {
        node?.props.onPress({});
      });
      // The made-up box answers over a few turns.
      await act(async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
    },
    async type(label: string, text: string) {
      const field = screen.all('TextInput').find((node) => node.props.accessibilityLabel === label);
      expect(field, label).toBeDefined();
      await act(async () => {
        field?.props.onChangeText(text);
      });
    },
    has: (text: string) => screen.texts().some((one) => one.includes(text)),
    later: (ms: number) => {
      ahead += ms;
    },
  };
}

it.each(['en', 'nl'] as const)('gets a blind working on the phone (%s)', async (locale) => {
  const w = knxDevicesWords(locale);
  const p = await phone(locale);
  const kind = w.kind.blind;
  await p.press(w.add);
  expect(p.has(w.gateDoors)).toBe(true);
  await p.press(kind);
  expect(p.toTop).toHaveBeenCalledTimes(2);
  await p.type(`${kind} · ${w.form.name}`, 'Study blind');
  await p.press(`${kind} · ${w.form.room} · ${w.noRoom}`);
  await p.press('Study · Attic');
  await p.type(`${w.point.move} · ${w.form.command}`, '2/0/7');
  await p.press(w.form.review);
  expect(p.has(w.issue.missing_command)).toBe(true);
  await p.type(`${w.point.stop} · ${w.form.command}`, '2/5/7');
  await p.press(w.point.position);
  await p.type(`${w.point.position} · ${w.form.command}`, '2/6/7');
  await p.type(`${w.point.position} · ${w.form.feedback}`, '2/7/7');
  await p.press(w.form.review);
  expect(p.has(w.review.addHint)).toBe(true);
  await p.press(w.review.confirmAdd(1));
  expect(p.has(w.notice.added)).toBe(true);
  expect(p.has(w.prove.position)).toBe(true);
  const review = `${w.prove.review} · Study blind`;
  expect(p.find(review)).toBeUndefined();
  p.later(1100);
  await p.press(`${w.prove.refresh} · Study blind`);
  await p.press(review);
  expect(p.has(w.review.enableHint)).toBe(true);
  await p.press(w.point.position);
  await p.press(w.review.confirmEnable);
  expect(p.has(w.notice.enabled)).toBe(true);
  expect(p.find(`Study blind · ${kind} · ${w.state.verified}`)).toBeDefined();
  await p.press(`${w.disable} · Study blind`);
  await p.press(w.review.confirmDisable);
  await p.press(`${w.remove} · Study blind`);
  await p.press(w.review.confirmRemove);
  expect(p.has('Study blind')).toBe(false);
});

it('fills a wall button’s address and scene number from what it hears', async () => {
  const w = knxDevicesWords('en');
  const p = await phone();
  await p.press(w.add);
  await p.press(w.kind.button);
  await p.press(`Key 1 · ${w.key.sends} · ${w.key.send.press}`);
  await p.press(w.key.send.scene);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  await p.press(`${w.find.open} · Key 1 · ${w.form.address}`);
  expect(p.has(w.find.key)).toBe(true);
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  const options = p.screen.all('Pressable').map((node) => String(node.props.accessibilityLabel));
  const scene = options.find((label) => label.startsWith('6/1/9'));
  const other = options.find((label) => label.startsWith('2/0/9'));
  expect(p.find(other ?? '')?.props.disabled).toBe(true);
  await p.press(scene ?? '');
  expect(p.screen.all('TextInput').map((node) => node.props.value)).toEqual(
    expect.arrayContaining(['6/1/9', '2', 'Scene 2']),
  );
});

it('opens on a wall button heard in the automation editor', async () => {
  const w = knxDevicesWords('en');
  const p = await phone('en', {}, { address: '6/1/9', scene: 4 });
  expect(p.has(w.form.add)).toBe(true);
  expect(p.screen.all('TextInput').map((node) => node.props.value)).toEqual(
    expect.arrayContaining(['6/1/9', '4', 'Scene 4']),
  );
});

it('keeps the screen for lights on a box before 2.53', async () => {
  const p = await phone('en', { minor: 52 });
  expect(p.find(knxSetupWords('en').manual)).toBeDefined();
  expect(p.find(knxDevicesWords('en').add)).toBeUndefined();
});
