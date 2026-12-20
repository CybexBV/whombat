import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxHandleOf, writeOwnHomeBoxes } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { createRegistry, type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { DEFAULT_WHOMBAT_IDENTITY, whombatIdentityWords } from '@whombat/client/unified';
import { afterEach, expect, it, vi } from 'vitest';
import { OWN_HOME_BOXES_KEY } from '../features/homeBoxApp/stores';
import { whombatIdentities } from '../features/unified/whombatIdentity';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { wipeAllBrowserCache } from '../managed/browserCacheWipe';
import { forgetOnThisBrowser } from '../managed/forgetHere';
import { HomeFlow } from '../managed/Home';
import { clearPushWhombatNames, HOME_PUSH_ICON } from '../managed/webPush';
import { syncPreviewMarks } from './previewMarks';

const endpoint = 'https://push.example.com/one';
const code = pushFromCode(endpoint, 'dev_lab');
const lab: KnownAppliance = {
  device: 'peer-lab',
  peerId: 'peer-lab',
  name: 'Lab',
  orgId: 'community',
  enrolled: true,
  pinSource: 'add-link',
  kitPending: false,
};
const work = { ...lab, device: 'dev_work', peerId: 'peer-work', name: 'Work' };
const snapshots = [
  { device: lab.device, name: 'Lab', accent: 'teal', status: 'open', appliance: lab },
  { device: work.device, name: work.name, accent: 'blue', status: 'offline', appliance: work },
] as const;

function setup() {
  const postMessage = vi.fn();
  const pins = new Map([lab, work].map((record) => [record.device, record]));
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: { postMessage } },
  });
  localStorage.setItem(
    'whombat:push',
    JSON.stringify({
      platform: 'webpush',
      address: endpoint,
      handle: 'box-link',
      appliances: [lab.device, work.device],
    }),
  );
  localStorage.setItem('whombat:push-devices', JSON.stringify({ [lab.device]: 'dev_lab' }));
  const decode = vi.fn(async () => {});
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      decode = decode;
    },
  );
  const letters = vi.fn();
  const icons = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    roundRect: vi.fn(),
    fill: vi.fn(),
    fillText: letters,
    drawImage: icons,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('rendered');
  return { pins, postMessage, decode, letters, icons };
}

afterEach(() => {
  cleanup();
  clearPushWhombatNames();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('prefixes matching preview names but draws their real initial, including after opening Manage directly', async () => {
  const { letters, postMessage } = setup();
  const registry = createRegistry('direct');
  const name = 'Research '.repeat(8).trim();
  const a = { ...lab, name, peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH' };
  const b = { ...work, name, peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur' };
  registry.put(a);
  registry.put(b);
  await act(async () => {
    render(
      <HomeFlow
        session={null}
        registry={registry}
        onAdd={vi.fn()}
        onAccount={vi.fn()}
        onPhone={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );
  });
  // Both the original registration and its Link alias still name the same Whombat.
  const labels = {
    [code]: `UWY56 · ${name}`,
    [pushFromCode(endpoint, a.device)]: `UWY56 · ${name}`,
    [pushFromCode(endpoint, b.device)]: `M4E4H · ${name}`,
  };
  expect(postMessage.mock.lastCall?.[0].names).toEqual(labels);
  // Manage draws the list while loading the account and once more when it answers.
  expect(letters.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(new Set(letters.mock.calls.map(([letter]) => letter))).toEqual(new Set(['R']));
  for (const label of new Set(Object.values(labels))) expect(screen.getByText(label)).toBeTruthy();
  letters.mockClear();
  await act(async () =>
    syncPreviewMarks(
      [
        { ...snapshots[0], name, appliance: a },
        { ...snapshots[1], name, appliance: b },
      ],
      registry,
      [],
    ),
  );
  expect(postMessage.mock.lastCall?.[0].names).toEqual(labels);
  expect(letters.mock.calls.map(([letter]) => letter)).toEqual(['R', 'R']);
});

it('syncs edits and Forget from Manage on a hard reload without opening a Whombat', async () => {
  const { postMessage, icons } = setup();
  const user = userEvent.setup({ delay: null });
  const registry = createRegistry('direct');
  registry.put(lab);
  registry.put(work);
  registry.put({ ...lab, device: 'locked', peerId: 'locked', enrolled: false });
  const home = {
    box: FAKE_HOME_BOX.key,
    fingerprint: FAKE_HOME_BOX.fingerprint,
    name: 'Linden Lane',
    handle: homeBoxHandleOf(FAKE_HOME_BOX.fingerprint),
    address: null,
    ownLink: true,
    joined: '2026-12-09T10:00:00Z',
  };
  const push = { endpoint: 'https://push.example.com/home', device: 'house' };
  const homeCode = pushFromCode(push.endpoint, push.device);
  localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify(writeOwnHomeBoxes([home])));
  localStorage.setItem('whombat:home-push', JSON.stringify({ [home.box]: push }));
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: null, getRegistration: async () => ({ active: { postMessage } }) },
  });
  const words = whombatIdentityWords('en');
  await act(async () => {
    render(
      <HomeFlow
        session={null}
        registry={registry}
        onForget={(device) => forgetOnThisBrowser(registry, device, 'browser')}
        onAdd={vi.fn()}
        onAccount={vi.fn()}
        onPhone={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );
  });
  expect(postMessage).toHaveBeenCalledWith({ type: 'homes', homes: [homeCode] });
  expect(postMessage.mock.lastCall?.[0].names[code]).toBe('Lab');
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('updated');
  const more = screen.getByRole('button', { name: HOME_TEXT.more('Lab') });
  await user.click(more);
  await user.click(screen.getByRole('button', { name: words.title }));
  const editor = within(screen.getByRole('dialog', { name: words.title }));
  await user.click(editor.getByRole('button', { name: words.icons.music }));
  await user.click(editor.getByRole('button', { name: words.save }));
  expect(icons).toHaveBeenCalled();
  expect(postMessage.mock.lastCall?.[0].icons[code]).toBe('updated');
  await user.click(more);
  await user.click(
    screen.getByRole('button', { name: new RegExp(`^${HOME_TEXT.device('browser').forget}`) }),
  );
  await user.click(screen.getByRole('button', { name: HOME_TEXT.forgetIt }));
  expect(whombatIdentities.get(lab.peerId)).toBe(DEFAULT_WHOMBAT_IDENTITY);
  const workCode = pushFromCode(endpoint, work.device);
  expect(postMessage).toHaveBeenLastCalledWith({
    type: 'whombats',
    names: { [workCode]: work.name, [homeCode]: home.name },
    icons: { [workCode]: 'updated', [homeCode]: HOME_PUSH_ICON },
  });
});

it('ignores a worker lookup that finishes after Forget outside Manage', async () => {
  const { postMessage } = setup();
  const registry = createRegistry('direct');
  registry.put(lab);
  registry.put(work);
  const registration = { active: { postMessage } };
  let finish!: () => void;
  const first = new Promise<typeof registration>((resolve) => {
    finish = () => resolve(registration);
  });
  const getRegistration = vi.fn(async () => registration).mockReturnValueOnce(first);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: null, getRegistration },
  });
  syncPreviewMarks(snapshots, registry, []);
  await act(async () => forgetOnThisBrowser(registry, lab.device, 'browser'));
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'whombats', names: {}, icons: {} });
  postMessage.mockClear();
  await act(async () => finish());
  expect(postMessage).not.toHaveBeenCalled();
});

it('forgets only the removed pin outside Manage and wipes every choice after the account list is gone', async () => {
  const registry = createRegistry('account');
  registry.put(lab);
  registry.put(work);
  const choice = { icon: 'music', accent: 'teal' } as const;
  for (const peer of [lab.peerId, work.peerId, 'older-pin']) whombatIdentities.set(peer, choice);
  forgetOnThisBrowser(registry, lab.device, 'browser');
  expect(whombatIdentities.get(lab.peerId)).toBe(DEFAULT_WHOMBAT_IDENTITY);
  expect(whombatIdentities.get(work.peerId)).toEqual(choice);
  registry.clear();
  await wipeAllBrowserCache();
  expect(whombatIdentities.get(work.peerId)).toBe(DEFAULT_WHOMBAT_IDENTITY);
  expect(whombatIdentities.get('older-pin')).toBe(DEFAULT_WHOMBAT_IDENTITY);
  expect(Object.keys(localStorage).filter((key) => key.startsWith('whombat:identity:'))).toEqual([]);
});

it('draws initials and selected glyphs locally and drops a forgotten pin', async () => {
  const { pins, postMessage, letters, icons } = setup();
  await act(async () => syncPreviewMarks(snapshots, pins, []));
  expect(letters.mock.calls.map(([letter]) => letter)).toEqual(['L', 'W']);
  expect(postMessage.mock.lastCall?.[0].names[code]).toBe('Lab');
  expect(postMessage.mock.lastCall?.[0].icons[code]).toBe('rendered');
  await act(async () => {
    whombatIdentities.set(lab.peerId, { icon: 'music', accent: 'green' });
  });
  expect(icons).toHaveBeenCalledOnce();
  const src = decodeURIComponent(icons.mock.lastCall?.[0].src);
  expect(src).toMatch(/^data:image\/svg\+xml,/);
  expect(src).toContain('lucide-music');
  expect(src).not.toContain('Lab');
  letters.mockClear();
  await act(async () => {
    whombatIdentities.set(lab.peerId, DEFAULT_WHOMBAT_IDENTITY);
  });
  expect(letters.mock.calls.map(([letter]) => letter)).toEqual(['L', 'W']);
  pins.delete(lab.device);
  await act(async () => {
    whombatIdentities.set(lab.peerId, DEFAULT_WHOMBAT_IDENTITY);
  });
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'whombats', names: {}, icons: {} });
});

it('a render finishing after sign-out cannot restore the names or marks', async () => {
  const { pins, postMessage, decode } = setup();
  let finish!: () => void;
  decode.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  whombatIdentities.set(lab.peerId, { icon: 'music', accent: 'teal' });
  await act(async () => syncPreviewMarks(snapshots, pins, []));
  expect(decode).toHaveBeenCalledOnce();
  clearPushWhombatNames();
  postMessage.mockClear();
  await act(async () => {
    finish();
    whombatIdentities.set(lab.peerId, DEFAULT_WHOMBAT_IDENTITY);
  });
  expect(postMessage).not.toHaveBeenCalled();
});
