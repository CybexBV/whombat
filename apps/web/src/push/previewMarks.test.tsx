import { act } from '@testing-library/react';
import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { DEFAULT_WHOMBAT_IDENTITY } from '@whombat/client/unified';
import { afterEach, expect, it, vi } from 'vitest';
import { whombatIdentities } from '../features/unified/whombatIdentity';
import { clearPushWhombatNames } from '../managed/webPush';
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
  localStorage.setItem('whombat:push', JSON.stringify({ address: endpoint }));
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
  clearPushWhombatNames();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
